'use client';
import { useState } from 'react';
import { FileStack, Loader2, MoreHorizontal, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  BUG_SEVERITIES,
  humanize,
  PRIORITIES,
  TEST_CASE_TYPES,
  type TemplateEntity,
} from '@qaforge/shared';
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
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FormField } from '@/components/ui/form-field';
import { Input, Textarea } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState, ErrorState } from '@/components/ui/states';
import {
  fieldsFor,
  useCustomFields,
  useDeleteTemplate,
  useSaveTemplate,
  useTemplates,
  type TemplateRow,
} from '@/hooks/customization';
import { cleanValues, CustomFieldInputs } from './custom-fields';

const ENTITY_LABEL: Record<TemplateEntity, string> = { BUG: 'Bug', TEST_CASE: 'Test case' };
const UNSET = '__unset';

export function TemplatesManager({
  projectId,
  entity,
  canEdit,
}: {
  projectId: string;
  entity: TemplateEntity;
  canEdit: boolean;
}) {
  const list = useTemplates(projectId, entity);
  const save = useSaveTemplate(projectId);
  const remove = useDeleteTemplate(projectId);
  const [dialog, setDialog] = useState<{ row: TemplateRow | null } | null>(null);
  const [deleting, setDeleting] = useState<TemplateRow | null>(null);
  const what = entity === 'BUG' ? 'bugs' : 'test cases';

  if (list.isLoading) return <Skeleton className="h-24 w-full" />;
  if (list.isError)
    return <ErrorState error={list.error} retry={() => list.refetch()} what="templates" />;
  const rows = list.data ?? [];

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Starting points for new {what}. The default one is filled in for everyone; others can be
          picked in the form.
        </p>
        {canEdit && (
          <Button size="sm" variant="outline" onClick={() => setDialog({ row: null })}>
            <Plus /> New {ENTITY_LABEL[entity].toLowerCase()} template
          </Button>
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyState
          className="rounded-lg border border-dashed py-8"
          icon={FileStack}
          title={`No ${ENTITY_LABEL[entity].toLowerCase()} templates`}
          description={`Save the steps and fields your team always fills in for ${what}.`}
        />
      ) : (
        <ul className="divide-y rounded-lg border" aria-label={`${ENTITY_LABEL[entity]} templates`}>
          {rows.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 font-medium">
                  {t.name}
                  {t.isDefault && (
                    <Badge>
                      <Star className="size-3" aria-hidden /> Default
                    </Badge>
                  )}
                </div>
                <div className="truncate text-xs text-muted-foreground">{summary(t)}</div>
              </div>
              {canEdit && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${t.name}`}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setDialog({ row: t })}>
                      <Pencil /> Edit
                    </DropdownMenuItem>
                    {!t.isDefault && (
                      <DropdownMenuItem
                        onSelect={() =>
                          save.mutate(
                            { id: t.id, input: { isDefault: true } },
                            { onSuccess: () => toast.success(`“${t.name}” is now the default`) },
                          )
                        }
                      >
                        <Star /> Make default
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(t)}>
                      <Trash2 /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          {dialog && (
            <TemplateForm
              projectId={projectId}
              entity={entity}
              row={dialog.row}
              pending={save.isPending}
              onCancel={() => setDialog(null)}
              onSubmit={async (input) => {
                await save.mutateAsync({ id: dialog.row?.id, input });
                toast.success('Template saved');
                setDialog(null);
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete “{deleting?.name}”?</DialogTitle>
            <DialogDescription>Items already made from it stay as they are.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(deleting!.id, {
                  onSuccess: () => {
                    toast.success('Template deleted');
                    setDeleting(null);
                  },
                })
              }
            >
              Delete template
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function summary(t: TemplateRow) {
  const c = t.content as Record<string, unknown>;
  const steps = ((c.stepsToReproduce ?? c.steps) as unknown[] | undefined)?.length ?? 0;
  const parts = [
    steps ? `${steps} step${steps === 1 ? '' : 's'}` : null,
    c.severity ? humanize(String(c.severity)) : null,
    c.priority ? `${humanize(String(c.priority))} priority` : null,
    c.type ? humanize(String(c.type)) : null,
    Object.keys(t.content.customFields ?? {}).length
      ? `${Object.keys(t.content.customFields ?? {}).length} field values`
      : null,
  ].filter(Boolean);
  return parts.join(' · ') || 'Empty';
}

function TemplateForm({
  projectId,
  entity,
  row,
  pending,
  onCancel,
  onSubmit,
}: {
  projectId: string;
  entity: TemplateEntity;
  row: TemplateRow | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (input: Record<string, unknown>) => Promise<void>;
}) {
  const fields = fieldsFor(useCustomFields(projectId).data, entity);
  const c = (row?.content ?? {}) as Record<string, unknown>;
  const [name, setName] = useState(row?.name ?? '');
  const [isDefault, setIsDefault] = useState(row?.isDefault ?? false);
  const [title, setTitle] = useState(String(c.title ?? ''));
  const [steps, setSteps] = useState(
    entity === 'BUG'
      ? ((c.stepsToReproduce as string[] | undefined) ?? []).join('\n')
      : ((c.steps as { action: string; expected: string }[] | undefined) ?? [])
          .map((s) => (s.expected ? `${s.action} => ${s.expected}` : s.action))
          .join('\n'),
  );
  const [expected, setExpected] = useState(String(c.expectedResult ?? ''));
  const [actual, setActual] = useState(String(c.actualResult ?? ''));
  const [preconditions, setPreconditions] = useState(String(c.preconditions ?? ''));
  const [tags, setTags] = useState(((c.tags as string[] | undefined) ?? []).join(', '));
  const [severity, setSeverity] = useState(String(c.severity ?? UNSET));
  const [priority, setPriority] = useState(String(c.priority ?? UNSET));
  const [type, setType] = useState(String(c.type ?? UNSET));
  const [values, setValues] = useState<Record<string, unknown>>(row?.content.customFields ?? {});
  const [error, setError] = useState<string>();
  const lines = steps
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const opt = (v: string) => (v === UNSET ? undefined : v);
  const customFields = Object.fromEntries(
    Object.entries(cleanValues(values)).filter(([, v]) => v !== null),
  );

  const content =
    entity === 'BUG'
      ? {
          title,
          stepsToReproduce: lines,
          expectedResult: expected,
          actualResult: actual,
          severity: opt(severity),
          priority: opt(priority),
          customFields,
        }
      : {
          preconditions,
          steps: lines.map((l) => {
            const [action, exp] = l.split('=>').map((x) => x.trim());
            return { action: action ?? '', expected: exp ?? '' };
          }),
          priority: opt(priority),
          type: opt(type),
          tags: tags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          customFields,
        };

  const pick = (
    id: string,
    label: string,
    value: string,
    set: (v: string) => void,
    options: readonly string[],
  ) => (
    <FormField id={id} label={label}>
      <Select value={value} onValueChange={set}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={UNSET}>
            <span className="text-muted-foreground">Leave as is</span>
          </SelectItem>
          {options.map((o) => (
            <SelectItem key={o} value={o}>
              {humanize(o)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim()) return setError('Give the template a name');
        try {
          await onSubmit(
            row
              ? { name: name.trim(), isDefault, content }
              : { entity, name: name.trim(), isDefault, content },
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Could not save the template');
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {row ? 'Edit template' : `New ${ENTITY_LABEL[entity].toLowerCase()} template`}
        </DialogTitle>
        <DialogDescription>Anything left empty stays empty in the form.</DialogDescription>
      </DialogHeader>
      <FormField id="tpl-name" label="Template name" error={error}>
        <Input
          id="tpl-name"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={entity === 'BUG' ? 'Payment bug' : 'API check'}
        />
      </FormField>
      <div className="flex items-center gap-2">
        <Checkbox
          id="tpl-default"
          checked={isDefault}
          onCheckedChange={(v) => setIsDefault(v === true)}
        />
        <label htmlFor="tpl-default" className="text-sm">
          Use for every new {ENTITY_LABEL[entity].toLowerCase()} in this project
        </label>
      </div>
      {entity === 'BUG' ? (
        <>
          <FormField id="tpl-title" label="Title starts with">
            <Input
              id="tpl-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="[Payments] "
            />
          </FormField>
          <FormField id="tpl-steps" label="Steps to reproduce" hint="One per line.">
            <Textarea
              id="tpl-steps"
              rows={4}
              value={steps}
              onChange={(e) => setSteps(e.target.value)}
            />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="tpl-expected" label="Expected">
              <Textarea
                id="tpl-expected"
                rows={2}
                value={expected}
                onChange={(e) => setExpected(e.target.value)}
              />
            </FormField>
            <FormField id="tpl-actual" label="Actual">
              <Textarea
                id="tpl-actual"
                rows={2}
                value={actual}
                onChange={(e) => setActual(e.target.value)}
              />
            </FormField>
            {pick('tpl-severity', 'Severity', severity, setSeverity, BUG_SEVERITIES)}
            {pick('tpl-priority', 'Priority', priority, setPriority, PRIORITIES)}
          </div>
        </>
      ) : (
        <>
          <FormField id="tpl-pre" label="Preconditions">
            <Textarea
              id="tpl-pre"
              rows={2}
              value={preconditions}
              onChange={(e) => setPreconditions(e.target.value)}
            />
          </FormField>
          <FormField
            id="tpl-steps"
            label="Steps"
            hint="One per line. Add the expected result after =>, e.g. Call GET /health => 200 OK"
          >
            <Textarea
              id="tpl-steps"
              rows={4}
              value={steps}
              onChange={(e) => setSteps(e.target.value)}
            />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            {pick('tpl-priority', 'Priority', priority, setPriority, PRIORITIES)}
            {pick('tpl-type', 'Type', type, setType, TEST_CASE_TYPES)}
          </div>
          <FormField id="tpl-tags" label="Tags" hint="Separate with commas.">
            <Input id="tpl-tags" value={tags} onChange={(e) => setTags(e.target.value)} />
          </FormField>
        </>
      )}
      {fields.length > 0 && (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">Field values</legend>
          <CustomFieldInputs
            fields={fields.map((f) => ({ ...f, required: false }))}
            values={values}
            onChange={setValues}
            idPrefix="tpl-cf"
          />
        </fieldset>
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending && <Loader2 className="animate-spin" />} Save template
        </Button>
      </DialogFooter>
    </form>
  );
}
