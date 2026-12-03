import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emitEvent, encryptJson, getPrisma } from '@qaforge/db';
import { runDueIntegrationTasks } from './tasks';

const prisma = getPrisma();
let server: Server;
let base = '';
const calls: { method: string; url: string; auth?: string; body: any }[] = [];
let fail = false;
let userId: string;
let orgId: string;
let projectId: string;
let github: string;

const ISSUES = [
  {
    number: 7,
    html_url: 'https://gh/acme/shop/issues/7',
    title: 'Checkout supports gift cards',
    body: 'As a buyer…',
    labels: [{ name: 'requirement' }, { name: 'priority: high' }],
  },
  {
    number: 8,
    html_url: 'https://gh/acme/shop/pull/8',
    title: 'A pull request',
    body: '',
    labels: [],
    pull_request: {},
  },
  {
    number: 9,
    html_url: 'https://gh/acme/shop/issues/9',
    title: 'Payments epic',
    body: null,
    labels: [{ name: 'epic' }],
  },
];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      calls.push({
        method: req.method!,
        url: req.url!,
        auth: req.headers.authorization,
        body: raw ? JSON.parse(raw) : null,
      });
      if (fail) return res.writeHead(500).end('{"message":"down"}');
      res.setHeader('content-type', 'application/json');
      if (req.url!.startsWith('/slack')) return res.end('ok');
      if (req.method === 'POST' && req.url!.endsWith('/issues'))
        return res.end(JSON.stringify({ number: 42, html_url: 'https://gh/acme/shop/issues/42' }));
      if (req.method === 'GET' && req.url!.includes('/issues?'))
        return res.end(JSON.stringify(ISSUES));
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const stamp = Date.now();
  userId = (await prisma.user.create({ data: { name: 'Sync', email: `sync${stamp}@test.dev` } }))
    .id;
  orgId = (await prisma.organization.create({ data: { name: 'S', slug: `s-${stamp}` } })).id;
  projectId = (
    await prisma.project.create({
      data: { organizationId: orgId, name: 'Shop', key: 'SHP', createdById: userId },
    })
  ).id;
  github = (
    await prisma.integration.create({
      data: {
        projectId,
        kind: 'GITHUB',
        name: 'Shop repo',
        config: {
          apiUrl: base,
          owner: 'acme',
          repo: 'shop',
          importLabel: 'requirement',
          bugLabels: ['bug'],
          syncBugs: true,
        },
        secretsEnc: encryptJson({ token: 'ghp_test' }),
        createdById: userId,
      },
    })
  ).id;
  await prisma.integration.create({
    data: {
      projectId,
      kind: 'SLACK',
      name: '#qa',
      config: { events: ['bug.created'] },
      secretsEnc: encryptJson({ webhookUrl: `${base}/slack/hook` }),
      createdById: userId,
    },
  });
});
afterAll(() => {
  server.close();
});

async function newBug(seq: number) {
  return prisma.bug.create({
    data: {
      projectId,
      seq,
      title: 'Total is wrong',
      severity: 'CRITICAL',
      stepsToReproduce: ['Add item', 'Open cart'],
      createdById: userId,
      updatedById: userId,
    },
  });
}

