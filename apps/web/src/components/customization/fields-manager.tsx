'use client';
import { useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Loader2,
  Pencil,
  Plus,
  SlidersHorizontal,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  CUSTOM_FIELD_ENTITY_LABEL,
  CUSTOM_FIELD_TYPE_LABEL,
  CUSTOM_FIELD_TYPES,
  fieldKey,
  MAX_CUSTOM_FIELDS,
  type CustomFieldDef,
  type CustomFieldEntity,
  type CustomFieldOption,
  type CustomFieldType,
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
import { fieldsFor, useCustomFields, useReorderFields, useSaveField } from '@/hooks/customization';
import { OPTION_COLOR } from './custom-fields';

const isChoice = (t: CustomFieldType) => t === 'SELECT' || t === 'MULTI_SELECT';

/** "High | red" per line → options. Existing options keep their stored value. */
function parseOptions(text: string, existing: CustomFieldOption[] = []): CustomFieldOption[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [label, color] = l.split('|').map((x) => x.trim());
      return {
        value:
          existing.find((o) => o.label.toLowerCase() === label!.toLowerCase())?.value ??
          fieldKey(label!),
        label: label!,
        ...(color && color in OPTION_COLOR ? { color } : {}),
      };
    });
}
const optionsText = (o: CustomFieldOption[]) =>
  o.map((x) => (x.color ? `${x.label} | ${x.color}` : x.label)).join('\n');

