'use client';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  DEFAULT_CHAT_EVENTS,
  DEFAULT_STATUS_MAP,
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_TYPES,
  type IntegrationKind,
} from '@qaforge/shared';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { useSaveIntegration, type IntegrationRow } from '@/hooks/integrations';

export const KIND_LABEL: Record<IntegrationKind, string> = {
  JIRA: 'Jira',
  GITHUB: 'GitHub Issues',
  GITLAB: 'GitLab Issues',
  SLACK: 'Slack',
  TEAMS: 'Microsoft Teams',
};
export const isTracker = (k: IntegrationKind) => k === 'JIRA' || k === 'GITHUB' || k === 'GITLAB';

type Values = Record<string, string | boolean | string[]>;

function initial(kind: IntegrationKind, row: IntegrationRow | null): Values {
  const c = (row?.config ?? {}) as Record<string, unknown>;
  const s = (k: string, d = '') => (typeof c[k] === 'string' ? (c[k] as string) : d);
  const statusMap = (c.statusMap as Record<string, string> | undefined) ?? {};
  const base: Values = { name: row?.name ?? '' };
  switch (kind) {
    case 'JIRA':
      return {
        ...base,
        baseUrl: s('baseUrl', 'https://'),
        authType: s('authType', 'cloud'),
        email: s('email'),
        token: '',
        projectKey: s('projectKey'),
        issueType: s('issueType', 'Bug'),
        importJql: s('importJql'),
        syncBugs: c.syncBugs !== false,
        statusMap: Object.entries(statusMap)
          .map(([k, v]) => `${k} = ${v}`)
          .join('\n'),
      };
    case 'GITHUB':
      return {
        ...base,
        apiUrl: s('apiUrl', 'https://api.github.com'),
        owner: s('owner'),
        repo: s('repo'),
        token: '',
        importLabel: s('importLabel', 'requirement'),
        bugLabels: ((c.bugLabels as string[]) ?? ['bug']).join(', '),
        syncBugs: c.syncBugs !== false,
        statusMap: Object.entries(statusMap)
          .map(([k, v]) => `${k} = ${v}`)
          .join('\n'),
      };
    case 'GITLAB':
      return {
        ...base,
        baseUrl: s('baseUrl', 'https://gitlab.com'),
        projectPath: s('projectPath'),
        token: '',
        importLabel: s('importLabel', 'requirement'),
        bugLabels: ((c.bugLabels as string[]) ?? ['bug']).join(', '),
        syncBugs: c.syncBugs !== false,
        statusMap: Object.entries(statusMap)
          .map(([k, v]) => `${k} = ${v}`)
          .join('\n'),
      };
    default:
      return { ...base, webhookUrl: '', events: (c.events as string[]) ?? DEFAULT_CHAT_EVENTS };
  }
}

/** Form values → API input. Empty secrets on edit keep the stored ones. */
function toInput(kind: IntegrationKind, v: Values) {
  const out: Record<string, unknown> = { kind, ...v };
  if (typeof v.bugLabels === 'string')
    out.bugLabels = v.bugLabels
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  if (typeof v.statusMap === 'string') {
    const entries = v.statusMap
      .split('\n')
      .map((l) => l.split('='))
      .filter((p) => p.length === 2 && p[0]!.trim() && p[1]!.trim())
      .map(([k, s]) => [k!.trim(), s!.trim().toUpperCase().replace(/\s+/g, '_')]);
    out.statusMap = entries.length ? Object.fromEntries(entries) : undefined;
  }
  return out;
}

const HELP: Record<IntegrationKind, React.ReactNode> = {
  JIRA: 'Jira Cloud: your Atlassian email and an API token from id.atlassian.com → Security. Data Center: a personal access token.',
  GITHUB: 'A fine-grained token with “Issues: read and write” on this repository.',
  GITLAB: 'A project or personal access token with the “api” scope.',
  SLACK: 'In Slack: Apps → Incoming Webhooks → Add to a channel, then paste the webhook URL.',
  TEAMS:
    'In the Teams channel: ⋯ → Workflows → “Post to a channel when a webhook request is received”, then paste the URL.',
};

