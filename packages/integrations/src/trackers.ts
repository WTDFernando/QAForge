import type { IntegrationInput } from '@qaforge/shared';
import { callJson, IntegrationError, type HttpOptions } from './http';

/** What we send about a QAForge bug. */
export interface BugForSync {
  ref: string;
  title: string;
  description: string;
  stepsToReproduce: string[];
  expectedResult: string;
  actualResult: string;
  severity: string;
  priority: string;
  status: string;
  url: string | null;
}

export interface CreatedIssue {
  externalId: string;
  externalKey: string;
  url: string;
}

export interface RemoteIssue extends CreatedIssue {
  title: string;
  description: string;
  type: string | null;
  priority: string | null;
}

export interface TrackerClient {
  /** A short description of what we connected to ("Jira project PAY (Payments)") */
  test(): Promise<string>;
  createIssue(bug: BugForSync): Promise<CreatedIssue>;
  /** Tell the tracker the QAForge status changed (close/reopen where the tracker allows it, and a comment). */
  updateStatus(externalId: string, bug: BugForSync): Promise<void>;
  listIssues(query: string, limit?: number): Promise<RemoteIssue[]>;
}

type Jira = Extract<IntegrationInput, { kind: 'JIRA' }>;
type GitHub = Extract<IntegrationInput, { kind: 'GITHUB' }>;
type GitLab = Extract<IntegrationInput, { kind: 'GITLAB' }>;

const MAX_IMPORT = 500;

export function bugBody(b: BugForSync, markdown: boolean): string {
  const h = (t: string) => (markdown ? `### ${t}` : `h3. ${t}`);
  const steps = b.stepsToReproduce.map((s, i) => `${i + 1}. ${s}`).join('\n');
  return [
    `${b.ref} reported in QAForge · severity ${b.severity.toLowerCase()} · priority ${b.priority.toLowerCase()}`,
    b.description,
    steps && `${h('Steps to reproduce')}\n${steps}`,
    b.expectedResult && `${h('Expected')}\n${b.expectedResult}`,
    b.actualResult && `${h('Actual')}\n${b.actualResult}`,
    b.url &&
      (markdown ? `[Open ${b.ref} in QAForge](${b.url})` : `[Open ${b.ref} in QAForge|${b.url}]`),
  ]
    .filter(Boolean)
    .join('\n\n');
}

const statusComment = (b: BugForSync) =>
  `QAForge: ${b.ref} is now ${b.status.replace(/_/g, ' ').toLowerCase()}.${b.url ? ` ${b.url}` : ''}`;

/** Atlassian Document Format (Jira Cloud v3) to plain text. */
export function adfToText(node: unknown): string {
  if (!node || typeof node !== 'object') return typeof node === 'string' ? node : '';
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return '\n';
  const inner = (n.content ?? []).map(adfToText).join('');
  return ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'].includes(n.type ?? '')
    ? `${inner}\n\n`
    : inner;
}

// ---- Jira -------------------------------------------------------------------------------------

