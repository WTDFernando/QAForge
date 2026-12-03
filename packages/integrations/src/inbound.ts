import { DEFAULT_STATUS_MAP } from '@qaforge/shared';

export interface InboundChange {
  externalId: string;
  /** Remote status in the tracker's own words ("Done", "closed") */
  remoteStatus: string;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});

/**
 * Read a tracker's webhook body. Returns null for events we don't act on (comments, edits that
 * don't change status, pull requests, pings).
 */
export function parseInbound(
  kind: 'JIRA' | 'GITHUB' | 'GITLAB',
  body: unknown,
  headers: Record<string, string | string[] | undefined>,
): InboundChange | null {
  const b = obj(body);
  if (kind === 'JIRA') {
    if (b.webhookEvent !== 'jira:issue_updated') return null;
    const issue = obj(b.issue);
    const items = (obj(b.changelog).items as Obj[] | undefined) ?? null;
    // Only status changes matter; other edits arrive with a changelog that has no status item.
    const statusItem = items?.find((i) => String(i.field).toLowerCase() === 'status');
    if (items && !statusItem) return null;
    const status = statusItem
      ? String(statusItem.toString ?? '')
      : String(obj(obj(issue.fields).status).name ?? '');
    if (!issue.id || !status) return null;
    return { externalId: String(issue.id), remoteStatus: status };
  }
  if (kind === 'GITHUB') {
    const event = headers['x-github-event'];
    if ((Array.isArray(event) ? event[0] : event) !== 'issues') return null;
    const action = String(b.action ?? '');
    if (action !== 'closed' && action !== 'reopened') return null;
    const issue = obj(b.issue);
    if (issue.pull_request || !issue.number) return null;
    return { externalId: String(issue.number), remoteStatus: action };
  }
  if (b.object_kind !== 'issue') return null;
  const attrs = obj(b.object_attributes);
  const action = String(attrs.action ?? '');
  const status = action === 'close' ? 'closed' : action === 'reopen' ? 'reopened' : null;
  if (!status || !attrs.iid) return null;
  return { externalId: String(attrs.iid), remoteStatus: status };
}

/** Remote status → QAForge bug status, using the integration's mapping (case-insensitive). */
export function mapStatus(
  kind: 'JIRA' | 'GITHUB' | 'GITLAB',
  remoteStatus: string,
  statusMap: Record<string, string> | undefined,
): string | null {
  const map = statusMap && Object.keys(statusMap).length ? statusMap : DEFAULT_STATUS_MAP[kind];
  const hit = Object.entries(map).find(([k]) => k.toLowerCase() === remoteStatus.toLowerCase());
  return hit?.[1] ?? null;
}