describe('integration tasks', () => {
  it('posts new bugs to Slack and opens a GitHub issue, then syncs status', async () => {
    const bug = await newBug(1);
    await emitEvent(prisma, {
      organizationId: orgId,
      projectId,
      type: 'bug.created',
      data: {
        id: bug.id,
        ref: 'BUG-0001',
        title: bug.title,
        severity: 'CRITICAL',
        priority: 'MEDIUM',
      },
    });
    const r = await runDueIntegrationTasks(new Date(Date.now() + 1000));
    expect(r.results).toEqual(['done', 'done']);

    const slack = calls.find((c) => c.url === '/slack/hook')!;
    expect(slack.body.text).toContain('BUG-0001 Total is wrong');
    const created = calls.find((c) => c.method === 'POST' && c.url === '/repos/acme/shop/issues')!;
    expect(created.auth).toBe('Bearer ghp_test');
    expect(created.body).toMatchObject({ title: '[BUG-0001] Total is wrong', labels: ['bug'] });
    expect(created.body.body).toContain('Add item');
    const link = await prisma.externalLink.findFirstOrThrow({ where: { entityId: bug.id } });
    expect(link).toMatchObject({ externalId: '42', externalKey: '#42', entityType: 'bug' });

    await prisma.bug.update({ where: { id: bug.id }, data: { status: 'CLOSED' } });
    calls.length = 0;
    await emitEvent(prisma, {
      organizationId: orgId,
      projectId,
      type: 'bug.status_changed',
      data: { id: bug.id, status: 'CLOSED' },
    });
    expect((await runDueIntegrationTasks(new Date(Date.now() + 1000))).results).toEqual(['done']);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'PATCH /repos/acme/shop/issues/42',
      'POST /repos/acme/shop/issues/42/comments',
    ]);
    expect(calls[0]!.body).toEqual({ state: 'closed' });
  });

  it('does not echo a change back to the tracker it came from', async () => {
    const bug = await newBug(2);
    const n = await emitEvent(
      prisma,
      { organizationId: orgId, projectId, type: 'bug.status_changed', data: { id: bug.id } },
      undefined,
      { skipIntegrationId: github },
    );
    expect(n).toBe(0);
    expect(
      await prisma.integrationTask.count({ where: { integrationId: github, status: 'PENDING' } }),
    ).toBe(0);
  });

  it('imports issues as requirements once, skipping pull requests', async () => {
    const t = await prisma.integrationTask.create({
      data: {
        integrationId: github,
        kind: 'import',
        payload: { query: null, requestedById: userId },
      },
    });
    await runDueIntegrationTasks(new Date(Date.now() + 1000));
    expect(
      (await prisma.integrationTask.findUniqueOrThrow({ where: { id: t.id } })).result,
    ).toEqual({ found: 2, created: 2, updated: 0 });
    expect(calls.at(-1)!.url).toContain('labels=requirement');
    const reqs = await prisma.requirement.findMany({
      where: { projectId },
      orderBy: { seq: 'asc' },
    });
    expect(reqs.map((r) => [r.seq, r.title, r.type, r.priority])).toEqual([
      [1, 'Checkout supports gift cards', 'STORY', 'HIGH'],
      [2, 'Payments epic', 'EPIC', 'MEDIUM'],
    ]);
    expect(await prisma.requirementVersion.count({ where: { requirementId: reqs[0]!.id } })).toBe(
      1,
    );

    // Second import: one title changed upstream → updated with a new version, nothing duplicated.
    ISSUES[0]!.title = 'Checkout supports gift cards and vouchers';
    await prisma.integrationTask.create({
      data: { integrationId: github, kind: 'import', payload: { query: null } },
    });
    await runDueIntegrationTasks(new Date(Date.now() + 1000));
    expect(await prisma.requirement.count({ where: { projectId } })).toBe(2);
    const r1 = await prisma.requirement.findUniqueOrThrow({ where: { id: reqs[0]!.id } });
    expect([r1.title, r1.version]).toEqual(['Checkout supports gift cards and vouchers', 2]);
    expect(
      (await prisma.integration.findUniqueOrThrow({ where: { id: github } })).lastSyncAt,
    ).not.toBeNull();
  });

  it('retries sync tasks with backoff and records the error', async () => {
    fail = true;
    const bug = await newBug(3);
    await emitEvent(prisma, {
      organizationId: orgId,
      projectId,
      type: 'bug.status_changed',
      data: { id: bug.id },
    });
    const now = new Date(Date.now() + 1000);
    expect((await runDueIntegrationTasks(now)).results).toEqual(['retry']);
    const task = await prisma.integrationTask.findFirstOrThrow({
      where: { integrationId: github, payload: { path: ['bugId'], equals: bug.id } },
    });
    expect(task).toMatchObject({ status: 'PENDING', attempts: 1 });
    expect(task.nextAttemptAt.getTime() - now.getTime()).toBe(60_000);
    expect(
      (await prisma.integration.findUniqueOrThrow({ where: { id: github } })).lastError,
    ).toMatch(/push_bug/);
    fail = false;
  });
});