export function jiraClient(c: Jira, http: HttpOptions): TrackerClient {
  const base = c.baseUrl.replace(/\/+$/, '');
  const headers = {
    authorization:
      c.authType === 'cloud'
        ? `Basic ${Buffer.from(`${c.email}:${c.token}`).toString('base64')}`
        : `Bearer ${c.token}`,
  };
  const api = <T>(path: string, init: { method?: string; body?: unknown } = {}) =>
    callJson<T>(`${base}${path}`, { ...init, headers }, http);
  return {
    async test() {
      const p = await api<{ key: string; name: string }>(
        `/rest/api/2/project/${encodeURIComponent(c.projectKey)}`,
      );
      return `Jira project ${p.key} (${p.name})`;
    },
    async createIssue(b) {
      const r = await api<{ id: string; key: string }>('/rest/api/2/issue', {
        method: 'POST',
        body: {
          fields: {
            project: { key: c.projectKey },
            summary: `[${b.ref}] ${b.title}`.slice(0, 250),
            description: bugBody(b, false),
            issuetype: { name: c.issueType },
            labels: ['qaforge'],
          },
        },
      });
      return { externalId: r.id, externalKey: r.key, url: `${base}/browse/${r.key}` };
    },
    async updateStatus(id, b) {
      // Jira transitions depend on each project's workflow, so we record the change as a comment.
      await api(`/rest/api/2/issue/${encodeURIComponent(id)}/comment`, {
        method: 'POST',
        body: { body: statusComment(b) },
      });
    },
    async listIssues(query, limit = MAX_IMPORT) {
      const jql =
        query || `project = "${c.projectKey}" AND issuetype in (Epic, Story) ORDER BY created ASC`;
      type Fields = {
        summary: string;
        description: unknown;
        issuetype?: { name: string };
        priority?: { name: string };
      };
      type Issue = { id: string; key: string; fields: Fields };
      const out: RemoteIssue[] = [];
      const fields = 'summary,description,issuetype,priority';
      const push = (issues: Issue[]) => {
        for (const i of issues)
          out.push({
            externalId: i.id,
            externalKey: i.key,
            url: `${base}/browse/${i.key}`,
            title: i.fields.summary,
            description: (typeof i.fields.description === 'string'
              ? i.fields.description
              : adfToText(i.fields.description)
            ).trim(),
            type: i.fields.issuetype?.name ?? null,
            priority: i.fields.priority?.name ?? null,
          });
      };
      if (c.authType === 'cloud') {
        // Jira Cloud: /search/jql with token paging (the older /search was retired).
        let token: string | undefined;
        do {
          const q = new URLSearchParams({
            jql,
            fields,
            maxResults: '100',
            ...(token ? { nextPageToken: token } : {}),
          });
          const r = await api<{ issues: Issue[]; nextPageToken?: string }>(
            `/rest/api/3/search/jql?${q}`,
          );
          push(r.issues);
          token = r.nextPageToken;
        } while (token && out.length < limit);
      } else {
        let startAt = 0;
        for (;;) {
          const q = new URLSearchParams({
            jql,
            fields,
            maxResults: '100',
            startAt: String(startAt),
          });
          const r = await api<{ issues: Issue[]; total: number }>(`/rest/api/2/search?${q}`);
          push(r.issues);
          startAt += r.issues.length;
          if (!r.issues.length || startAt >= r.total || out.length >= limit) break;
        }
      }
      return out.slice(0, limit);
    },
  };
}

// ---- GitHub -----------------------------------------------------------------------------------

export function githubClient(c: GitHub, http: HttpOptions): TrackerClient {
  const repo = `${c.apiUrl.replace(/\/+$/, '')}/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`;
  const headers = {
    authorization: `Bearer ${c.token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
  };
  const api = <T>(path: string, init: { method?: string; body?: unknown } = {}) =>
    callJson<T>(`${repo}${path}`, { ...init, headers }, http);
  return {
    async test() {
      const r = await api<{ full_name: string; has_issues: boolean }>('');
      if (!r.has_issues) throw new IntegrationError(`Issues are turned off in ${r.full_name}`);
      return `GitHub repository ${r.full_name}`;
    },
    async createIssue(b) {
      const r = await api<{ number: number; html_url: string }>('/issues', {
        method: 'POST',
        body: {
          title: `[${b.ref}] ${b.title}`.slice(0, 250),
          body: bugBody(b, true),
          labels: c.bugLabels,
        },
      });
      return { externalId: String(r.number), externalKey: `#${r.number}`, url: r.html_url };
    },
    async updateStatus(n, b) {
      const state = b.status === 'CLOSED' ? 'closed' : b.status === 'REOPENED' ? 'open' : null;
      if (state) await api(`/issues/${n}`, { method: 'PATCH', body: { state } });
      await api(`/issues/${n}/comments`, { method: 'POST', body: { body: statusComment(b) } });
    },
    async listIssues(label, limit = MAX_IMPORT) {
      type Issue = {
        number: number;
        html_url: string;
        title: string;
        body: string | null;
        pull_request?: unknown;
        labels: { name: string }[];
      };
      const out: RemoteIssue[] = [];
      for (let page = 1; out.length < limit; page++) {
        const q = new URLSearchParams({
          state: 'all',
          per_page: '100',
          page: String(page),
          ...(label || c.importLabel ? { labels: label || c.importLabel } : {}),
        });
        const items = await api<Issue[]>(`/issues?${q}`);
        for (const i of items)
          if (!i.pull_request)
            out.push({
              externalId: String(i.number),
              externalKey: `#${i.number}`,
              url: i.html_url,
              title: i.title,
              description: i.body ?? '',
              type: i.labels.some((l) => /epic/i.test(l.name)) ? 'Epic' : null,
              priority:
                i.labels
                  .find((l) => /^priority[:/ ]/i.test(l.name))
                  ?.name.replace(/^priority[:/ ]\s*/i, '') ?? null,
            });
        if (items.length < 100) break;
      }
      return out.slice(0, limit);
    },
  };
}

