'use client';
import { useState } from 'react';
import { Loader2, RotateCcw, Workflow } from 'lucide-react';
import { toast } from 'sonner';
import {
  BUG_STATUSES,
  humanize,
  workflowProblems,
  type BugStatus,
  type BugTransitions,
} from '@qaforge/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/ui/states';
import { useBugWorkflow, useSaveWorkflow, type WorkflowView } from '@/hooks/customization';

/** A grid of From × To checkboxes. Each row is a status, each tick a move people may make. */
export function WorkflowEditor({ projectId, canEdit }: { projectId: string; canEdit: boolean }) {
  const wf = useBugWorkflow(projectId);
  if (wf.isLoading) return <Skeleton className="h-64 w-full" />;
  if (wf.isError || !wf.data)
    return <ErrorState error={wf.error} retry={() => wf.refetch()} what="the bug workflow" />;
  // Re-mount when the saved workflow changes so the draft starts from it.
  return (
    <Editor
      key={JSON.stringify(wf.data.transitions)}
      projectId={projectId}
      view={wf.data}
      canEdit={canEdit}
    />
  );
}

function Editor({
  projectId,
  view,
  canEdit,
}: {
  projectId: string;
  view: WorkflowView;
  canEdit: boolean;
}) {
  const save = useSaveWorkflow(projectId);
  const [draft, setDraft] = useState<BugTransitions>(view.transitions);
  const problems = workflowProblems(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(view.transitions);
  const toggle = (from: BugStatus, to: BugStatus, on: boolean) =>
    setDraft({
      ...draft,
      [from]: on
        ? BUG_STATUSES.filter((s) => s === to || draft[from].includes(s))
        : draft[from].filter((s) => s !== to),
    });

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Choose which status changes people can make on bugs in this project. The board, the bug
          page, the API and synced trackers all follow it. Closing still needs a resolution.
        </p>
        <Badge variant={view.isDefault ? 'secondary' : 'default'}>
          <Workflow className="size-3" aria-hidden />
          {view.isDefault ? 'Default workflow' : 'Custom workflow'}
        </Badge>
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <caption className="sr-only">
            Allowed bug status changes. Rows are the current status, columns the new status.
          </caption>
          <thead className="bg-muted/50">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                From ↓ / To →
              </th>
              {BUG_STATUSES.map((s) => (
                <th key={s} scope="col" className="px-2 py-2 text-center text-xs font-medium">
                  {humanize(s)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {BUG_STATUSES.map((from) => (
              <tr key={from} className="border-t">
                <th scope="row" className="px-3 py-2 text-left font-medium whitespace-nowrap">
                  {humanize(from)}
                </th>
                {BUG_STATUSES.map((to) => (
                  <td key={to} className="px-2 py-2 text-center">
                    {from === to ? (
                      <span className="text-muted-foreground" aria-hidden>
                        —
                      </span>
                    ) : (
                      <Checkbox
                        aria-label={`${humanize(from)} to ${humanize(to)}`}
                        checked={draft[from].includes(to)}
                        disabled={!canEdit}
                        onCheckedChange={(c) => toggle(from, to, c === true)}
                      />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problems.length > 0 && (
        <ul
          role="alert"
          className="grid gap-1 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {problems.map((p) => (
            <li key={p}>{p.replace(/[A-Z_]{3,}/g, (m) => humanize(m))}</li>
          ))}
        </ul>
      )}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!dirty || problems.length > 0 || save.isPending}
            onClick={() =>
              save.mutate(draft, {
                onSuccess: () => toast.success('Workflow saved'),
                onError: (e) => toast.error(e.message),
              })
            }
          >
            {save.isPending && <Loader2 className="animate-spin" />} Save workflow
          </Button>
          {dirty && (
            <Button variant="ghost" onClick={() => setDraft(view.transitions)}>
              Discard changes
            </Button>
          )}
          {!view.isDefault && (
            <Button
              variant="outline"
              disabled={save.isPending}
              onClick={() =>
                save.mutate(null, {
                  onSuccess: () => toast.success('Back to the default workflow'),
                  onError: (e) => toast.error(e.message),
                })
              }
            >
              <RotateCcw /> Use the default
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
