import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IntegrationInput, WebhookPayload } from '@qaforge/shared';
import {
  adfToText,
  chatMessage,
  mapStatus,
  parseInbound,
  sendChat,
  trackerClient,
  type BugForSync,
} from './index';

let server: Server;
let base = '';
const calls: { method: string; url: string; headers: Record<string, unknown>; body: unknown }[] =
  [];
const http = { allowPrivate: true };

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      calls.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      const json = (status: number, v: unknown) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
      const u = req.url!;
      // Jira
      if (u === '/rest/api/2/project/PAY') return json(200, { key: 'PAY', name: 'Payments' });
      if (u === '/rest/api/2/project/NOPE')
        return json(404, { errorMessages: ['No project could be found with key NOPE.'] });
      if (u === '/rest/api/2/issue' && req.method === 'POST')
        return json(201, { id: '10042', key: 'PAY-12' });
      if (u.startsWith('/rest/api/2/issue/10042/comment')) return json(201, {});
      if (u.startsWith('/rest/api/3/search/jql')) {
        const page2 = u.includes('nextPageToken=p2');
        return json(200, {
          issues: [
            {
              id: page2 ? '2' : '1',
              key: page2 ? 'PAY-2' : 'PAY-1',
              fields: {
                summary: page2 ? 'Refunds' : 'Pay by card',
                description: {
                  type: 'doc',
                  content: [
                    { type: 'paragraph', content: [{ type: 'text', text: 'As a shopper…' }] },
                  ],
                },
                issuetype: { name: page2 ? 'Story' : 'Epic' },
                priority: { name: 'High' },
              },
            },
          ],
          ...(page2 ? {} : { nextPageToken: 'p2' }),
        });
      }
      if (u.startsWith('/rest/api/2/search'))
        return json(200, {
          issues: [
            { id: '9', key: 'DC-1', fields: { summary: 'DC story', description: 'Plain text' } },
          ],
          total: 1,
        });
      // GitHub
      if (u === '/repos/acme/shop') return json(200, { full_name: 'acme/shop', has_issues: true });
      if (u === '/repos/acme/shop/issues' && req.method === 'POST')
        return json(201, { number: 34, html_url: 'https://github.com/acme/shop/issues/34' });
      if (u.startsWith('/repos/acme/shop/issues/34')) return json(200, {});
      if (u.startsWith('/repos/acme/shop/issues?'))
        return json(200, [
          {
            number: 1,
            html_url: 'h1',
            title: 'Wishlist',
            body: 'Save for later',
            labels: [{ name: 'epic' }, { name: 'priority: high' }],
          },
          { number: 2, html_url: 'h2', title: 'A PR', body: null, labels: [], pull_request: {} },
        ]);
      // GitLab
      if (u === '/api/v4/projects/acme%2Fpay')
        return json(200, { path_with_namespace: 'acme/pay', issues_enabled: true });
      if (u === '/api/v4/projects/acme%2Fpay/issues' && req.method === 'POST')
        return json(201, { iid: 7, web_url: 'https://gitlab.com/acme/pay/-/issues/7' });
      if (u.startsWith('/api/v4/projects/acme%2Fpay/issues/7')) return json(200, {});
      if (u.startsWith('/api/v4/projects/acme%2Fpay/issues?'))
        return json(200, [
          { iid: 3, web_url: 'g3', title: 'Export CSV', description: 'x', labels: ['requirement'] },
        ]);
      // Chat
      if (u === '/slack' || u === '/teams') return res.writeHead(200).end('ok');
      json(404, { message: `no route ${u}` });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

const bug: BugForSync = {
  ref: 'BUG-0001',
  title: 'Card declined for a valid card',
  description: 'Happens on Safari.',
  stepsToReproduce: ['Open checkout', 'Pay with 4242…'],
  expectedResult: 'Payment succeeds',
  actualResult: 'Declined',
  severity: 'CRITICAL',
  priority: 'HIGH',
  status: 'NEW',
  url: 'https://qa.example.com/acme/p/PAY/bugs/BUG-0001',
};
const tracker = { name: 't', syncBugs: true };

