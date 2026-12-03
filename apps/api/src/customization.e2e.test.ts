import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMember, bootTestApp, createOrg, signUp, type TestUser } from './test/helpers';

let app: INestApplication;
let owner: TestUser;
let qa: TestUser;
let orgId: string;
let pid: string;
const base = () => `/v1/projects/${pid}`;
const idOf = async (u: TestUser) =>
  (await u.agent('get', '/v1/me').expect(200)).body.user.id as string;

beforeAll(async () => {
  app = await bootTestApp();
  owner = await signUp(app, 'Custom Owner');
  orgId = (await createOrg(owner)).id;
  qa = await signUp(app, 'Custom QA');
  await addMember(owner, orgId, qa, 'QA_ENGINEER');
  pid = (
    await owner
      .agent('post', `/v1/orgs/${orgId}/projects`)
      .send({ name: 'Custom', key: 'CUS' })
      .expect(201)
  ).body.id;
});
afterAll(async () => {
  await app.close();
});

describe('custom fields', () => {
  let impactId: string;

  it('creates fields with keys made from labels; only managers can', async () => {
    const impact = await owner
      .agent('post', `${base()}/custom-fields`)
      .send({
        entity: 'BUG',
        label: 'Customer impact',
        type: 'SELECT',
        options: [
          { value: 'high', label: 'High', color: 'red' },
          { value: 'low', label: 'Low' },
        ],
        required: true,
      })
      .expect(201);
    impactId = impact.body.id;
    expect(impact.body).toMatchObject({ key: 'customer_impact', position: 0 });
    await owner
      .agent('post', `${base()}/custom-fields`)
      .send({ entity: 'BUG', label: 'Owner', type: 'USER' })
      .expect(201);
    await owner
      .agent('post', `${base()}/custom-fields`)
      .send({ entity: 'BUG', label: 'Customer impact', type: 'TEXT' })
      .expect(409);
    await owner
      .agent('post', `${base()}/custom-fields`)
      .send({ entity: 'REQUIREMENT', label: 'Regulation', type: 'TEXT' })
      .expect(201);
    await qa
      .agent('post', `${base()}/custom-fields`)
      .send({ entity: 'BUG', label: 'Nope', type: 'TEXT' })
      .expect(403);
    const list = await qa.agent('get', `${base()}/custom-fields?entity=BUG`).expect(200);
    expect(list.body.map((f: { key: string }) => f.key)).toEqual(['customer_impact', 'owner']);
  });

  it('checks values on bugs: required, options and people', async () => {
    const bad = await qa
      .agent('post', `${base()}/bugs`)
      .send({ title: 'Missing impact', customFields: { customer_impact: 'huge', nope: 1 } })
      .expect(400);
    expect(bad.body.message).toMatch(/Customer impact must be one of its options/);
    expect(bad.body.message).toMatch(/Unknown field "nope"/);
    await qa.agent('post', `${base()}/bugs`).send({ title: 'No impact' }).expect(400);
    const stranger = await idOf(await signUp(app, 'Stranger'));
    const qaId = await idOf(qa);
    await qa
      .agent('post', `${base()}/bugs`)
      .send({ title: 'x', customFields: { customer_impact: 'low', owner: stranger } })
      .expect(400);

    const bug = await qa
      .agent('post', `${base()}/bugs`)
      .send({ title: 'Totals wrong', customFields: { customer_impact: 'high', owner: qaId } })
      .expect(201);
    expect(bug.body.customFields).toEqual({ customer_impact: 'high', owner: qaId });

    // Updates merge; null clears an optional field but not a required one.
    const upd = await qa
      .agent('patch', `${base()}/bugs/${bug.body.id}`)
      .send({ customFields: { owner: null } })
      .expect(200);
    expect(upd.body.customFields).toEqual({ customer_impact: 'high' });
    await qa
      .agent('patch', `${base()}/bugs/${bug.body.id}`)
      .send({ customFields: { customer_impact: null } })
      .expect(400);
  });

  it('archives fields: old values stay, new ones are refused, required no longer applies', async () => {
    await owner
      .agent('patch', `${base()}/custom-fields/${impactId}`)
      .send({ archived: true })
      .expect(200);
    await qa.agent('post', `${base()}/bugs`).send({ title: 'Fine now' }).expect(201);
    await qa
      .agent('post', `${base()}/bugs`)
      .send({ title: 'x', customFields: { customer_impact: 'low' } })
      .expect(400);
    const all = await qa.agent('get', `${base()}/custom-fields?entity=BUG`).expect(200);
    expect(all.body.find((f: { id: string }) => f.id === impactId).archivedAt).toBeTruthy();
    await owner
      .agent('patch', `${base()}/custom-fields/${impactId}`)
      .send({ archived: false, required: false })
      .expect(200);
  });

  it('works on requirements and test cases', async () => {
    const req = await qa
      .agent('post', `${base()}/requirements`)
      .send({ title: 'PSD2', type: 'FEATURE', customFields: { regulation: 'EU PSD2' } })
      .expect(201);
    expect(req.body.customFields).toEqual({ regulation: 'EU PSD2' });
    await qa
      .agent('post', `${base()}/test-cases`)
      .send({ title: 'Pay', customFields: { regulation: 'x' } })
      .expect(400);
  });

  it('audits field changes', async () => {
    const audit = await owner
      .agent('get', `/v1/orgs/${orgId}/audit?entityType=custom_field`)
      .expect(200);
    expect(audit.body.items.length).toBeGreaterThanOrEqual(4);
  });
});

