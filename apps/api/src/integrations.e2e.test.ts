import { createServer, type Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPrisma } from '@qaforge/db';
import { addMember, bootTestApp, createOrg, signUp, type TestUser } from './test/helpers';

let app: INestApplication;
let owner: TestUser;
let qa: TestUser;
let pid: string;
let server: Server;
let base = '';
const prisma = getPrisma();
const http = () => request(app.getHttpServer());
const hits: { url: string; auth?: string }[] = [];

beforeAll(async () => {
  // A stand-in for GitHub and Slack.
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      hits.push({ url: req.url!, auth: req.headers.authorization });
      if (req.headers.authorization === 'Bearer bad')
        return res.writeHead(401).end('{"message":"Bad credentials"}');
      res.setHeader('content-type', 'application/json');
      res.end(
        req.url!.startsWith('/slack')
          ? 'ok'
          : JSON.stringify({ full_name: 'acme/shop', has_issues: true }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  app = await bootTestApp();
  owner = await signUp(app, 'Int Owner');
  const orgId = (await createOrg(owner)).id;
  qa = await signUp(app, 'Int QA');
  await addMember(owner, orgId, qa, 'QA_ENGINEER');
  pid = (
    await owner
      .agent('post', `/v1/orgs/${orgId}/projects`)
      .send({ name: 'Shop', key: 'SHP' })
      .expect(201)
  ).body.id;
});
afterAll(async () => {
  await app.close();
  server.close();
});

describe('integrations', () => {
  let ghId: string;
  let inboundUrl: string;

  it('creates a tracker, never returns its token, and shows the inbound URL once', async () => {
    const res = await owner
      .agent('post', `/v1/projects/${pid}/integrations`)
      .send({
        kind: 'GITHUB',
        name: 'Shop repo',
        apiUrl: base,
        owner: 'acme',
        repo: 'shop',
        token: 'ghp_secret_value',
        syncBugs: true,
      })
      .expect(201);
    ghId = res.body.id;
    inboundUrl = res.body.inboundUrl;
    expect(inboundUrl).toMatch(new RegExp(`/v1/hooks/integrations/${ghId}/[\\w-]{20,}$`));
    expect(JSON.stringify(res.body)).not.toContain('ghp_secret_value');

    const list = (await qa.agent('get', `/v1/projects/${pid}/integrations`).expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      kind: 'GITHUB',
      hasInbound: true,
      config: { owner: 'acme', repo: 'shop' },
    });
    const text = JSON.stringify(list);
    expect(text).not.toContain('ghp_secret_value');
    expect(text).not.toContain(inboundUrl.split('/').at(-1));
  });

  it('only project admins can change integrations', async () => {
    await qa
      .agent('post', `/v1/projects/${pid}/integrations`)
      .send({ kind: 'SLACK', name: 'x', webhookUrl: `${base}/slack/x`, events: ['bug.created'] })
      .expect(403);
    await qa.agent('delete', `/v1/projects/${pid}/integrations/${ghId}`).expect(403);
  });

  it('tests the connection with the stored token, and reports failures plainly', async () => {
    const ok = (
      await owner.agent('post', `/v1/projects/${pid}/integrations/${ghId}/test`).expect(200)
    ).body;
    expect(ok).toEqual({ ok: true, detail: 'GitHub repository acme/shop' });
    expect(hits.at(-1)).toEqual({ url: '/repos/acme/shop', auth: 'Bearer ghp_secret_value' });

    // An empty token keeps the stored one; a new one replaces it.
    await owner
      .agent('patch', `/v1/projects/${pid}/integrations/${ghId}`)
      .send({ input: { name: 'Shop repo', apiUrl: base, owner: 'acme', repo: 'shop', token: '' } })
      .expect(200);
    await owner.agent('post', `/v1/projects/${pid}/integrations/${ghId}/test`).expect(200);
    expect(hits.at(-1)!.auth).toBe('Bearer ghp_secret_value');
    await owner
      .agent('patch', `/v1/projects/${pid}/integrations/${ghId}`)
      .send({
        input: {
          name: 'Shop repo',
          apiUrl: base,
          owner: 'acme',
          repo: 'shop',
          token: 'bad',
          syncBugs: true,
        },
      })
      .expect(200);
    const bad = (
      await owner.agent('post', `/v1/projects/${pid}/integrations/${ghId}/test`).expect(200)
    ).body;
    expect(bad.ok).toBe(false);
    expect(bad.detail).toMatch(/401|token/i);
    const row = await prisma.integration.findUniqueOrThrow({ where: { id: ghId } });
    expect(row.lastError).toBeTruthy();
  });

  it('starts an import as a background task', async () => {
    const res = await qa
      .agent('post', `/v1/projects/${pid}/integrations/${ghId}/import`)
      .send({ query: 'requirement' })
      .expect(202);
    const task = await prisma.integrationTask.findUniqueOrThrow({ where: { id: res.body.taskId } });
    expect(task).toMatchObject({
      kind: 'import',
      status: 'PENDING',
      payload: { query: 'requirement' },
    });
    const tasks = (
      await qa.agent('get', `/v1/projects/${pid}/integrations/${ghId}/tasks`).expect(200)
    ).body;
    expect(tasks[0].id).toBe(res.body.taskId);
  });

  it('applies status changes from the tracker to linked bugs, and does not echo them back', async () => {
    const bug = (
      await qa
        .agent('post', `/v1/projects/${pid}/bugs`)
        .send({ title: 'Total is wrong' })
        .expect(201)
    ).body;
    await prisma.externalLink.create({
      data: {
        integrationId: ghId,
        entityType: 'bug',
        entityId: bug.id,
        externalId: '42',
        externalKey: '#42',
        url: 'https://gh/42',
      },
    });
    const path = new URL(inboundUrl).pathname;
    const closed = { action: 'closed', issue: { number: 42 } };

    await http()
      .post(path.replace(/[^/]+$/, 'wrong-token'))
      .set('x-github-event', 'issues')
      .send(closed)
      .expect(404);
    expect(
      (
        await http()
          .post(path)
          .set('x-github-event', 'issues')
          .send({ action: 'labeled', issue: { number: 42 } })
          .expect(200)
      ).body,
    ).toEqual({ applied: false, reason: 'ignored' });
    // NEW → FIXED isn't an allowed move.
    expect(
      (await http().post(path).set('x-github-event', 'issues').send(closed).expect(200)).body
        .applied,
    ).toBe(false);

    await prisma.bug.update({ where: { id: bug.id }, data: { status: 'IN_PROGRESS' } });
    const pending = () =>
      prisma.integrationTask.count({
        where: { integrationId: ghId, kind: 'push_bug', status: 'PENDING' },
      });
    const before = await pending();
    expect(
      (await http().post(path).set('x-github-event', 'issues').send(closed).expect(200)).body,
    ).toEqual({ applied: true, status: 'FIXED' });
    expect((await prisma.bug.findUniqueOrThrow({ where: { id: bug.id } })).status).toBe('FIXED');
    expect(await pending()).toBe(before);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: bug.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit.metadata).toMatchObject({ source: 'github' });

    const links = (
      await qa
        .agent('get', `/v1/projects/${pid}/external-links?entityType=bug&entityId=${bug.id}`)
        .expect(200)
    ).body;
    expect(links[0]).toMatchObject({ externalKey: '#42', integration: { kind: 'GITHUB' } });
  });

  it('rotating the inbound URL stops the old one working', async () => {
    const fresh = (
      await owner.agent('post', `/v1/projects/${pid}/integrations/${ghId}/inbound-url`).expect(201)
    ).body.inboundUrl;
    expect(fresh).not.toBe(inboundUrl);
    await http()
      .post(new URL(inboundUrl).pathname)
      .set('x-github-event', 'issues')
      .send({})
      .expect(404);
    await http().post(new URL(fresh).pathname).set('x-github-event', 'issues').send({}).expect(200);
  });

  it('chat integrations send a test message', async () => {
    const slack = (
      await owner
        .agent('post', `/v1/projects/${pid}/integrations`)
        .send({
          kind: 'SLACK',
          name: '#qa',
          webhookUrl: `${base}/slack/T000/B000/xyz`,
          events: ['bug.created'],
        })
        .expect(201)
    ).body;
    expect(slack.inboundUrl).toBeNull();
    expect(
      (await owner.agent('post', `/v1/projects/${pid}/integrations/${slack.id}/test`).expect(200))
        .body.ok,
    ).toBe(true);
    expect(hits.at(-1)!.url).toBe('/slack/T000/B000/xyz');
    expect(
      JSON.stringify(
        (await owner.agent('get', `/v1/projects/${pid}/integrations`).expect(200)).body,
      ),
    ).not.toContain('/slack/T000');

    // New bugs queue a notification for Slack and an issue for GitHub.
    const bug = (
      await qa.agent('post', `/v1/projects/${pid}/bugs`).send({ title: 'Another' }).expect(201)
    ).body;
    const tasks = await prisma.integrationTask.findMany({
      where: { integration: { projectId: pid }, payload: { path: ['bugId'], equals: bug.id } },
    });
    expect(tasks.map((t) => t.kind)).toEqual(['push_bug']);
    expect(
      await prisma.integrationTask.count({ where: { integrationId: slack.id, kind: 'notify' } }),
    ).toBe(1);
  });
});
