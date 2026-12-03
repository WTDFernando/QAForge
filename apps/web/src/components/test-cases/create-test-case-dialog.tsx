'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  humanize,
  PRIORITIES,
  TEST_CASE_TYPES,
  type Priority,
  type TestCaseType,
} from '@qaforge/shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useCreateTestCase, useSuites } from '@/hooks/qa';
import {
  cleanValues,
  CustomFieldInputs,
  missingRequired,
} from '@/components/customization/custom-fields';
import { fieldsFor, useCustomFields, useTemplates, type TemplateRow } from '@/hooks/customization';

/** Quick create: title (+ optional suite/priority/type), then continue in the full editor. */
export function CreateTestCaseDialog({
  open,
  onOpenChange,
  projectId,
  basePath,
  suiteId,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  basePath: string;
  suiteId?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New test case</DialogTitle>
          <DialogDescription>
            Add steps, data and requirement links on the next screen.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <Form
            projectId={projectId}
            basePath={basePath}
            suiteId={suiteId}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Form({
  projectId,
  basePath,
  suiteId,
  onDone,
}: {
  projectId: string;
  basePath: string;
  suiteId?: string;
  onDone: () => void;
}) {
  const router = useRouter();
  const create = useCreateTestCase(projectId);
  const suites = useSuites(projectId);
  const [title, setTitle] = useState('');
  const [suite, setSuite] = useState(suiteId && suiteId !== 'none' ? suiteId : 'none');
  const [priority, setPriority] = useState<Priority>('MEDIUM');
  const [type, setType] = useState<TestCaseType>('FUNCTIONAL');
  const [error, setError] = useState<string | null>(null);
  const fields = fieldsFor(useCustomFields(projectId).data, 'TEST_CASE');
  // Only required fields are asked for here; the rest are on the next screen.
  const requiredFields = fields.filter((f) => f.required);
  const templates = useTemplates(projectId, 'TEST_CASE').data ?? [];
  const [template, setTemplate] = useState<TemplateRow | null>();
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [fieldError, setFieldError] = useState<string>();
  const apply = (t: TemplateRow) => {
    const c = t.content as {
      priority?: Priority;
      type?: TestCaseType;
      customFields?: Record<string, unknown>;
    };
    setTemplate(t);
    if (c.priority) setPriority(c.priority);
    if (c.type) setType(c.type);
    setValues({ ...c.customFields, ...values });
  };
  const fallback = templates.find((t) => t.isDefault);
  // Fill in the default template once it has loaded (adjusting state during render, not in an effect).
  if (fallback && template === undefined) apply(fallback);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError('Enter a title');
    const missing = missingRequired(requiredFields, values);
    if (missing.length) return setFieldError(`Fill in ${missing.join(', ')}`);
    const c = (template?.content ?? {}) as {
      preconditions?: string;
      steps?: { action: string; expected: string }[];
      tags?: string[];
    };
    try {
      const tc = await create.mutateAsync({
        ...(c.preconditions && { preconditions: c.preconditions }),
        ...(c.steps?.length && { steps: c.steps }),
        ...(c.tags?.length && { tags: c.tags }),
        ...(fields.length > 0 && {
          customFields: Object.fromEntries(
            Object.entries(cleanValues(values)).filter(([, v]) => v !== null),
          ),
        }),
        title,
        suiteId: suite === 'none' ? null : suite,
        priority,
        type,
      });
      toast.success(`${tc.ref} created`);
      onDone();
      router.push(`${basePath}/test-cases/${tc.ref}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not create test case');
    }
  };

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {templates.length > 0 && (
        <FormField id="tc-template" label="Template">
          <Select
            value={template?.id ?? 'none'}
            onValueChange={(id) => {
              const t = templates.find((x) => x.id === id);
              if (t) apply(t);
              else setTemplate(null);
            }}
          >
            <SelectTrigger id="tc-template" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Blank</SelectItem>
              {templates.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                  {t.isDefault ? ' (default)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
      )}
      <FormField id="tc-title" label="Title" error={error ?? undefined}>
        <Input
          id="tc-title"
          autoFocus
          value={title}
          onChange={(e) => (setTitle(e.target.value), setError(null))}
          placeholder="e.g. Declined card shows an error"
          aria-invalid={!!error}
        />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-3">
        <FormField id="tc-suite" label="Suite">
          <Select value={suite} onValueChange={setSuite}>
            <SelectTrigger id="tc-suite" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Unsorted</SelectItem>
              {suites.data?.suites.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
        <FormField id="tc-priority" label="Priority">
          <Select value={priority} onValueChange={(v) => setPriority(v as Priority)}>
            <SelectTrigger id="tc-priority" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  {humanize(p)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
        <FormField id="tc-type" label="Type">
          <Select value={type} onValueChange={(v) => setType(v as TestCaseType)}>
            <SelectTrigger id="tc-type" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TEST_CASE_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  {humanize(t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
      </div>
      {requiredFields.length > 0 && (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">Required fields</legend>
          <CustomFieldInputs
            fields={requiredFields}
            values={values}
            onChange={setValues}
            idPrefix="tc-cf"
          />
          {fieldError && (
            <p role="alert" className="text-xs text-destructive">
              {fieldError}
            </p>
          )}
        </fieldset>
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending && <Loader2 className="animate-spin" />} Create and edit
        </Button>
      </DialogFooter>
    </form>
  );
}
