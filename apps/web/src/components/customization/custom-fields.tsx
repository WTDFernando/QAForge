'use client';
import { useState } from 'react';
import { Loader2, Pencil, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import {
  formatCustomValue,
  type CustomFieldDef,
  type CustomFieldEntity,
  type CustomValues,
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
import { fieldsFor, useCustomFields } from '@/hooks/customization';
import { useCurrentProject, useMembers } from '@/hooks/queries';
import { cn } from '@/lib/utils';

const NONE = '__none';

export const OPTION_COLOR: Record<string, string> = {
  gray: 'bg-muted-foreground',
  red: 'bg-red-500',
  orange: 'bg-orange-500',
  yellow: 'bg-yellow-500',
  green: 'bg-green-600',
  blue: 'bg-blue-500',
  purple: 'bg-purple-500',
  pink: 'bg-pink-500',
};

function Dot({ color }: { color?: string }) {
  if (!color) return null;
  return <span className={cn('size-2 shrink-0 rounded-full', OPTION_COLOR[color])} aria-hidden />;
}

/** People in the organization, for "Person" fields. */
function usePeople() {
  const { org } = useCurrentProject();
  const members = useMembers(org?.id);
  return (members.data ?? []).map((m) => ({ id: m.user.id, name: m.user.name }));
}

/** Form controls for a set of fields. Labels show "(required)" so the rule is announced too. */
export function CustomFieldInputs({
  fields,
  values,
  onChange,
  idPrefix = 'cf',
}: {
  fields: CustomFieldDef[];
  values: CustomValues;
  onChange: (values: CustomValues) => void;
  idPrefix?: string;
}) {
  const people = usePeople();
  if (!fields.length) return null;
  const set = (key: string, v: unknown) => onChange({ ...values, [key]: v });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map((f) => {
        const id = `${idPrefix}-${f.key}`;
        const label = f.required ? `${f.label} (required)` : f.label;
        const v = values[f.key];
        switch (f.type) {
          case 'CHECKBOX':
            return (
              <div key={f.key} className="flex items-center gap-2 self-end pb-2">
                <Checkbox
                  id={id}
                  checked={v === true}
                  onCheckedChange={(c) => set(f.key, c === true)}
                />
                <label htmlFor={id} className="text-sm font-medium">
                  {f.label}
                </label>
              </div>
            );
          case 'SELECT':
          case 'USER': {
            const items =
              f.type === 'SELECT'
                ? f.options.map((o) => ({ value: o.value, label: o.label, color: o.color }))
                : people.map((p) => ({ value: p.id, label: p.name, color: undefined }));
            return (
              <FormField key={f.key} id={id} label={label}>
                <Select
                  value={typeof v === 'string' ? v : NONE}
                  onValueChange={(x) => set(f.key, x === NONE ? null : x)}
                >
                  <SelectTrigger id={id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>
                      <span className="text-muted-foreground">Not set</span>
                    </SelectItem>
                    {items.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        <Dot color={o.color} /> {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            );
          }
          case 'MULTI_SELECT': {
            const chosen = Array.isArray(v) ? (v as string[]) : [];
            return (
              <fieldset key={f.key} className="grid gap-1.5 sm:col-span-2">
                <legend className="mb-1 text-sm font-medium">{label}</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {f.options.map((o) => (
                    <div key={o.value} className="flex items-center gap-2">
                      <Checkbox
                        id={`${id}-${o.value}`}
                        checked={chosen.includes(o.value)}
                        onCheckedChange={(c) =>
                          set(
                            f.key,
                            c === true ? [...chosen, o.value] : chosen.filter((x) => x !== o.value),
                          )
                        }
                      />
                      <label
                        htmlFor={`${id}-${o.value}`}
                        className="flex items-center gap-1.5 text-sm"
                      >
                        <Dot color={o.color} /> {o.label}
                      </label>
                    </div>
                  ))}
                </div>
              </fieldset>
            );
          }
          case 'TEXT':
            return (
              <FormField key={f.key} id={id} label={label}>
                <Textarea
                  id={id}
                  rows={2}
                  value={typeof v === 'string' ? v : ''}
                  onChange={(e) => set(f.key, e.target.value)}
                />
              </FormField>
            );
          default:
            return (
              <FormField key={f.key} id={id} label={label}>
                <Input
                  id={id}
                  type={f.type === 'NUMBER' ? 'number' : f.type === 'DATE' ? 'date' : 'url'}
                  inputMode={f.type === 'NUMBER' ? 'decimal' : undefined}
                  placeholder={f.type === 'URL' ? 'https://' : undefined}
                  value={v === undefined || v === null ? '' : String(v)}
                  onChange={(e) => {
                    const raw = e.target.value;
                    set(f.key, f.type === 'NUMBER' ? (raw === '' ? null : Number(raw)) : raw);
                  }}
                />
              </FormField>
            );
        }
      })}
    </div>
  );
}

/** Required fields that are still empty (checked in the form before the API does it again). */
export function missingRequired(fields: CustomFieldDef[], values: CustomValues) {
  return fields
    .filter((f) => f.required)
    .filter((f) => {
      const v = values[f.key];
      return v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
    })
    .map((f) => f.label);
}

/** Only the keys a person touched, with "" turned into null so the API clears them. */
export function cleanValues(values: CustomValues) {
  return Object.fromEntries(
    Object.entries(values).map(([k, v]) => [
      k,
      v === '' || (Array.isArray(v) && !v.length) ? null : v,
    ]),
  );
}

/** Read-only list of an item's values with an Edit button, for detail pages. */
export function CustomFieldsCard({
  projectId,
  entity,
  values,
  canEdit,
  onSave,
}: {
  projectId: string | undefined;
  entity: CustomFieldEntity;
  values: CustomValues | null | undefined;
  canEdit: boolean;
  onSave: (values: CustomValues) => Promise<unknown>;
}) {
  const all = useCustomFields(projectId);
  const people = usePeople();
  const [editing, setEditing] = useState(false);
  const current = values ?? {};
  const active = fieldsFor(all.data, entity);
  // Archived fields still show a value the item already has.
  const shown = fieldsFor(all.data, entity, true).filter(
    (f) => !f.archivedAt || current[f.key] !== undefined,
  );
  if (all.isLoading) return <Skeleton className="h-20 w-full" />;
  if (all.isError || !shown.length) return null;
  const names = new Map(people.map((p) => [p.id, p.name]));

  return (
    <section aria-labelledby={`cf-${entity}-h`} className="rounded-lg border p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id={`cf-${entity}-h`} className="flex items-center gap-2 text-sm font-semibold">
          <SlidersHorizontal className="size-4 text-muted-foreground" aria-hidden /> Fields
        </h2>
        {canEdit && active.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
            <Pencil /> Edit fields
          </Button>
        )}
      </div>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {shown.map((f) => {
          const text = formatCustomValue(f, current[f.key], names);
          const opt =
            f.type === 'SELECT' ? f.options.find((o) => o.value === current[f.key]) : undefined;
          return (
            <div key={f.key} className="grid gap-0.5">
              <dt className="text-xs text-muted-foreground">
                {f.label}
                {f.archivedAt ? ' (archived)' : ''}
              </dt>
              <dd className="flex items-center gap-1.5">
                {text ? (
                  f.type === 'URL' ? (
                    <a
                      href={text}
                      target="_blank"
                      rel="noreferrer"
                      className="truncate text-primary underline"
                    >
                      {text}
                    </a>
                  ) : (
                    <>
                      <Dot color={opt?.color} />
                      {text}
                    </>
                  )
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          {editing && (
            <EditFields
              fields={active}
              initial={current}
              onCancel={() => setEditing(false)}
              onSave={async (v) => {
                await onSave(v);
                setEditing(false);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function EditFields({
  fields,
  initial,
  onCancel,
  onSave,
}: {
  fields: CustomFieldDef[];
  initial: CustomValues;
  onCancel: () => void;
  onSave: (v: CustomValues) => Promise<void>;
}) {
  const [values, setValues] = useState<CustomValues>(initial);
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const missing = missingRequired(fields, values);
        if (missing.length) return setError(`Fill in ${missing.join(', ')}`);
        setSaving(true);
        try {
          const changed = Object.fromEntries([...touched].map((k) => [k, values[k]]));
          await onSave(cleanValues(changed));
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Could not save');
          toast.error('Fields not saved');
        } finally {
          setSaving(false);
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>Edit fields</DialogTitle>
        <DialogDescription>Fields your project added to this kind of item.</DialogDescription>
      </DialogHeader>
      <CustomFieldInputs
        fields={fields}
        values={values}
        idPrefix="edit-cf"
        onChange={(v) => {
          const keys = Object.keys(v).filter((k) => v[k] !== values[k]);
          setTouched(new Set([...touched, ...keys]));
          setValues(v);
        }}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          {saving && <Loader2 className="animate-spin" />} Save fields
        </Button>
      </DialogFooter>
    </form>
  );
}
