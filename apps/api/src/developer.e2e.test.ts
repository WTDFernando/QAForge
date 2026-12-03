import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPrisma } from '@qaforge/db';
import { addMember, bootTestApp, createOrg, signUp, type TestUser } from './test/helpers';

let app: INestApplication;
let owner: TestUser;
let qa: TestUser;
let orgId: string;
let otherOrgPid: string;
let pid: string;
const prisma = getPrisma();
const http = () => request(app.getHttpServer());
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  app = await bootTestApp();
  owner = await signUp(app, 'Dev Owner');
  orgId = (await createOrg(owner)).id;
  qa = await signUp(app, 'Dev QA');
  await addMember(owner, orgId, qa, 'QA_ENGINEER');
  pid = (
    await owner
      .agent('post', `/v1/orgs/${orgId}/projects`)
      .send({ name: 'Dev', key: 'DEV' })
      .expect(201)
  ).body.id;
  const other = (await createOrg(qa)).id;
  otherOrgPid = (
    await qa
      .agent('post', `/v1/orgs/${other}/projects`)
      .send({ name: 'Mine', key: 'MIN' })
      .expect(201)
  ).body.id;
});
afterAll(async () => {
  await app.close();
});

describe('personal API tokens', () => {
  let readToken: string;
  let writeToken: string;

  it('is shown once, stored hashed, and works as its owner', async () => {
    const res = await qa
      .agent('post', `/v1/orgs/${orgId}/api-tokens`)
      .send({ name: 'Read scripts', scope: 'READ', expiresInDays: 30 })
      .expect(201);
    readToken = res.body.token;
    expect(readToken).toMatch(/^qaf_pat_/);
    const stored = await prisma.apiToken.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(stored.tokenHash).not.toContain(readToken);
    const list = (await qa.agent('get', `/v1/orgs/${orgId}/api-tokens`).expect(200)).body;
    expect(list[0]).toMatchObject({ name: 'Read scripts', prefix: readToken.slice(0, 12) });
    expect(JSON.stringify(list)).not.toContain(readToken);

    const cases = await http()
      .get(`/v1/projects/${pid}/test-cases`)
      .set(bearer(readToken))
      .expect(200);
    expect(cases.body).toHaveProperty('items');
  });

  it('a read-only token can’t change anything', async () => {
    const res = await http()
      .post(`/v1/projects/${pid}/bugs`)
      .set(bearer(readToken))
      .send({ title: 'From a read token' })
      .expect(403);
    expect(res.body.message).toMatch(/read-only/);
  });

  it('works only in its own organization', async () => {
    // The owner of the token is a member of the other org too, but the token is not.
    await http().get(`/v1/projects/${otherOrgPid}/test-cases`).set(bearer(readToken)).expect(404);
  });

  it('a write token acts as its owner and is audited as an API token', async () => {
    writeToken = (
      await qa
        .agent('post', `/v1/orgs/${orgId}/api-tokens`)
        .send({ name: 'CI', scope: 'WRITE' })
        .expect(201)
    ).body.token;
    const bug = await http()
      .post(`/v1/projects/${pid}/bugs`)
      .set(bearer(writeToken))
      .send({ title: 'Created over the API' })
      .expect(201);
    const log = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: bug.body.id, action: 'create' },
    });
    expect(log.actorType).toBe('API_TOKEN');
    // Tokens can't mint more tokens.
    await http()
      .post(`/v1/orgs/${orgId}/api-tokens`)
      .set(bearer(writeToken))
      .send({ name: 'x' })
      .expect(403);
  });

  it('expired and revoked tokens stop working; only the owner or an admin can revoke', async () => {
    const t = (
      await qa.agent('post', `/v1/orgs/${orgId}/api-tokens`).send({ name: 'Short' }).expect(201)
    ).body;
    await prisma.apiToken.update({
      where: { id: t.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await http().get(`/v1/projects/${pid}/test-cases`).set(bearer(t.token)).expect(401);

    const ownerTokens = (await owner.agent('get', `/v1/orgs/${orgId}/api-tokens?all=1`).expect(200))
      .body;
    expect(ownerTokens.length).toBeGreaterThanOrEqual(3);
    const qaAll = (await qa.agent('get', `/v1/orgs/${orgId}/api-tokens?all=1`).expect(200)).body;
    expect(qaAll.every((x: { user: { email: string } }) => x.user.email === qa.email)).toBe(true);
    const read = ownerTokens.find((x: { name: string }) => x.name === 'Read scripts');
    await owner.agent('delete', `/v1/orgs/${orgId}/api-tokens/${read.id}`).expect(204);
    await http().get(`/v1/projects/${pid}/test-cases`).set(bearer(readToken)).expect(401);
  });

  it('Idempotency-Key replays the first response instead of creating twice', async () => {
    const send = (body: object) =>
      http()
        .post(`/v1/projects/${pid}/bugs`)
        .set(bearer(writeToken))
        .set('Idempotency-Key', 'bug-from-ci-42')
        .send(body);
    const first = await send({ title: 'Checkout crashes' }).expect(201);
    const again = await send({ title: 'Checkout crashes' }).expect(201);
    expect(again.body.id).toBe(first.body.id);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(await prisma.bug.count({ where: { projectId: pid, title: 'Checkout crashes' } })).toBe(
      1,
    );
    await send({ title: 'Something else' }).expect(422);
    await http()
      .post(`/v1/projects/${pid}/bugs`)
      .set(bearer(writeToken))
      .set('Idempotency-Key', 'bad key with spaces')
      .send({ title: 'x' })
      .expect(400);
  });
});

describe('webhooks', () => {
  let hookId: string;

  it('only admins manage them; the secret is shown once', async () => {
    const body = {
      name: 'Bugs to Ops',
      url: 'https://hooks.example.com/qaforge',
      events: ['bug.created', 'bug.status_changed'],
    };
    await qa.agent('post', `/v1/orgs/${orgId}/webhooks`).send(body).expect(403);
    await owner
      .agent('post', `/v1/orgs/${orgId}/webhooks`)
      .send({ ...body, events: [] })
      .expect(400);
    await owner
      .agent('post', `/v1/orgs/${orgId}/webhooks`)
      .send({ ...body, url: 'ftp://x.test' })
      .expect(400);
    const res = await owner.agent('post', `/v1/orgs/${orgId}/webhooks`).send(body).expect(201);
    hookId = res.body.id;
    expect(res.body.secret).toMatch(/^whsec_/);
    expect(res.body).not.toHaveProperty('secretEnc');
    const list = (await owner.agent('get', `/v1/orgs/${orgId}/webhooks`).expect(200)).body;
    expect(list[0].secretHint).toBe(`whsec_…${res.body.secret.slice(-4)}`);
  });

  it('records an event for matching endpoints in the same transaction as the change', async () => {
    // A second endpoint limited to another project must not get it.
    const other = (
      await owner
        .agent('post', `/v1/orgs/${orgId}/projects`)
        .send({ name: 'Other', key: 'OTH' })
        .expect(201)
    ).body.id;
    await owner
      .agent('post', `/v1/orgs/${orgId}/webhooks`)
      .send({ name: 'Only OTH', url: 'https://x.example.com/h', events: ['*'], projectId: other })
      .expect(201);
    const bug = (
      await qa
        .agent('post', `/v1/projects/${pid}/bugs`)
        .send({ title: 'Webhook me', severity: 'CRITICAL' })
        .expect(201)
    ).body;
    const d = await prisma.webhookDelivery.findMany({
      where: { event: 'bug.created', payload: { path: ['data', 'id'], equals: bug.id } },
    });
    expect(d).toHaveLength(1);
    expect(d[0]!.endpointId).toBe(hookId);
    expect(d[0]!.payload).toMatchObject({
      type: 'bug.created',
      project: { key: 'DEV' },
      data: { ref: bug.ref, title: 'Webhook me', severity: 'CRITICAL' },
    });
    await qa.agent('post', `/v1/projects/${pid}/bugs/${bug.id}/status`).send({ status: 'TRIAGED' });
    expect(
      await prisma.webhookDelivery.count({
        where: { endpointId: hookId, event: 'bug.status_changed' },
      }),
    ).toBe(1);
  });

  it('ping, delivery log, redeliver, rotate secret, delete', async () => {
    await owner.agent('post', `/v1/orgs/${orgId}/webhooks/${hookId}/ping`).expect(202);
    const log = (
      await owner.agent('get', `/v1/orgs/${orgId}/webhooks/${hookId}/deliveries`).expect(200)
    ).body;
    expect(log.map((x: { event: string }) => x.event)).toContain('ping');
    await prisma.webhookDelivery.update({
      where: { id: log[0].id },
      data: { status: 'FAILED', attempts: 6 },
    });
    const again = await owner
      .agent('post', `/v1/orgs/${orgId}/webhook-deliveries/${log[0].id}/redeliver`)
      .expect(202);
    expect(again.body.status).toBe('PENDING');
    const rotated = await owner
      .agent('post', `/v1/orgs/${orgId}/webhooks/${hookId}/rotate-secret`)
      .expect(201);
    expect(rotated.body.secret).toMatch(/^whsec_/);
    await owner
      .agent('patch', `/v1/orgs/${orgId}/webhooks/${hookId}`)
      .send({ enabled: false })
      .expect(200);
    await owner.agent('delete', `/v1/orgs/${orgId}/webhooks/${hookId}`).expect(204);
    const actions = (await prisma.auditLog.findMany({ where: { entityId: hookId } })).map(
      (a) => a.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining(['create', 'rotate_secret', 'update', 'delete']),
    );
  });
});