describe('templates', () => {
  it('keeps one default per item and checks content', async () => {
    const a = await owner
      .agent('post', `${base()}/templates`)
      .send({
        entity: 'BUG',
        name: 'Payment bug',
        isDefault: true,
        content: { stepsToReproduce: ['Open checkout', 'Pay'], severity: 'MAJOR' },
      })
      .expect(201);
    expect(a.body.content.stepsToReproduce).toEqual(['Open checkout', 'Pay']);
    const b = await owner
      .agent('post', `${base()}/templates`)
      .send({ entity: 'BUG', name: 'UI bug', isDefault: true, content: { severity: 'MINOR' } })
      .expect(201);
    await owner
      .agent('post', `${base()}/templates`)
      .send({ entity: 'BUG', name: 'UI bug', content: {} })
      .expect(409);
    await owner
      .agent('post', `${base()}/templates`)
      .send({ entity: 'BUG', name: 'Bad', content: { customFields: { nope: 1 } } })
      .expect(400);
    const list = (await qa.agent('get', `${base()}/templates?entity=BUG`).expect(200)).body;
    expect(
      list.filter((t: { isDefault: boolean }) => t.isDefault).map((t: { id: string }) => t.id),
    ).toEqual([b.body.id]);
    await qa.agent('delete', `${base()}/templates/${a.body.id}`).expect(403);
    await owner.agent('delete', `${base()}/templates/${a.body.id}`).expect(204);
  });
});

describe('bug workflow', () => {
  it('uses the default until a project saves its own', async () => {
    const w = await qa.agent('get', `${base()}/bug-workflow`).expect(200);
    expect(w.body.isDefault).toBe(true);
    expect(w.body.transitions.NEW).toContain('TRIAGED');
  });

  it('rejects workflows that strand bugs, saves good ones and enforces them', async () => {
    const def = (await qa.agent('get', `${base()}/bug-workflow`).expect(200)).body.defaults;
    const bad = await owner
      .agent('put', `${base()}/bug-workflow`)
      .send({ transitions: { NEW: ['TRIAGED'], TRIAGED: ['NEW'] } })
      .expect(400);
    expect(JSON.stringify(bad.body)).toMatch(/could never be closed/);
    await qa.agent('put', `${base()}/bug-workflow`).send({ reset: true }).expect(403);

    // A strict workflow: New can only go to Triaged.
    const saved = await owner
      .agent('put', `${base()}/bug-workflow`)
      .send({ transitions: { ...def, NEW: ['TRIAGED'] } })
      .expect(200);
    expect(saved.body).toMatchObject({ isDefault: false, transitions: { NEW: ['TRIAGED'] } });

    const bug = (await qa.agent('post', `${base()}/bugs`).send({ title: 'Flow' }).expect(201)).body;
    await qa
      .agent('post', `${base()}/bugs/${bug.id}/status`)
      .send({ status: 'IN_PROGRESS' })
      .expect(400);
    await qa
      .agent('post', `${base()}/bugs/${bug.id}/status`)
      .send({ status: 'TRIAGED' })
      .expect(200);

    const reset = await owner
      .agent('put', `${base()}/bug-workflow`)
      .send({ reset: true })
      .expect(200);
    expect(reset.body.isDefault).toBe(true);
  });
});
