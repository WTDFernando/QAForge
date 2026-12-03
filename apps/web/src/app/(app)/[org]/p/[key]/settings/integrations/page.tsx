'use client';
import { useState } from 'react';
import {
  Activity,
  Download,
  Link2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Send,
  SquareKanban,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { INTEGRATION_KINDS, type IntegrationKind } from '@qaforge/shared';
import { Badge } from '@/components/ui/badge';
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
import { PageHeader } from '@/components/shell/page-header';
import {
  IntegrationDialog,
  isTracker,
  KIND_LABEL,
} from '@/components/integrations/integration-dialog';
import { ProjectSettingsNav } from '@/components/projects/project-settings-nav';
import {
  useIntegrationAction,
  useIntegrationTasks,
  useIntegrations,
  useSaveIntegration,
  type IntegrationRow,
} from '@/hooks/integrations';
import { useCurrentProject } from '@/hooks/queries';
import { useCan } from '@/hooks/use-permission';
import { cn, timeAgo } from '@/lib/utils';

const INBOUND_HELP: Record<string, string> = {
  JIRA: 'In Jira: Settings → System → WebHooks → Create, paste this URL and tick “Issue updated”.',
  GITHUB:
    'In GitHub: repository Settings → Webhooks → Add webhook, paste this URL, content type application/json, and choose “Issues”.',
  GITLAB: 'In GitLab: project Settings → Webhooks, paste this URL and tick “Issues events”.',
};

export default function IntegrationsSettingsPage() {
  const { project } = useCurrentProject();
  const canEdit = useCan('project:update');
  const canImport = useCan('requirement:write');
  const list = useIntegrations(project?.id);
  const [dialog, setDialog] = useState<{
    kind: IntegrationKind;
    row: IntegrationRow | null;
  } | null>(null);
  const [inbound, setInbound] = useState<{ kind: IntegrationKind; url: string } | null>(null);
  const [importing, setImporting] = useState<IntegrationRow | null>(null);
  const [log, setLog] = useState<IntegrationRow | null>(null);

  if (!project)
    return (
      <div className="p-8">
        <Skeleton className="h-8 w-64" />
      </div>
    );

  const addMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm">
          <Plus /> Add integration
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {INTEGRATION_KINDS.map((k) => (
          <DropdownMenuItem key={k} onSelect={() => setDialog({ kind: k, row: null })}>
            {isTracker(k) ? <SquareKanban /> : <MessageSquare />} {KIND_LABEL[k]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <>
      <PageHeader
        breadcrumb={
          <>
            {project.name} / Settings / <span className="text-foreground">Integrations</span>
          </>
        }
        title="Project settings"
        actions={canEdit ? addMenu : undefined}
      />
      <ProjectSettingsNav />
      <div className="grid max-w-4xl gap-4 px-6 pb-10 lg:px-8">
        <p className="text-sm text-muted-foreground">
          Import requirements from Jira, GitHub or GitLab, open issues for new bugs and keep their
          status in sync both ways, and post updates to Slack or Teams.
        </p>
        {inbound && (
          <OneTimeSecret
            label="inbound webhook URL"
            value={inbound.url}
            note={
              <>
                {INBOUND_HELP[inbound.kind]} It brings status changes back into QAForge. You can
                make a new one later.
              </>
            }
          />
        )}
        {list.isLoading ? (
          <div className="grid gap-3">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
        ) : list.error ? (
          <ErrorState error={list.error} retry={() => void list.refetch()} what="integrations" />
        ) : !list.data?.length ? (
          <div className="rounded-xl border border-dashed">
            <EmptyState
              icon={Plug}
              title="No integrations yet"
              description={
                canEdit
                  ? 'Connect an issue tracker or a chat channel to get started.'
                  : 'A QA Lead or Admin can connect an issue tracker or a chat channel.'
              }
              action={canEdit ? addMenu : undefined}
            />
          </div>
        ) : (
          <ul className="grid gap-3" aria-label="Integrations">
            {list.data.map((i) => (
              <IntegrationCard
                key={i.id}
                projectId={project.id}
                row={i}
                canEdit={canEdit}
                canImport={canImport}
                onEdit={() => setDialog({ kind: i.kind, row: i })}
                onImport={() => setImporting(i)}
                onLog={() => setLog(i)}
                onInbound={(url) => setInbound({ kind: i.kind, url })}
              />
            ))}
          </ul>
        )}
      </div>
      {dialog && (
        <IntegrationDialog
          projectId={project.id}
          kind={dialog.kind}
          row={dialog.row}
          onClose={() => setDialog(null)}
          onCreated={(r) => r.inboundUrl && setInbound({ kind: r.kind, url: r.inboundUrl })}
        />
      )}
      {importing && (
        <ImportDialog
          projectId={project.id}
          row={importing}
          onClose={() => setImporting(null)}
          onStarted={() => setLog(importing)}
        />
      )}
      {log && <TasksDialog projectId={project.id} row={log} onClose={() => setLog(null)} />}
    </>
  );
}

function IntegrationCard({
  projectId,
  row: i,
  canEdit,
  canImport,
  onEdit,
  onImport,
  onLog,
  onInbound,
}: {
  projectId: string;
  row: IntegrationRow;
  canEdit: boolean;
  canImport: boolean;
  onEdit: () => void;
  onImport: () => void;
  onLog: () => void;
  onInbound: (url: string) => void;
}) {
  const action = useIntegrationAction(projectId);
  const save = useSaveIntegration(projectId);
  const tracker = isTracker(i.kind);
  const c = i.config;
  const target =
    i.kind === 'JIRA'
      ? `${String(c.baseUrl ?? '').replace(/^https?:\/\//, '')} · ${String(c.projectKey ?? '')}`
      : i.kind === 'GITHUB'
        ? `${String(c.owner)}/${String(c.repo)}`
        : i.kind === 'GITLAB'
          ? String(c.projectPath)
          : `${(c.events as string[] | undefined)?.length ?? 0} events`;
  const test = () =>
    action.mutate(
      { id: i.id, action: 'test' },
      {
        onSuccess: (r) =>
          r.ok
            ? toast.success(r.detail ?? 'Connected')
            : toast.error(r.detail ?? 'Could not connect'),
      },
    );
  return (
    <li className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div
          className="flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground"
          aria-hidden
        >
          {tracker ? <SquareKanban className="size-4" /> : <MessageSquare className="size-4" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold">{i.name}</h2>
            <Badge variant="outline">{KIND_LABEL[i.kind]}</Badge>
            {!i.enabled && <Badge variant="secondary">Off</Badge>}
            {tracker && c.syncBugs !== false && <Badge variant="secondary">Bug sync</Badge>}
          </div>
          <p className="truncate font-mono text-xs text-muted-foreground">{target}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {tracker && (
              <>
                <Link2 className="inline size-3" aria-hidden /> {i._count.links} linked ·{' '}
              </>
            )}
            {i.lastSyncAt
              ? `Last import ${timeAgo(i.lastSyncAt)}`
              : tracker
                ? 'Not imported yet'
                : `Added ${timeAgo(i.createdAt)}`}
          </p>
          {i.lastError && (
            <p
              role="alert"
              className="mt-2 rounded-md bg-destructive/10 px-2 py-1 text-xs text-destructive"
            >
              {i.lastError}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1">
          {canEdit && (
            <label className="mr-2 flex items-center gap-1.5 text-xs">
              <Checkbox
                checked={i.enabled}
                aria-label={`${i.name} enabled`}
                onCheckedChange={(v) =>
                  save.mutate(
                    { id: i.id, enabled: v === true },
                    { onError: (e) => toast.error(e.message) },
                  )
                }
              />
              On
            </label>
          )}
          {tracker && canImport && (
            <Button size="sm" variant="outline" onClick={onImport} disabled={!i.enabled}>
              <Download /> Import
            </Button>
          )}
          {canEdit && (
            <Button size="sm" variant="outline" onClick={test} disabled={action.isPending}>
              <Send /> Test
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label={`More actions for ${i.name}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onLog}>
                <Activity /> Activity
              </DropdownMenuItem>
              {canEdit && (
                <>
                  <DropdownMenuItem onSelect={onEdit}>
                    <Pencil /> Edit
                  </DropdownMenuItem>
                  {tracker && (
                    <DropdownMenuItem
                      onSelect={() =>
                        action.mutate(
                          { id: i.id, action: 'inbound-url' },
                          { onSuccess: (r) => r.inboundUrl && onInbound(r.inboundUrl) },
                        )
                      }
                    >
                      <RefreshCw /> New inbound URL
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-destructive"
                    onSelect={() => {
                      if (confirm(`Remove ${i.name}? Links to its issues are removed too.`))
                        action.mutate(
                          { id: i.id, action: 'delete' },
                          { onSuccess: () => toast.success(`${i.name} removed`) },
                        );
                    }}
                  >
                    <Trash2 /> Remove
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </li>
  );
}

function ImportDialog({
  projectId,
  row,
  onClose,
  onStarted,
}: {
  projectId: string;
  row: IntegrationRow;
  onClose: () => void;
  onStarted: () => void;
}) {
  const action = useIntegrationAction(projectId);
  const jira = row.kind === 'JIRA';
  const fallback = jira
    ? String(
        row.config.importJql ||
          `project = ${String(row.config.projectKey)} AND issuetype in (Story, Epic)`,
      )
    : String(row.config.importLabel || '');
  const [query, setQuery] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate(
              { id: row.id, action: 'import', query: query.trim() || undefined },
              {
                onSuccess: () => {
                  toast.success('Import started');
                  onClose();
                  onStarted();
                },
              },
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>Import requirements from {row.name}</DialogTitle>
            <DialogDescription>
              Each issue becomes a requirement (up to 500). Issues imported before are updated, not
              duplicated.
            </DialogDescription>
          </DialogHeader>
          <label className="grid gap-1 text-sm font-medium">
            {jira ? 'JQL' : 'Label'}
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={fallback}
              className="font-mono"
            />
            <span className="text-xs font-normal text-muted-foreground">
              Leave empty to use: {fallback || 'all open and closed issues'}
            </span>
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={action.isPending}>
              <Download /> Import
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const TASK_LABEL = { notify: 'Message', push_bug: 'Bug sync', import: 'Import' } as const;
const STATUS_TONE = {
  PENDING: 'text-muted-foreground',
  SENDING: 'text-muted-foreground',
  SUCCEEDED: 'text-success',
  FAILED: 'text-destructive',
} as const;

function describe(result: Record<string, unknown> | null) {
  if (!result) return '';
  if ('found' in result)
    return `${String(result.found)} found, ${String(result.created)} new, ${String(result.updated)} updated`;
  if ('created' in result) return `Opened ${String(result.created)}`;
  if ('updated' in result) return `Updated ${String(result.updated)}`;
  if ('sent' in result) return `Posted ${String(result.sent)}`;
  if ('skipped' in result) return `Skipped: ${String(result.skipped)}`;
  return '';
}

function TasksDialog({
  projectId,
  row,
  onClose,
}: {
  projectId: string;
  row: IntegrationRow;
  onClose: () => void;
}) {
  const tasks = useIntegrationTasks(projectId, row.id);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Activity · {row.name}</DialogTitle>
          <DialogDescription>
            The last 30 imports, bug syncs and messages. Failed syncs are retried for about 8 hours.
          </DialogDescription>
        </DialogHeader>
        {tasks.isLoading ? (
          <Skeleton className="h-32" />
        ) : tasks.error ? (
          <ErrorState error={tasks.error} what="this activity" />
        ) : !tasks.data?.length ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            Nothing has happened yet.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">What</th>
                <th className="py-1 font-medium">Status</th>
                <th className="py-1 font-medium">Result</th>
                <th className="py-1 text-right font-medium">When</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {tasks.data.map((t) => (
                <tr key={t.id}>
                  <td className="py-2">{TASK_LABEL[t.kind]}</td>
                  <td className={cn('py-2 text-xs font-medium', STATUS_TONE[t.status])}>
                    {t.status.toLowerCase()}
                    {t.attempts > 1 && ` · ${t.attempts} tries`}
                  </td>
                  <td className="max-w-xs py-2 text-xs break-words text-muted-foreground">
                    {t.error ?? describe(t.result)}
                  </td>
                  <td className="py-2 text-right text-xs whitespace-nowrap text-muted-foreground">
                    {timeAgo(t.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </DialogContent>
    </Dialog>
  );
}
