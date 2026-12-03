import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emitEvent, encryptJson, getPrisma } from '@qaforge/db';
import { deliverDue, deliverOne } from './deliver';

const prisma = getPrisma();
let server: Server;
let base = '';
const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
let answer = 200;
let orgId: string;
let projectId: string;
const SECRET = 'whsec_test_secret_123';

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.writeHead(answer).end(answer === 200 ? 'ok' : 'nope');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const stamp = Date.now();
  const user = await prisma.user.create({ data: { name: 'Hook', email: `hook${stamp}@test.dev` } });
  orgId = (await prisma.organization.create({ data: { name: 'H', slug: `h-${stamp}` } })).id;
  projectId = (
    await prisma.project.create({
      data: { organizationId: orgId, name: 'Hooks', key: 'HOK', createdById: user.id },
    })
  ).id;
  await prisma.webhookEndpoint.create({
    data: {
      organizationId: orgId,
      name: 'Receiver',
      url: `${base}/hook`,
      events: ['bug.created'],
      secretEnc: encryptJson(SECRET),
      createdById: user.id,
    },
  });
});
afterAll(() => {
  server.close();
});

describe('webhook delivery', () => {
  it('posts a signed payload that the receiver can verify', async () => {
    await emitEvent(prisma, {
      organizationId: orgId,
      projectId,
      type: 'bug.created',
      data: { ref: 'BUG-0001' },
    });
    const r = await deliverDue(new Date());
    expect(r.results).toEqual(['delivered']);
    const got = received.at(-1)!;
    expect(got.headers['qaforge-event']).toBe('bug.created');
    const [t, v1] = String(got.headers['qaforge-signature'])
      .split(',')
      .map((x) => x.split('=')[1]!);
    expect(createHmac('sha256', SECRET).update(`${t}.${got.body}`).digest('hex')).toBe(v1);
    const payload = JSON.parse(got.body);
    expect(payload).toMatchObject({
      type: 'bug.created',
      project: { key: 'HOK' },
      data: { ref: 'BUG-0001' },
    });
    expect(got.headers['qaforge-delivery']).toBe(payload.id);
    const d = await prisma.webhookDelivery.findFirstOrThrow({ where: { eventId: payload.id } });
    expect(d).toMatchObject({ status: 'SUCCEEDED', attempts: 1, responseStatus: 200 });
  });

  it('only sends events the endpoint subscribed to', async () => {
    expect(
      await emitEvent(prisma, { organizationId: orgId, projectId, type: 'report.ready', data: {} }),
    ).toBe(0);
  });

  it('retries with backoff, then gives up, and turns the endpoint off after many failures', async () => {
    answer = 500;
    await emitEvent(prisma, {
      organizationId: orgId,
      projectId,
      type: 'bug.created',
      data: { ref: 'BUG-0002' },
    });
    const now = new Date();
    expect((await deliverDue(now)).results).toEqual(['retry']);
    const d = await prisma.webhookDelivery.findFirstOrThrow({
      where: { status: 'PENDING', endpoint: { organizationId: orgId } },
    });
    expect(d.attempts).toBe(1);
    expect(d.error).toBe('Endpoint answered 500');
    expect(d.nextAttemptAt.getTime() - now.getTime()).toBe(60_000);
    // Not due yet: nothing is sent.
    expect((await deliverDue(new Date(now.getTime() + 30_000))).claimed).toBe(0);
    // Last attempt fails for good.
    await prisma.webhookDelivery.update({ where: { id: d.id }, data: { attempts: 5 } });
    expect(await deliverOne(d.id, new Date())).toBe('failed');
    expect((await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } })).status).toBe(
      'FAILED',
    );

    const ep = await prisma.webhookEndpoint.findFirstOrThrow({ where: { organizationId: orgId } });
    await prisma.webhookEndpoint.update({ where: { id: ep.id }, data: { failureCount: 49 } });
    await emitEvent(prisma, {
      organizationId: orgId,
      projectId,
      type: 'bug.created',
      data: { ref: 'BUG-0003' },
    });
    await deliverDue(new Date());
    const after = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ep.id } });
    expect(after.enabled).toBe(false);
    expect(await prisma.auditLog.count({ where: { entityId: ep.id, action: 'disable' } })).toBe(1);
  });

  it('refuses private addresses when they are not allowed', async () => {
    answer = 200;
    const ep = await prisma.webhookEndpoint.findFirstOrThrow({ where: { organizationId: orgId } });
    await prisma.webhookEndpoint.update({
      where: { id: ep.id },
      data: { enabled: true, failureCount: 0 },
    });
    process.env.WEBHOOKS_ALLOW_PRIVATE_NETWORKS = 'false';
    try {
      await emitEvent(prisma, {
        organizationId: orgId,
        projectId,
        type: 'bug.created',
        data: { ref: 'BUG-0004' },
      });
      expect((await deliverDue(new Date())).results).toEqual(['retry']);
      const d = await prisma.webhookDelivery.findFirstOrThrow({
        where: { payload: { path: ['data', 'ref'], equals: 'BUG-0004' } },
      });
      expect(d.error).toMatch(/Blocked request/);
    } finally {
      delete process.env.WEBHOOKS_ALLOW_PRIVATE_NETWORKS;
    }
  });
});
