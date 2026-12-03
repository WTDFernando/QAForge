'use client';
import { useState, useSyncExternalStore } from 'react';
import { Bot, KeyRound, Lock, MoreHorizontal, Plus, Send, Webhook } from 'lucide-react';
import { toast } from 'sonner';
import { WEBHOOK_EVENTS, WEBHOOK_EVENT_TYPES, type ApiTokenScope } from '@qaforge/shared';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { OneTimeSecret } from '@/components/ui/one-time-secret';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState, ErrorState } from '@/components/ui/states';
import {
  useApiTokens,
  useCreateApiToken,
  useDeliveries,
  useRedeliver,
  useRevokeApiToken,
  useSaveWebhook,
  useWebhookAction,
  useWebhooks,
  type WebhookRow,
} from '@/hooks/developer';
import { useCurrentOrg, useProjects } from '@/hooks/queries';
import { useCan } from '@/hooks/use-permission';
import { cn, timeAgo } from '@/lib/utils';

const subscribe = () => () => {};
function useOrigin() {
  return useSyncExternalStore(
    subscribe,
    () => window.location.origin,
    () => 'https://qaforge.example.com',
  );
}

export default function DeveloperSettingsPage() {
  const { org } = useCurrentOrg();
  if (!org) return <Skeleton className="h-64" />;
  return (
    <div className="grid max-w-5xl grid-cols-[minmax(0,1fr)] gap-6">
      <TokensSection orgId={org.id} />
      <McpSection />
      <WebhooksSection orgId={org.id} />
    </div>
  );
}

