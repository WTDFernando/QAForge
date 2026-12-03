import { describe, expect, it } from 'vitest';
import {
  canAssignRole,
  createOrganizationSchema,
  createProjectSchema,
  formatRef,
  hasPermission,
  isRole,
  parseRef,
  ROLE_PERMISSIONS,
  ROLES,
  BUG_TRANSITIONS,
  bugTransitionsFor,
  bugWorkflowSchema,
  canMoveBugIn,
  customFieldSchema,
  fieldKey,
  formatCustomValue,
  templateSchema,
  validateCustomValues,
  type CustomFieldDef,
} from './index';

describe('RBAC', () => {
  it('owner has every permission any other role has', () => {
    for (const role of ROLES) {
      for (const p of ROLE_PERMISSIONS[role]) expect(hasPermission('OWNER', p)).toBe(true);
    }
  });
  it('client is read-only plus approvals', () => {
    expect(hasPermission('CLIENT', 'testcase:read')).toBe(true);
    expect(hasPermission('CLIENT', 'release:approve')).toBe(true);
    expect(hasPermission('CLIENT', 'testcase:write')).toBe(false);
    expect(hasPermission('CLIENT', 'bug:write')).toBe(false);
  });
  it('viewer cannot write', () => {
    for (const p of ROLE_PERMISSIONS.VIEWER) expect(p.endsWith(':read')).toBe(true);
  });
  it('developers execute runs and comment but do not create runs', () => {
    expect(hasPermission('DEVELOPER', 'run:execute')).toBe(true);
    expect(hasPermission('DEVELOPER', 'comment:write')).toBe(true);
    expect(hasPermission('DEVELOPER', 'run:create')).toBe(false);
    expect(hasPermission('QA_ENGINEER', 'run:create')).toBe(true);
  });
  it('developer can log bugs but not approve test cases', () => {
    expect(hasPermission('DEVELOPER', 'bug:write')).toBe(true);
    expect(hasPermission('DEVELOPER', 'testcase:approve')).toBe(false);
  });
  it('role assignment respects hierarchy', () => {
    expect(canAssignRole('OWNER', 'OWNER')).toBe(true);
    expect(canAssignRole('ADMIN', 'OWNER')).toBe(false);
    expect(canAssignRole('ADMIN', 'ADMIN')).toBe(true);
    expect(canAssignRole('ADMIN', 'VIEWER')).toBe(true);
    expect(canAssignRole('QA_LEAD', 'VIEWER')).toBe(false);
  });
  it('isRole guards strings', () => {
    expect(isRole('QA_LEAD')).toBe(true);
    expect(isRole('ROOT')).toBe(false);
    expect(isRole(3)).toBe(false);
  });
});

describe('schemas', () => {
  it('validates project keys', () => {
    expect(createProjectSchema.safeParse({ name: 'Payments', key: 'PAY' }).success).toBe(true);
    expect(createProjectSchema.safeParse({ name: 'Payments', key: 'pay' }).success).toBe(false);
    expect(createProjectSchema.safeParse({ name: 'P', key: 'PAY' }).success).toBe(false);
  });
});

describe('slugs', () => {
  it('rejects reserved and malformed slugs', () => {
    expect(createOrganizationSchema.safeParse({ name: 'Acme', slug: 'acme' }).success).toBe(true);
    expect(createOrganizationSchema.safeParse({ name: 'Acme', slug: 'login' }).success).toBe(false);
    expect(createOrganizationSchema.safeParse({ name: 'Acme', slug: '-acme' }).success).toBe(false);
  });
});

describe('refs', () => {
  it('round-trips', () => {
    const ref = formatRef('testCase', 142);
    expect(ref).toBe('TC-0142');
    expect(parseRef(ref)).toEqual({ kind: 'testCase', seq: 142 });
    expect(parseRef(' tc-7 ')).toEqual({ kind: 'testCase', seq: 7 });
    expect(formatRef('requirement', 12345)).toBe('REQ-12345');
  });
  it('rejects junk', () => {
    expect(parseRef('XX-1')).toBeNull();
    expect(parseRef('TC-0')).toBeNull();
    expect(parseRef('nope')).toBeNull();
  });
});