export function FieldsManager({
  projectId,
  entity,
  canEdit,
}: {
  projectId: string;
  entity: CustomFieldEntity;
  canEdit: boolean;
}) {
  const all = useCustomFields(projectId);
  const save = useSaveField(projectId);
  const reorder = useReorderFields(projectId);
  const [dialog, setDialog] = useState<{ row: CustomFieldDef | null } | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  if (all.isLoading) return <Skeleton className="h-32 w-full" />;
  if (all.isError)
    return <ErrorState error={all.error} retry={() => all.refetch()} what="fields" />;
  const active = fieldsFor(all.data, entity);
  const archived = fieldsFor(all.data, entity, true).filter((f) => f.archivedAt);
  const what = CUSTOM_FIELD_ENTITY_LABEL[entity].toLowerCase();

  const move = (i: number, by: -1 | 1) => {
    const ids = active.map((f) => f.id);
    const [id] = ids.splice(i, 1);
    ids.splice(i + by, 0, id!);
    reorder.mutate({ entity, ids });
  };
  const archive = (f: CustomFieldDef, archived: boolean) =>
    save.mutate(
      { id: f.id, input: { archived } },
      {
        onSuccess: () =>
          toast.success(archived ? `“${f.label}” archived` : `“${f.label}” restored`),
        onError: (e) => toast.error(e.message),
      },
    );

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Extra fields on {what}, shown in forms, detail pages and exports. Up to{' '}
          {MAX_CUSTOM_FIELDS}.
        </p>
        {canEdit && (
          <Button
            size="sm"
            onClick={() => setDialog({ row: null })}
            disabled={active.length >= MAX_CUSTOM_FIELDS}
          >
            <Plus /> Add field
          </Button>
        )}
      </div>
      {active.length === 0 ? (
        <EmptyState
          className="rounded-lg border border-dashed py-10"
          icon={SlidersHorizontal}
          title={`No fields on ${what} yet`}
          description="Add fields like Customer impact, Team or Browser to capture what your process needs."
        />
      ) : (
        <ul
          className="divide-y rounded-lg border"
          aria-label={`${CUSTOM_FIELD_ENTITY_LABEL[entity]} fields`}
        >
          {active.map((f, i) => (
            <li key={f.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  {f.label}
                  {f.required && <Badge variant="warning">Required</Badge>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {CUSTOM_FIELD_TYPE_LABEL[f.type]} · <code>{f.key}</code>
                  {isChoice(f.type) && ` · ${f.options.map((o) => o.label).join(', ')}`}
                </div>
              </div>
              {canEdit && (
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Move ${f.label} up`}
                    disabled={i === 0 || reorder.isPending}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Move ${f.label} down`}
                    disabled={i === active.length - 1 || reorder.isPending}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Edit ${f.label}`}
                    onClick={() => setDialog({ row: f })}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Archive ${f.label}`}
                    onClick={() => archive(f, true)}
                  >
                    <Archive />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {archived.length > 0 && (
        <div className="grid gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="justify-self-start"
            aria-expanded={showArchived}
            onClick={() => setShowArchived(!showArchived)}
          >
            {showArchived ? 'Hide' : 'Show'} archived fields ({archived.length})
          </Button>
          {showArchived && (
            <ul className="divide-y rounded-lg border bg-muted/30">
              {archived.map((f) => (
                <li key={f.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                  <span className="flex-1 text-muted-foreground">
                    {f.label} · {CUSTOM_FIELD_TYPE_LABEL[f.type]}
                  </span>
                  {canEdit && (
                    <Button variant="ghost" size="sm" onClick={() => archive(f, false)}>
                      <ArchiveRestore /> Restore
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <Dialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent className="sm:max-w-lg">
          {dialog && (
            <FieldForm
              entity={entity}
              row={dialog.row}
              pending={save.isPending}
              onCancel={() => setDialog(null)}
              onSubmit={async (input) => {
                await save.mutateAsync({ id: dialog.row?.id, input });
                toast.success(dialog.row ? 'Field saved' : 'Field added');
                setDialog(null);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FieldForm({
  entity,
  row,
  pending,
  onCancel,
  onSubmit,
}: {
  entity: CustomFieldEntity;
  row: CustomFieldDef | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (input: Record<string, unknown> & { label: string }) => Promise<void>;
}) {
  const [label, setLabel] = useState(row?.label ?? '');
  const [type, setType] = useState<CustomFieldType>(row?.type ?? 'TEXT');
  const [options, setOptions] = useState(optionsText(row?.options ?? []));
  const [required, setRequired] = useState(row?.required ?? false);
  const [error, setError] = useState<string>();

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!label.trim()) return setError('Give the field a name');
        const opts = parseOptions(options, row?.options);
        if (isChoice(type) && !opts.length)
          return setError('Add at least one option, one per line');
        try {
          await onSubmit(
            row
              ? { label: label.trim(), required, ...(isChoice(type) && { options: opts }) }
              : {
                  entity,
                  label: label.trim(),
                  type,
                  required,
                  options: isChoice(type) ? opts : [],
                },
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Could not save the field');
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>{row ? 'Edit field' : 'Add field'}</DialogTitle>
        <DialogDescription>
          {row
            ? 'The type and key can’t change once a field exists.'
            : `A new field on ${CUSTOM_FIELD_ENTITY_LABEL[entity].toLowerCase()}.`}
        </DialogDescription>
      </DialogHeader>
      <FormField
        id="field-label"
        label="Name"
        error={error}
        hint={!row && label.trim() ? `Key in the API and exports: ${fieldKey(label)}` : undefined}
      >
        <Input
          id="field-label"
          autoFocus
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Customer impact"
        />
      </FormField>
      <FormField id="field-type" label="Type">
        <Select value={type} onValueChange={(v) => setType(v as CustomFieldType)} disabled={!!row}>
          <SelectTrigger id="field-type" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CUSTOM_FIELD_TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {CUSTOM_FIELD_TYPE_LABEL[t]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FormField>
      {isChoice(type) && (
        <FormField
          id="field-options"
          label="Options"
          hint="One per line. Add a colour after a bar: High | red (gray, red, orange, yellow, green, blue, purple, pink)."
        >
          <Textarea
            id="field-options"
            rows={5}
            value={options}
            onChange={(e) => setOptions(e.target.value)}
            placeholder={'High | red\nMedium | orange\nLow'}
          />
        </FormField>
      )}
      <div className="flex items-center gap-2">
        <Checkbox
          id="field-required"
          checked={required}
          onCheckedChange={(c) => setRequired(c === true)}
        />
        <label htmlFor="field-required" className="text-sm">
          Required when someone creates one in the app or the API
        </label>
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending && <Loader2 className="animate-spin" />} {row ? 'Save field' : 'Add field'}
        </Button>
      </DialogFooter>
    </form>
  );
}