function TokensSection({ orgId }: { orgId: string }) {
  const canManage = useCan('apitoken:manage');
  const [all, setAll] = useState(false);
  const tokens = useApiTokens(orgId, all);
  const create = useCreateApiToken(orgId);
  const revoke = useRevokeApiToken(orgId);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<ApiTokenScope>('READ');
  const [days, setDays] = useState<number | null>(90);
  const [created, setCreated] = useState<string | null>(null);
  const origin = useOrigin();
  return (
    <section aria-labelledby="tokens-h" className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 id="tokens-h" className="text-sm font-semibold">
            Personal API tokens
          </h2>
          <p className="text-xs text-muted-foreground">
            Use the REST API or the MCP server as yourself, with your role in this organization. API
            reference:{' '}
            <a href="/docs" className="underline" target="_blank" rel="noreferrer">
              /docs
            </a>
            .
          </p>
        </div>
        {canManage && (
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={all} onCheckedChange={(v) => setAll(v === true)} /> Show everyone’s
            tokens
          </label>
        )}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 p-4">
        {created && (
          <>
            <OneTimeSecret
              label="token"
              value={created}
              note="Keep it like a password. Revoke it here if it leaks."
            />
            <pre
              tabIndex={0}
              aria-label="Example request"
              className="overflow-x-auto rounded-lg border bg-muted/50 p-3 font-mono text-[12px]"
            >
              {`curl -H "Authorization: Bearer ${created.slice(0, 14)}…" ${origin}/v1/me`}
            </pre>
          </>
        )}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(
              { name, scope, expiresInDays: days },
              {
                onSuccess: (t) => {
                  setCreated(t.token);
                  setName('');
                },
              },
            );
          }}
        >
          <label className="grid min-w-48 flex-1 gap-1 text-sm font-medium">
            Name
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Nightly export script"
              required
              maxLength={100}
            />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            Access
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as ApiTokenScope)}
              className="h-9 rounded-md border bg-background px-2 text-sm font-normal"
            >
              <option value="READ">Read only</option>
              <option value="WRITE">Read and write</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium">
            Expires
            <select
              value={days ?? 'never'}
              onChange={(e) => setDays(e.target.value === 'never' ? null : Number(e.target.value))}
              className="h-9 rounded-md border bg-background px-2 text-sm font-normal"
            >
              {[7, 30, 90, 365].map((d) => (
                <option key={d} value={d}>
                  in {d} days
                </option>
              ))}
              <option value="never">Never (not recommended)</option>
            </select>
          </label>
          <Button type="submit" disabled={!name.trim() || create.isPending}>
            <KeyRound /> Create token
          </Button>
        </form>
        {tokens.isError ? (
          <ErrorState error={tokens.error} retry={() => tokens.refetch()} what="tokens" />
        ) : tokens.isPending ? (
          <Skeleton className="h-10" />
        ) : !tokens.data?.length ? (
          <p className="text-sm text-muted-foreground">No tokens yet.</p>
        ) : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Tokens table">
            <table className="w-full text-sm">
              <thead className="text-left text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                <tr>
                  <th className="py-1.5 pr-3">Name</th>
                  {all && <th className="pr-3">Owner</th>}
                  <th className="pr-3">Token</th>
                  <th className="pr-3">Access</th>
                  <th className="pr-3">Last used</th>
                  <th className="pr-3">Expires</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tokens.data.map((t) => {
                  const expired = !!t.expiresAt && new Date(t.expiresAt) < new Date();
                  const dead = !!t.revokedAt || expired;
                  return (
                    <tr key={t.id} className={cn('border-t', dead && 'text-muted-foreground')}>
                      <td className="py-2 pr-3">{t.name}</td>
                      {all && <td className="pr-3 text-xs">{t.user.name}</td>}
                      <td className="pr-3 font-mono text-xs">{t.prefix}…</td>
                      <td className="pr-3 text-xs">
                        {t.scope === 'READ' ? 'Read only' : 'Read and write'}
                      </td>
                      <td className="pr-3 text-xs">
                        {t.lastUsedAt ? timeAgo(t.lastUsedAt) : 'never'}
                      </td>
                      <td className="pr-3 text-xs">
                        {t.revokedAt
                          ? 'Revoked'
                          : expired
                            ? 'Expired'
                            : t.expiresAt
                              ? new Date(t.expiresAt).toLocaleDateString()
                              : 'Never'}
                      </td>
                      <td className="text-right">
                        {!dead && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-destructive-text"
                            onClick={() =>
                              confirm(`Revoke "${t.name}"? Anything using it stops working.`) &&
                              revoke.mutate(t.id)
                            }
                          >
                            Revoke
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function McpSection() {
  const origin = useOrigin();
  const url = `${origin}/mcp`;
  const snippets = [
    {
      label: 'Claude Code',
      code: `claude mcp add --transport http qaforge ${url} \\\n  --header "Authorization: Bearer qaf_pat_…"`,
    },
    {
      label: 'Other MCP clients (JSON config)',
      code: JSON.stringify(
        {
          mcpServers: {
            qaforge: { type: 'http', url, headers: { Authorization: 'Bearer qaf_pat_…' } },
          },
        },
        null,
        2,
      ),
    },
  ];
  return (
    <section aria-labelledby="mcp-h" className="overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center gap-2 border-b px-4 py-3">
        <Bot className="size-4 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 id="mcp-h" className="text-sm font-semibold">
            Connect an AI assistant (MCP)
          </h2>
          <p className="text-xs text-muted-foreground">
            Let Claude or another MCP client search test cases, read runs, file and move bugs, check
            release readiness and build reports, as you. Use a READ token for look-only access.
          </p>
        </div>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 p-4">
        <p className="text-sm">
          Server address: <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{url}</code>
        </p>
        {snippets.map((sn) => (
          <div key={sn.label} className="grid gap-1">
            <h3 className="text-xs font-medium text-muted-foreground">{sn.label}</h3>
            <pre
              tabIndex={0}
              aria-label={`${sn.label} setup`}
              className="overflow-x-auto rounded-lg border bg-muted/50 p-3 font-mono text-[12px] leading-5"
            >
              {sn.code}
            </pre>
          </div>
        ))}
        <p className="text-xs text-muted-foreground">
          Replace <code>qaf_pat_…</code> with a token from above. For desktop apps that only run
          local servers, use <code>node apps/mcp/dist/stdio.js</code> with{' '}
          <code>QAFORGE_TOKEN</code> and <code>QAFORGE_API_URL</code> set.
        </p>
      </div>
    </section>
  );
}

function WebhooksSection({ orgId }: { orgId: string }) {
  const canManage = useCan('webhook:manage');
  const hooks = useWebhooks(orgId, canManage);
  const action = useWebhookAction(orgId);
  const save = useSaveWebhook(orgId);
  const [editing, setEditing] = useState<WebhookRow | 'new' | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [log, setLog] = useState<WebhookRow | null>(null);
  return (
    <section aria-labelledby="hooks-h" className="overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 id="hooks-h" className="text-sm font-semibold">
            Webhooks
          </h2>
          <p className="text-xs text-muted-foreground">
            QAForge sends a signed POST to your URL when something happens. Failed deliveries are
            retried for about 8 hours.
          </p>
        </div>
        {canManage && (
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus /> Add webhook
          </Button>
        )}
      </div>
      {!canManage ? (
        <EmptyState
          icon={Lock}
          title="Admins manage webhooks"
          description="Ask an Admin or Owner to add one."
        />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 p-4">
          {secret && (
            <>
              <OneTimeSecret
                label="signing secret"
                value={secret}
                note="Use it to check the QAForge-Signature header on every request."
              />
              <VerifySnippet />
            </>
          )}
          {hooks.isError ? (
            <ErrorState error={hooks.error} retry={() => hooks.refetch()} what="webhooks" />
          ) : hooks.isPending ? (
            <Skeleton className="h-12" />
          ) : !hooks.data?.length ? (
            <EmptyState
              icon={Webhook}
              title="No webhooks"
              description="Send bugs, run results and release decisions to your own systems."
            />
          ) : (
            <ul className="divide-y rounded-lg border">
              {hooks.data.map((h) => (
                <li key={h.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                  <span
                    className={cn(
                      'size-2 rounded-full',
                      !h.enabled
                        ? 'bg-muted-foreground'
                        : h.failureCount
                          ? 'bg-warning'
                          : 'bg-success',
                    )}
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      {h.name}
                      {!h.enabled && (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
                          Off
                        </span>
                      )}
                      {h.project && (
                        <span className="rounded bg-muted px-1.5 text-[11px]">{h.project.key}</span>
                      )}
                    </div>
                    <div className="truncate font-mono text-xs text-muted-foreground">{h.url}</div>
                    <div className="text-xs text-muted-foreground">
                      {h.events.includes('*')
                        ? 'All events'
                        : `${h.events.length} event${h.events.length === 1 ? '' : 's'}`}
                      {h.lastSuccessAt && ` · last delivered ${timeAgo(h.lastSuccessAt)}`}
                      {h.failureCount > 0 && (
                        <span className="text-warning-text">
                          {' '}
                          · {h.failureCount} failed in a row
                        </span>
                      )}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      action.mutate(
                        { id: h.id, action: 'ping' },
                        { onSuccess: () => toast.success('Test event queued') },
                      )
                    }
                  >
                    <Send /> Send test
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setLog(h)}>
                    Deliveries
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`${h.name} actions`}>
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setEditing(h)}>Edit</DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => save.mutate({ id: h.id, enabled: !h.enabled })}
                      >
                        {h.enabled ? 'Turn off' : 'Turn on'}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          confirm(
                            'Create a new signing secret? The old one stops working immediately.',
                          ) &&
                          action.mutate(
                            { id: h.id, action: 'rotate-secret' },
                            { onSuccess: (r) => r?.secret && setSecret(r.secret) },
                          )
                        }
                      >
                        New signing secret
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() =>
                          confirm(`Delete "${h.name}"?`) &&
                          action.mutate({ id: h.id, action: 'delete' })
                        }
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {editing && (
        <WebhookDialog
          orgId={orgId}
          hook={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onCreated={(s) => setSecret(s)}
        />
      )}
      {log && <DeliveriesDialog orgId={orgId} hook={log} onClose={() => setLog(null)} />}
    </section>
  );
}

function VerifySnippet() {
  const code = `// Node.js: verify a QAForge webhook
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // older than 5 minutes
  const expected = createHmac('sha256', secret).update(\`\${t}.\${rawBody}\`).digest('hex');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
// Drop repeats with the QAForge-Delivery header (the event id).`;
  return (
    <pre
      tabIndex={0}
      aria-label="Verification example"
      className="overflow-x-auto rounded-lg border bg-muted/50 p-3 font-mono text-[12px] leading-5"
    >
      {code}
    </pre>
  );
}

function WebhookDialog({
  orgId,
  hook,
  onClose,
  onCreated,
}: {
  orgId: string;
  hook: WebhookRow | null;
  onClose: () => void;
  onCreated: (secret: string) => void;
}) {
  const projects = useProjects(orgId);
  const save = useSaveWebhook(orgId);
  const [name, setName] = useState(hook?.name ?? '');
  const [url, setUrl] = useState(hook?.url ?? 'https://');
  const [projectId, setProjectId] = useState(hook?.project?.id ?? '');
  const [events, setEvents] = useState<string[]>(
    hook?.events ?? ['bug.created', 'release.approved', 'release.rejected'],
  );
  const allEvents = events.includes('*');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(
              { id: hook?.id, name, url, projectId: projectId || null, events },
              {
                onSuccess: (r) => {
                  if (!hook && 'secret' in r) onCreated((r as { secret: string }).secret);
                  toast.success(hook ? 'Webhook saved' : 'Webhook added');
                  onClose();
                },
                onError: (err) => toast.error(err.message),
              },
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>{hook ? 'Edit webhook' : 'Add webhook'}</DialogTitle>
            <DialogDescription>
              Your endpoint should answer with a 2xx status within 10 seconds.
            </DialogDescription>
          </DialogHeader>
          <label className="grid gap-1 text-sm font-medium">
            Name
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              placeholder="Ops alerts"
            />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            URL
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
              type="url"
              className="font-mono"
            />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            Project
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="h-9 rounded-md border bg-background px-2 text-sm font-normal"
            >
              <option value="">All projects</option>
              {projects.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-sm font-medium">Events</legend>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={allEvents} onCheckedChange={(v) => setEvents(v ? ['*'] : [])} />{' '}
              All events, including future ones
            </label>
            {!allEvents &&
              WEBHOOK_EVENT_TYPES.map((ev) => (
                <label key={ev} className="flex items-start gap-2 text-sm">
                  <Checkbox
                    className="mt-0.5"
                    checked={events.includes(ev)}
                    onCheckedChange={(v) =>
                      setEvents((x) => (v ? [...x, ev] : x.filter((y) => y !== ev)))
                    }
                  />
                  <span>
                    <code className="text-xs">{ev}</code>
                    <span className="block text-xs text-muted-foreground">
                      {WEBHOOK_EVENTS[ev]}
                    </span>
                  </span>
                </label>
              ))}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || !events.length || save.isPending}>
              {hook ? 'Save' : 'Add webhook'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeliveriesDialog({
  orgId,
  hook,
  onClose,
}: {
  orgId: string;
  hook: WebhookRow;
  onClose: () => void;
}) {
  const deliveries = useDeliveries(orgId, hook.id);
  const redeliver = useRedeliver(orgId, hook.id);
  const [open, setOpen] = useState<string | null>(null);
  const STATUS: Record<string, string> = {
    SUCCEEDED: 'bg-success-subtle text-success-text',
    FAILED: 'bg-destructive-subtle text-destructive-text',
    PENDING: 'bg-muted text-muted-foreground',
    SENDING: 'bg-primary-subtle text-primary',
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Deliveries · {hook.name}</DialogTitle>
          <DialogDescription>The last 50 events sent to {hook.url}.</DialogDescription>
        </DialogHeader>
        {deliveries.isPending ? (
          <Skeleton className="h-32" />
        ) : !deliveries.data?.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            Nothing sent yet. Use “Send test”.
          </p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {deliveries.data.map((d) => (
              <li key={d.id} className="px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 text-[11px] font-semibold',
                      STATUS[d.status],
                    )}
                  >
                    {d.status.toLowerCase()}
                  </span>
                  <code className="text-xs">{d.event}</code>
                  <span className="text-xs text-muted-foreground">
                    {timeAgo(d.createdAt)} · {d.attempts} attempt{d.attempts === 1 ? '' : 's'}
                    {d.responseStatus !== null && ` · HTTP ${d.responseStatus}`}
                    {d.durationMs !== null && ` · ${d.durationMs} ms`}
                    {d.status === 'PENDING' &&
                      d.attempts > 0 &&
                      ` · next try ${new Date(d.nextAttemptAt).toLocaleTimeString()}`}
                  </span>
                  <span className="ml-auto flex gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setOpen(open === d.id ? null : d.id)}
                      aria-expanded={open === d.id}
                    >
                      Details
                    </Button>
                    {(d.status === 'FAILED' || d.status === 'SUCCEEDED') && (
                      <Button size="sm" variant="ghost" onClick={() => redeliver.mutate(d.id)}>
                        Send again
                      </Button>
                    )}
                  </span>
                </div>
                {d.error && <p className="mt-1 text-xs text-destructive-text">{d.error}</p>}
                {open === d.id && (
                  <pre
                    tabIndex={0}
                    className="mt-2 max-h-64 overflow-auto rounded border bg-muted/50 p-2 font-mono text-[11px]"
                  >
                    {JSON.stringify(d.payload, null, 2)}
                    {d.responseBody ? `\n\n— response —\n${d.responseBody}` : ''}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