// ---- GitLab -----------------------------------------------------------------------------------

export function gitlabClient(c: GitLab, http: HttpOptions): TrackerClient {
  const project = `${c.baseUrl.replace(/\/+$/, '')}/api/v4/projects/${encodeURIComponent(c.projectPath)}`;
  const headers = { 'private-token': c.token };
  const api = <T>(path: string, init: { method?: string; body?: unknown } = {}) =>
    callJson<T>(`${project}${path}`, { ...init, headers }, http);
  return {
    async test() {
      const r = await api<{ path_with_namespace: string; issues_enabled: boolean }>('');
      if (r.issues_enabled === false)
        throw new IntegrationError(`Issues are turned off in ${r.path_with_namespace}`);
      return `GitLab project ${r.path_with_namespace}`;
    },
    async createIssue(b) {
      const r = await api<{ iid: number; web_url: string }>('/issues', {
        method: 'POST',
        body: {
          title: `[${b.ref}] ${b.title}`.slice(0, 250),
          description: bugBody(b, true),
          labels: c.bugLabels.join(','),
        },
      });
      return { externalId: String(r.iid), externalKey: `#${r.iid}`, url: r.web_url };
    },
    async updateStatus(iid, b) {
      const ev = b.status === 'CLOSED' ? 'close' : b.status === 'REOPENED' ? 'reopen' : null;
      if (ev) await api(`/issues/${iid}`, { method: 'PUT', body: { state_event: ev } });
      await api(`/issues/${iid}/notes`, { method: 'POST', body: { body: statusComment(b) } });
    },
    async listIssues(label, limit = MAX_IMPORT) {
      type Issue = {
        iid: number;
        web_url: string;
        title: string;
        description: string | null;
        labels: string[];
      };
      const out: RemoteIssue[] = [];
      for (let page = 1; out.length < limit; page++) {
        const q = new URLSearchParams({
          state: 'all',
          per_page: '100',
          page: String(page),
          ...(label || c.importLabel ? { labels: label || c.importLabel } : {}),
        });
        const items = await api<Issue[]>(`/issues?${q}`);
        for (const i of items)
          out.push({
            externalId: String(i.iid),
            externalKey: `#${i.iid}`,
            url: i.web_url,
            title: i.title,
            description: i.description ?? '',
            type: i.labels.some((l) => /epic/i.test(l)) ? 'Epic' : null,
            priority:
              i.labels.find((l) => /^priority[:/ ]/i.test(l))?.replace(/^priority[:/ ]\s*/i, '') ??
              null,
          });
        if (items.length < 100) break;
      }
      return out.slice(0, limit);
    },
  };
}

export function trackerClient(c: IntegrationInput, http: HttpOptions): TrackerClient {
  switch (c.kind) {
    case 'JIRA':
      return jiraClient(c, http);
    case 'GITHUB':
      return githubClient(c, http);
    case 'GITLAB':
      return gitlabClient(c, http);
    default:
      throw new IntegrationError(`${c.kind} is not an issue tracker`);
  }
}