describe('custom fields, templates and workflow', () => {
  const defs: CustomFieldDef[] = [
    {
      id: '1',
      entity: 'BUG',
      key: 'impact',
      label: 'Impact',
      type: 'SELECT',
      options: [
        { value: 'high', label: 'High' },
        { value: 'low', label: 'Low' },
      ],
      required: true,
      position: 0,
      archivedAt: null,
    },
    {
      id: '2',
      entity: 'BUG',
      key: 'customers',
      label: 'Customers',
      type: 'NUMBER',
      options: [],
      required: false,
      position: 1,
      archivedAt: null,
    },
    {
      id: '3',
      entity: 'BUG',
      key: 'due',
      label: 'Due',
      type: 'DATE',
      options: [],
      required: false,
      position: 2,
      archivedAt: null,
    },
    {
      id: '4',
      entity: 'BUG',
      key: 'old',
      label: 'Old',
      type: 'TEXT',
      options: [],
      required: false,
      position: 3,
      archivedAt: new Date(),
    },
  ];

  it('makes keys from labels', () => {
    expect(fieldKey('Customer impact')).toBe('customer_impact');
    expect(fieldKey('Café № 1')).toBe('cafe_no_1');
    expect(fieldKey('2nd line')).toBe('f_2nd_line');
  });

  it('checks values on create', () => {
    expect(validateCustomValues(defs, {}).errors).toEqual(['Impact is required']);
    expect(
      validateCustomValues(defs, {
        impact: 'mid',
        customers: '3',
        due: '2026-02-30x',
        old: 'x',
        nope: 1,
      }).errors,
    ).toEqual([
      'Impact must be one of its options',
      'Customers must be a number',
      'Due must be a date (YYYY-MM-DD)',
      'Unknown field "old"',
      'Unknown field "nope"',
      'Impact is required',
    ]);
    expect(validateCustomValues(defs, { impact: 'high', customers: 12 })).toEqual({
      values: { impact: 'high', customers: 12 },
      errors: [],
    });
  });

  it('merges on update and keeps archived values', () => {
    const before = { impact: 'high', customers: 3, old: 'kept' };
    expect(validateCustomValues(defs, { customers: null }, before)).toEqual({
      values: { impact: 'high', old: 'kept' },
      errors: [],
    });
    expect(validateCustomValues(defs, { impact: '' }, before).errors).toEqual([
      'Impact is required',
    ]);
    // A required field that was never set doesn't block unrelated edits.
    expect(validateCustomValues(defs, { customers: 1 }, {}).errors).toEqual([]);
  });

  it('formats values for people', () => {
    expect(formatCustomValue(defs[0]!, 'high')).toBe('High');
    expect(formatCustomValue({ ...defs[0]!, type: 'MULTI_SELECT' }, ['high', 'low'])).toBe(
      'High, Low',
    );
    expect(formatCustomValue({ ...defs[1]!, type: 'CHECKBOX' }, false)).toBe('No');
  });

  it('needs options for choice fields', () => {
    expect(
      customFieldSchema.safeParse({ entity: 'BUG', label: 'Team', type: 'SELECT' }).success,
    ).toBe(false);
    expect(
      customFieldSchema.safeParse({
        entity: 'BUG',
        label: 'Team',
        type: 'SELECT',
        options: [
          { value: 'a', label: 'A' },
          { value: 'A', label: 'B' },
        ],
      }).success,
    ).toBe(false);
  });

  it('accepts a workflow only if every bug can get from New to Closed', () => {
    const ok = bugWorkflowSchema.safeParse({
      transitions: { ...BUG_TRANSITIONS, NEW: ['IN_PROGRESS', 'CLOSED'] },
    });
    expect(ok.success).toBe(true);
    const bad = bugWorkflowSchema.safeParse({
      transitions: { NEW: ['TRIAGED'], TRIAGED: ['NEW'] },
    });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues.map((i) => i.message)).toEqual([
      'No path from New to IN_PROGRESS, FIXED, READY_FOR_RETEST, CLOSED, REOPENED',
      'Bugs in NEW, TRIAGED, IN_PROGRESS, FIXED, READY_FOR_RETEST, REOPENED could never be closed',
    ]);
    expect(
      bugWorkflowSchema.safeParse({
        transitions: { ...BUG_TRANSITIONS, NEW: ['NEW', 'TRIAGED', 'CLOSED'] },
      }).success,
    ).toBe(false);
  });

  it('uses the project workflow when it has one', () => {
    expect(bugTransitionsFor({})).toBe(BUG_TRANSITIONS);
    const t = bugTransitionsFor({ bugWorkflow: { transitions: { NEW: ['CLOSED'] } } });
    expect(canMoveBugIn(t, 'NEW', 'CLOSED')).toBe(true);
    expect(canMoveBugIn(t, 'NEW', 'TRIAGED')).toBe(false);
    expect(t.CLOSED).toEqual([]);
  });

  it('validates template content per item', () => {
    expect(
      templateSchema.safeParse({
        entity: 'BUG',
        name: 'Payment bug',
        content: { severity: 'CRITICAL', stepsToReproduce: ['Pay'] },
      }).success,
    ).toBe(true);
    expect(
      templateSchema.safeParse({
        entity: 'TEST_CASE',
        name: 'API case',
        content: { steps: [{ action: 'Call', expected: '200' }], tags: ['API'] },
      }).data?.content,
    ).toMatchObject({ tags: ['api'] });
    expect(
      templateSchema.safeParse({ entity: 'BUG', name: 'x', content: { severity: 'HUGE' } }).success,
    ).toBe(false);
  });
});