describe('Jira', () => {
  const cloud = {
    ...tracker,
    kind: 'JIRA',
    baseUrl: base,
    authType: 'cloud',
    email: 'me@acme.test',
    token: 'jira-token',
    projectKey: 'PAY',
    issueType: 'Bug',
    importJql: '',
  } as const;

  it('tests the connection and explains failures without leaking the token', async () => {
    const c = trackerClient({ ...cloud, baseUrl: base } as IntegrationInput, http);
    expect(await c.test()).toBe('Jira project PAY (Payments)');
    expect(calls.at(-1)!.headers.authorization).toBe(
      `Basic ${Buffer.from('me@acme.test:jira-token').toString('base64')}`,
    );
    const bad = trackerClient(
      { ...cloud, baseUrl: base, projectKey: 'NOPE' } as IntegrationInput,
      http,
    );
    await expect(bad.test()).rejects.toThrow(
      '404 (check the URL and project/repository): No project could be found with key NOPE.',
    );
  });

  it('creates an issue for a bug and comments on status changes', async () => {
    const c = trackerClient({ ...cloud, baseUrl: base } as IntegrationInput, http);
    expect(await c.createIssue(bug)).toEqual({
      externalId: '10042',
      externalKey: 'PAY-12',
      url: `${base}/browse/PAY-12`,
    });
    const fields = (calls.at(-1)!.body as { fields: Record<string, unknown> }).fields;
    expect(fields).toMatchObject({
      summary: '[BUG-0001] Card declined for a valid card',
      issuetype: { name: 'Bug' },
      labels: ['qaforge'],
    });
    expect(fields.description).toContain('h3. Steps to reproduce\n1. Open checkout');
    await c.updateStatus('10042', { ...bug, status: 'READY_FOR_RETEST' });
    expect(calls.at(-1)!.body).toEqual({
      body: `QAForge: BUG-0001 is now ready for retest. ${bug.url}`,
    });
  });

  it('pages through Cloud search and reads Data Center search', async () => {
    const c = trackerClient({ ...cloud, baseUrl: base } as IntegrationInput, http);
    const issues = await c.listIssues('');
    expect(issues.map((i) => [i.externalKey, i.type, i.description])).toEqual([
      ['PAY-1', 'Epic', 'As a shopper…'],
      ['PAY-2', 'Story', 'As a shopper…'],
    ]);
    const searched = new URL(calls.find((x) => x.url.includes('search/jql'))!.url, base);
    expect(searched.searchParams.get('jql')).toContain(
      'project = "PAY" AND issuetype in (Epic, Story)',
    );
    const dc = trackerClient(
      { ...cloud, baseUrl: base, authType: 'datacenter' } as IntegrationInput,
      http,
    );
    expect((await dc.listIssues('project = DC'))[0]).toMatchObject({
      externalKey: 'DC-1',
      description: 'Plain text',
    });
    expect(calls.at(-1)!.headers.authorization).toBe('Bearer jira-token');
  });
});

describe('GitHub and GitLab', () => {
  it('GitHub: create, close on CLOSED, import issues but not pull requests', async () => {
    const c = trackerClient(
      {
        ...tracker,
        kind: 'GITHUB',
        apiUrl: base,
        owner: 'acme',
        repo: 'shop',
        token: 'gh',
        importLabel: 'requirement',
        bugLabels: ['bug'],
      },
      http,
    );
    expect(await c.test()).toBe('GitHub repository acme/shop');
    expect(await c.createIssue(bug)).toMatchObject({ externalId: '34', externalKey: '#34' });
    expect(calls.at(-1)!.body).toMatchObject({ labels: ['bug'] });
    expect((calls.at(-1)!.body as { body: string }).body).toContain('### Steps to reproduce');
    await c.updateStatus('34', { ...bug, status: 'CLOSED' });
    expect(calls.at(-2)!.body).toEqual({ state: 'closed' });
    const issues = await c.listIssues('');
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ title: 'Wishlist', type: 'Epic', priority: 'high' });
    expect(calls.at(-1)!.url).toContain('labels=requirement');
  });

  it('GitLab: create, reopen, import', async () => {
    const c = trackerClient(
      {
        ...tracker,
        kind: 'GITLAB',
        baseUrl: base,
        projectPath: 'acme/pay',
        token: 'gl',
        importLabel: 'requirement',
        bugLabels: ['bug', 'qa'],
      },
      http,
    );
    expect(await c.test()).toBe('GitLab project acme/pay');
    expect(calls.at(-1)!.headers['private-token']).toBe('gl');
    expect(await c.createIssue(bug)).toMatchObject({ externalId: '7', externalKey: '#7' });
    expect(calls.at(-1)!.body).toMatchObject({ labels: 'bug,qa' });
    await c.updateStatus('7', { ...bug, status: 'REOPENED' });
    expect(calls.at(-2)!.body).toEqual({ state_event: 'reopen' });
    expect((await c.listIssues(''))[0]).toMatchObject({ externalKey: '#3', title: 'Export CSV' });
  });

  it('blocks private addresses when they are not allowed', async () => {
    const c = trackerClient(
      {
        ...tracker,
        kind: 'GITHUB',
        apiUrl: base,
        owner: 'acme',
        repo: 'shop',
        token: 'gh',
        importLabel: '',
        bugLabels: [],
      },
      { allowPrivate: false },
    );
    await expect(c.test()).rejects.toThrow(/Blocked request|not allowed/);
  });
});

