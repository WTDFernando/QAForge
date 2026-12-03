import { z } from 'zod';
import { BUG_SEVERITIES, BUG_STATUSES, BUG_TRANSITIONS, type BugStatus } from './bugs';
import { PRIORITIES, TEST_CASE_TYPES, testStepSchema } from './qa';

// ---- custom fields ---------------------------------------------------------------------------

export const CUSTOM_FIELD_TYPES = [
  'TEXT',
  'NUMBER',
  'DATE',
  'CHECKBOX',
  'SELECT',
  'MULTI_SELECT',
  'USER',
  'URL',
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];
export const CUSTOM_FIELD_TYPE_LABEL: Record<CustomFieldType, string> = {
  TEXT: 'Text',
  NUMBER: 'Number',
  DATE: 'Date',
  CHECKBOX: 'Checkbox',
  SELECT: 'Single choice',
  MULTI_SELECT: 'Multiple choice',
  USER: 'Person',
  URL: 'Link',
};

/** Items that can have custom fields (the database also allows test runs, kept for later). */
export const CUSTOM_FIELD_ENTITIES = ['BUG', 'TEST_CASE', 'REQUIREMENT'] as const;
export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number];
export const CUSTOM_FIELD_ENTITY_LABEL: Record<CustomFieldEntity, string> = {
  BUG: 'Bugs',
  TEST_CASE: 'Test cases',
  REQUIREMENT: 'Requirements',
};
export const MAX_CUSTOM_FIELDS = 30;

const optionSchema = z.object({
  value: z.string().trim().min(1).max(60),
  label: z.string().trim().min(1).max(100),
  color: z
    .string()
    .regex(/^(gray|red|orange|yellow|green|blue|purple|pink)$/)
    .optional(),
});
export type CustomFieldOption = z.infer<typeof optionSchema>;

const options = z
  .array(optionSchema)
  .max(100)
  .refine((o) => new Set(o.map((x) => x.value.toLowerCase())).size === o.length, {
    message: 'Each option needs a different value',
  });

/** "Customer impact" → "customer_impact" */
export function fieldKey(label: string) {
  const k = label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return /^[a-z]/.test(k) ? k : `f_${k}`.slice(0, 40);
}

export const customFieldSchema = z
  .object({
    entity: z.enum(CUSTOM_FIELD_ENTITIES),
    label: z.string().trim().min(1).max(60),
    /** Stable key used in the API and exports; made from the label when left out. */
    key: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, numbers and _ (start with a letter)')
      .optional(),
    type: z.enum(CUSTOM_FIELD_TYPES),
    options: options.default([]),
    required: z.boolean().default(false),
  })
  .refine((f) => !['SELECT', 'MULTI_SELECT'].includes(f.type) || f.options.length > 0, {
    message: 'Add at least one option',
    path: ['options'],
  });
export type CustomFieldInput = z.infer<typeof customFieldSchema>;

/** Type, key and item can't change once values exist; everything else can. */
export const updateCustomFieldSchema = z.object({
  label: z.string().trim().min(1).max(60).optional(),
  options: options.optional(),
  required: z.boolean().optional(),
  position: z.number().int().min(0).max(1000).optional(),
  archived: z.boolean().optional(),
});
export type UpdateCustomFieldInput = z.infer<typeof updateCustomFieldSchema>;

export interface CustomFieldDef {
  id: string;
  entity: CustomFieldEntity;
  key: string;
  label: string;
  type: CustomFieldType;
  options: CustomFieldOption[];
  required: boolean;
  position: number;
  archivedAt: string | Date | null;
}

export type CustomValues = Record<string, unknown>;

const isEmpty = (v: unknown) =>
  v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

function checkValue(f: CustomFieldDef, v: unknown): string | null {
  const allowed = new Set(f.options.map((o) => o.value));
  switch (f.type) {
    case 'TEXT':
      return typeof v === 'string' && v.length <= 2000
        ? null
        : 'must be text up to 2000 characters';
    case 'NUMBER':
      return typeof v === 'number' && Number.isFinite(v) ? null : 'must be a number';
    case 'DATE':
      return typeof v === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(v) &&
        !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
        ? null
        : 'must be a date (YYYY-MM-DD)';
    case 'CHECKBOX':
      return typeof v === 'boolean' ? null : 'must be true or false';
    case 'SELECT':
      return typeof v === 'string' && allowed.has(v) ? null : 'must be one of its options';
    case 'MULTI_SELECT':
      return Array.isArray(v) &&
        v.every((x) => typeof x === 'string' && allowed.has(x)) &&
        new Set(v).size === v.length
        ? null
        : 'must be a list of its options';
    case 'USER':
      return typeof v === 'string' && z.uuid().safeParse(v).success ? null : 'must be a person';
    case 'URL':
      return typeof v === 'string' && /^https?:\/\/\S+$/i.test(v) && v.length <= 2000
        ? null
        : 'must be an http(s) link';
  }
}

/**
 * Check values against the project's fields.
 * - create: `before` is undefined; every required field needs a value.
 * - update: only the keys sent change; null or "" clears a value (not allowed for required fields).
 * Values of archived fields are kept but can't be set.
 */