export function IntegrationDialog({
  projectId,
  kind,
  row,
  onClose,
  onCreated,
}: {
  projectId: string;
  kind: IntegrationKind;
  row: IntegrationRow | null;
  onClose: () => void;
  onCreated: (r: { name: string; kind: IntegrationKind; inboundUrl: string | null }) => void;
}) {
  const save = useSaveIntegration(projectId);
  const [v, setV] = useState<Values>(() => initial(kind, row));
  const set =
    (k: string) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setV((x) => ({ ...x, [k]: e.target.value }));
  const secretHint = row ? 'Leave empty to keep the saved one' : undefined;
  const text = (
    k: string,
    label: string,
    opts: {
      placeholder?: string;
      type?: string;
      required?: boolean;
      hint?: string;
      mono?: boolean;
    } = {},
  ) => (
    <label className="grid gap-1 text-sm font-medium">
      {label}
      <Input
        value={String(v[k] ?? '')}
        onChange={set(k)}
        type={opts.type ?? 'text'}
        required={opts.required}
        placeholder={opts.placeholder}
        autoComplete="off"
        className={opts.mono ? 'font-mono' : undefined}
      />
      {opts.hint && <span className="text-xs font-normal text-muted-foreground">{opts.hint}</span>}
    </label>
  );
  const secret = (k: 'token' | 'webhookUrl', label: string) =>
    text(k, label, {
      type: 'password',
      required: !row,
      hint: secretHint,
      mono: true,
      placeholder: row ? '••••••••' : undefined,
    });

  const tracker = isTracker(kind);
  const events = (v.events as string[] | undefined) ?? [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const input = toInput(kind, v);
            save.mutate(row ? { id: row.id, input } : { input }, {
              onSuccess: (r) => {
                toast.success(row ? 'Integration saved' : `${KIND_LABEL[kind]} connected`);
                if (!row)
                  onCreated({
                    name: r.name,
                    kind,
                    inboundUrl: (r as { inboundUrl?: string | null }).inboundUrl ?? null,
                  });
                onClose();
              },
              onError: (err) => toast.error(err.message),
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>{row ? `Edit ${row.name}` : `Connect ${KIND_LABEL[kind]}`}</DialogTitle>
            <DialogDescription>{HELP[kind]}</DialogDescription>
          </DialogHeader>
          {text('name', 'Name', {
            required: true,
            placeholder: tracker ? 'Payments board' : '#qa-alerts',
          })}
          {kind === 'JIRA' && (
            <>
              {text('baseUrl', 'Jira URL', {
                type: 'url',
                required: true,
                mono: true,
                placeholder: 'https://acme.atlassian.net',
              })}
              <label className="grid gap-1 text-sm font-medium">
                Jira type
                <select
                  value={String(v.authType)}
                  onChange={set('authType')}
                  className="h-9 rounded-md border bg-background px-2 text-sm font-normal"
                >
                  <option value="cloud">Cloud (email + API token)</option>
                  <option value="datacenter">Data Center / Server (personal access token)</option>
                </select>
              </label>
              {v.authType === 'cloud' &&
                text('email', 'Atlassian email', { type: 'email', required: true })}
              {secret('token', 'API token')}
              <div className="grid gap-4 sm:grid-cols-2">
                {text('projectKey', 'Project key', {
                  required: true,
                  mono: true,
                  placeholder: 'PAY',
                })}
                {text('issueType', 'Bug issue type', { required: true })}
              </div>
              {text('importJql', 'Import requirements with JQL', {
                mono: true,
                placeholder: 'project = PAY AND issuetype in (Story, Epic)',
                hint: 'Leave empty to import every Story and Epic in the project.',
              })}
            </>
          )}
          {kind === 'GITHUB' && (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                {text('owner', 'Owner', { required: true, mono: true, placeholder: 'acme' })}
                {text('repo', 'Repository', { required: true, mono: true, placeholder: 'shop' })}
              </div>
              {secret('token', 'Access token')}
              {text('apiUrl', 'API URL', {
                type: 'url',
                required: true,
                mono: true,
                hint: 'Change only for GitHub Enterprise Server (https://github.example.com/api/v3).',
              })}
            </>
          )}
          {kind === 'GITLAB' && (
            <>
              {text('projectPath', 'Project path', {
                required: true,
                mono: true,
                placeholder: 'acme/payments',
              })}
              {secret('token', 'Access token')}
              {text('baseUrl', 'GitLab URL', { type: 'url', required: true, mono: true })}
            </>
          )}
          {(kind === 'GITHUB' || kind === 'GITLAB') && (
            <div className="grid gap-4 sm:grid-cols-2">
              {text('importLabel', 'Import issues labelled', { placeholder: 'requirement' })}
              {text('bugLabels', 'Labels for bugs', {
                placeholder: 'bug, qa',
                hint: 'Comma-separated',
              })}
            </div>
          )}
          {tracker && (
            <>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  className="mt-0.5"
                  checked={v.syncBugs === true}
                  onCheckedChange={(c) => setV((x) => ({ ...x, syncBugs: c === true }))}
                />
                <span>
                  Open an issue for each new bug and keep status in sync
                  <span className="block text-xs text-muted-foreground">
                    Status changes in {KIND_LABEL[kind]} come back through the inbound webhook.
                  </span>
                </span>
              </label>
              <label className="grid gap-1 text-sm font-medium">
                Status mapping
                <Textarea
                  rows={3}
                  value={String(v.statusMap ?? '')}
                  onChange={set('statusMap')}
                  className="font-mono text-xs"
                  placeholder={Object.entries(DEFAULT_STATUS_MAP[kind as 'JIRA'])
                    .map(([k, s]) => `${k} = ${s}`)
                    .join('\n')}
                />
                <span className="text-xs font-normal text-muted-foreground">
                  One per line: remote status = QAForge status. Empty uses the defaults shown.
                </span>
              </label>
            </>
          )}
          {!tracker && (
            <>
              {secret('webhookUrl', 'Webhook URL')}
              <fieldset className="grid gap-1.5">
                <legend className="mb-1 text-sm font-medium">Post these events</legend>
                {WEBHOOK_EVENT_TYPES.map((ev) => (
                  <label key={ev} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={events.includes(ev)}
                      onCheckedChange={(c) =>
                        setV((x) => ({
                          ...x,
                          events: c ? [...events, ev] : events.filter((y) => y !== ev),
                        }))
                      }
                    />
                    {WEBHOOK_EVENTS[ev]}
                  </label>
                ))}
              </fieldset>
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending || (!tracker && !events.length)}>
              {row ? 'Save' : 'Connect'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