describe('inbound webhooks', () => {
  it('reads status changes and ignores everything else', () => {
    expect(
      parseInbound(
        'JIRA',
        {
          webhookEvent: 'jira:issue_updated',
          issue: { id: '10042' },
          changelog: { items: [{ field: 'status', toString: 'Done' }] },
        },
        {},
      ),
    ).toEqual({ externalId: '10042', remoteStatus: 'Done' });
    expect(
      parseInbound(
        'JIRA',
        {
          webhookEvent: 'jira:issue_updated',
          issue: { id: '1' },
          changelog: { items: [{ field: 'summary' }] },
        },
        {},
      ),
    ).toBeNull();
    expect(
      parseInbound(
        'GITHUB',
        { action: 'closed', issue: { number: 34 } },
        { 'x-github-event': 'issues' },
      ),
    ).toEqual({ externalId: '34', remoteStatus: 'closed' });
    expect(
      parseInbound(
        'GITHUB',
        { action: 'labeled', issue: { number: 34 } },
        { 'x-github-event': 'issues' },
      ),
    ).toBeNull();
    expect(parseInbound('GITHUB', { zen: 'hi' }, { 'x-github-event': 'ping' })).toBeNull();
    expect(
      parseInbound(
        'GITLAB',
        { object_kind: 'issue', object_attributes: { iid: 7, action: 'reopen' } },
        {},
      ),
    ).toEqual({ externalId: '7', remoteStatus: 'reopened' });
    expect(parseInbound('GITLAB', { object_kind: 'note' }, {})).toBeNull();
  });

  it('maps remote statuses with defaults or a custom mapping', () => {
    expect(mapStatus('JIRA', 'done', undefined)).toBe('FIXED');
    expect(mapStatus('JIRA', 'QA Ready', { 'QA Ready': 'READY_FOR_RETEST' })).toBe(
      'READY_FOR_RETEST',
    );
    expect(mapStatus('GITHUB', 'closed', undefined)).toBe('FIXED');
    expect(mapStatus('GITHUB', 'opened', undefined)).toBeNull();
  });
});

describe('chat', () => {
  const event: WebhookPayload = {
    id: 'e1',
    type: 'bug.created',
    createdAt: '2026-12-03T10:00:00Z',
    organization: { id: 'o', slug: 'acme' },
    project: { id: 'p', key: 'PAY', name: 'Payments' },
    data: {
      ref: 'BUG-0009',
      title: 'Total <wrong> & rounded',
      severity: 'CRITICAL',
      priority: 'HIGH',
    },
  };

  it('formats events with links into QAForge', () => {
    const m = chatMessage(event, 'https://qa.example.com/');
    expect(m).toMatchObject({
      title: 'Payments: BUG-0009 Total <wrong> & rounded',
      tone: 'bad',
      url: 'https://qa.example.com/acme/p/PAY/bugs/BUG-0009',
    });
    const run = chatMessage(
      {
        ...event,
        type: 'automation_run.finished',
        data: {
          ref: 'AUT-0004',
          status: 'FAILED',
          trigger: 'CI_WEBHOOK',
          totals: { total: 10, passed: 8, flaky: 1 },
        },
      },
      null,
    );
    expect(run).toMatchObject({
      title: 'Payments: AUT-0004 failed',
      text: '8 of 10 passed, 1 flaky',
      url: null,
    });
  });

  it('posts Slack blocks (escaped) and a Teams adaptive card', async () => {
    const m = chatMessage(event, 'https://qa.example.com');
    await sendChat('SLACK', `${base}/slack`, m, http);
    const slack = calls.at(-1)!.body as { blocks: { text?: { text: string } }[] };
    expect(slack.blocks[0]!.text!.text).toContain('Total &lt;wrong&gt; &amp; rounded');
    await sendChat('TEAMS', `${base}/teams`, m, http);
    const teams = calls.at(-1)!.body as {
      attachments: { content: { type: string; actions: { url: string }[] } }[];
    };
    expect(teams.attachments[0]!.content.type).toBe('AdaptiveCard');
    expect(teams.attachments[0]!.content.actions[0]!.url).toBe(
      'https://qa.example.com/acme/p/PAY/bugs/BUG-0009',
    );
  });

  it('reads Atlassian document text', () => {
    expect(
      adfToText({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'a' },
              { type: 'hardBreak' },
              { type: 'text', text: 'b' },
            ],
          },
        ],
      }),
    ).toBe('a\nb\n\n');
  });
});