export function validateCustomValues(
  defs: CustomFieldDef[],
  input: unknown,
  before?: CustomValues,
): { values: CustomValues; errors: string[] } {
  const errors: string[] = [];
  const sent = (input ?? {}) as CustomValues;
  if (typeof sent !== 'object' || Array.isArray(sent))
    return { values: before ?? {}, errors: ['Custom fields must be an object'] };
  const active = new Map(defs.filter((d) => !d.archivedAt).map((d) => [d.key, d]));
  const values: CustomValues = { ...(before ?? {}) };
  for (const [key, v] of Object.entries(sent)) {
    const f = active.get(key);
    if (!f) {
      errors.push(`Unknown field "${key}"`);
      continue;
    }
    if (isEmpty(v)) {
      delete values[key];
      continue;
    }
    const problem = checkValue(f, v);
    if (problem) errors.push(`${f.label} ${problem}`);
    else values[key] = v;
  }
  for (const f of active.values())
    if (f.required && isEmpty(values[f.key]) && (!before || key(sent, f.key)))
      errors.push(`${f.label} is required`);
  return { values, errors };
}
const key = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Show a stored value as text (lists, exports, chat messages). */
export function formatCustomValue(f: CustomFieldDef, v: unknown, people?: Map<string, string>) {
  if (isEmpty(v)) return '';
  const label = (x: unknown) => f.options.find((o) => o.value === x)?.label ?? String(x);
  switch (f.type) {
    case 'CHECKBOX':
      return v ? 'Yes' : 'No';
    case 'SELECT':
      return label(v);
    case 'MULTI_SELECT':
      return (v as unknown[]).map(label).join(', ');
    case 'USER':
      return people?.get(String(v)) ?? String(v);
    default:
      return String(v);
  }
}

// ---- templates ---------------------------------------------------------------------------

export const TEMPLATE_ENTITIES = ['BUG', 'TEST_CASE'] as const;
export type TemplateEntity = (typeof TEMPLATE_ENTITIES)[number];

export const bugTemplateContentSchema = z.object({
  title: z.string().max(300).default(''),
  stepsToReproduce: z.array(z.string().max(2000)).max(50).default([]),
  expectedResult: z.string().max(5000).default(''),
  actualResult: z.string().max(5000).default(''),
  severity: z.enum(BUG_SEVERITIES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  component: z.string().trim().max(100).nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).default({}),
});
export type BugTemplateContent = z.infer<typeof bugTemplateContentSchema>;

export const testCaseTemplateContentSchema = z.object({
  preconditions: z.string().max(10000).default(''),
  steps: z.array(testStepSchema).max(200).default([]),
  priority: z.enum(PRIORITIES).optional(),
  type: z.enum(TEST_CASE_TYPES).optional(),
  tags: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(30).default([]),
  customFields: z.record(z.string(), z.unknown()).default({}),
});
export type TestCaseTemplateContent = z.infer<typeof testCaseTemplateContentSchema>;

const templateBase = {
  name: z.string().trim().min(1).max(80),
  /** Applied when a new item is opened in this project */
  isDefault: z.boolean().default(false),
};
export const templateSchema = z.discriminatedUnion('entity', [
  z.object({ entity: z.literal('BUG'), ...templateBase, content: bugTemplateContentSchema }),
  z.object({
    entity: z.literal('TEST_CASE'),
    ...templateBase,
    content: testCaseTemplateContentSchema,
  }),
]);
export type TemplateInput = z.infer<typeof templateSchema>;
export const updateTemplateSchema = z.object({
  name: templateBase.name.optional(),
  isDefault: z.boolean().optional(),
  content: z.unknown().optional(),
});

// ---- bug workflow ----------------------------------------------------------------------------

export type BugTransitions = Record<BugStatus, BugStatus[]>;

export const bugWorkflowSchema = z
  .object({
    transitions: z.partialRecord(z.enum(BUG_STATUSES), z.array(z.enum(BUG_STATUSES)).max(7)),
  })
  .transform((w) => ({
    transitions: Object.fromEntries(
      BUG_STATUSES.map((s) => [s, [...new Set(w.transitions[s] ?? [])]]),
    ) as BugTransitions,
  }))
  .superRefine((w, ctx) => {
    for (const [from, tos] of Object.entries(w.transitions))
      if (tos.includes(from as BugStatus))
        ctx.addIssue({ code: 'custom', message: `${from} can’t move to itself` });
    for (const message of workflowProblems(w.transitions))
      ctx.addIssue({ code: 'custom', message });
  });
export type BugWorkflowInput = z.infer<typeof bugWorkflowSchema>;

/** Every status must be reachable from New, and every bug must be able to get to Closed. */
export function workflowProblems(t: BugTransitions): string[] {
  const reach = (start: BugStatus, next: (s: BugStatus) => BugStatus[]) => {
    const seen = new Set<BugStatus>([start]);
    const queue = [start];
    while (queue.length)
      for (const n of next(queue.shift()!))
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
    return seen;
  };
  const fromNew = reach('NEW', (s) => t[s] ?? []);
  const toClosed = reach('CLOSED', (s) => BUG_STATUSES.filter((f) => (t[f] ?? []).includes(s)));
  const out: string[] = [];
  const unreachable = BUG_STATUSES.filter((s) => !fromNew.has(s));
  if (unreachable.length) out.push(`No path from New to ${unreachable.join(', ')}`);
  const stuck = BUG_STATUSES.filter((s) => !toClosed.has(s));
  if (stuck.length) out.push(`Bugs in ${stuck.join(', ')} could never be closed`);
  return out;
}

/** The project's bug workflow (its own, or the default). */
export function bugTransitionsFor(settings: unknown): BugTransitions {
  const custom = (settings as { bugWorkflow?: { transitions?: Partial<BugTransitions> } } | null)
    ?.bugWorkflow?.transitions;
  if (!custom) return BUG_TRANSITIONS;
  return Object.fromEntries(
    BUG_STATUSES.map((s) => [s, (custom[s] ?? []).filter((x) => BUG_STATUSES.includes(x))]),
  ) as BugTransitions;
}

export function canMoveBugIn(t: BugTransitions, from: BugStatus, to: BugStatus) {
  return from === to || t[from].includes(to);
}
