import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { WebhookEvent, WebhookPayload } from '@qaforge/shared';

type Db = PrismaClient | Prisma.TransactionClient;

export interface DomainEvent<T = unknown> {
  organizationId: string;
  projectId?: string | null;
  type: WebhookEvent;
  data: T;
}

/**
 * Record an event for every enabled webhook endpoint that wants it (transactional outbox):
 * call inside the same transaction as the change, so an event exists only if the change does.
 * The worker delivers PENDING rows. Returns the number of deliveries created.
 */
export async function emitEvent(
  db: Db,
  e: DomainEvent,
  only?: { endpointId: string },
  /** The integration a change came from, so it isn't sent back there (sync loops). */
  opts: { skipIntegrationId?: string } = {},
) {
  const endpoints = await db.webhookEndpoint.findMany({
    where: {
      organizationId: e.organizationId,
      ...(only ? { id: only.endpointId } : { enabled: true }),
      OR: [{ projectId: null }, ...(e.projectId ? [{ projectId: e.projectId }] : [])],
      ...(only ? {} : { events: { hasSome: [e.type, '*'] } }),
    },
    select: { id: true },
  });
  if (!only) await queueIntegrationTasks(db, e, opts.skipIntegrationId);
  if (!endpoints.length) return 0;
  const [org, project] = await Promise.all([
    db.organization.findUniqueOrThrow({
      where: { id: e.organizationId },
      select: { id: true, slug: true },
    }),
    e.projectId
      ? db.project.findUnique({
          where: { id: e.projectId },
          select: { id: true, key: true, name: true },
        })
      : null,
  ]);
  const eventId = randomUUID();
  const payload: WebhookPayload = {
    id: eventId,
    type: e.type,
    createdAt: new Date().toISOString(),
    organization: org,
    project: project ?? null,
    data: e.data,
  };
  await db.webhookDelivery.createMany({
    data: endpoints.map((ep) => ({
      endpointId: ep.id,
      eventId,
      event: e.type,
      payload: payload as unknown as Prisma.InputJsonValue,
    })),
  });
  return endpoints.length;
}

const BUG_SYNC_EVENTS = new Set(['bug.created', 'bug.status_changed']);

/** Chat channels subscribed to this event, and trackers that sync bugs, get a task each. */
async function queueIntegrationTasks(db: Db, e: DomainEvent, skipId?: string) {
  if (!e.projectId || e.type === 'ping') return;
  const integrations = await db.integration.findMany({
    where: { projectId: e.projectId, enabled: true, ...(skipId ? { id: { not: skipId } } : {}) },
    select: { id: true, kind: true, config: true },
  });
  const tasks: { integrationId: string; kind: string; payload: Prisma.InputJsonValue }[] = [];
  for (const i of integrations) {
    const config = (i.config ?? {}) as { events?: string[]; syncBugs?: boolean };
    if ((i.kind === 'SLACK' || i.kind === 'TEAMS') && config.events?.includes(e.type))
      tasks.push({ integrationId: i.id, kind: 'notify', payload: { type: e.type, data: e.data } as Prisma.InputJsonValue });
    if ((i.kind === 'JIRA' || i.kind === 'GITHUB' || i.kind === 'GITLAB') && config.syncBugs && BUG_SYNC_EVENTS.has(e.type)) {
      const bugId = (e.data as { id?: string }).id;
      if (bugId) tasks.push({ integrationId: i.id, kind: 'push_bug', payload: { bugId, event: e.type } });
    }
  }
  if (tasks.length) await db.integrationTask.createMany({ data: tasks });
}

/**
 * Signature header value: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`.
 * Receivers recompute it with the endpoint secret and reject old timestamps (replay).
 */
export function signWebhook(
  secret: string,
  body: string,
  timestamp = Math.floor(Date.now() / 1000),
) {
  const v1 = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

export function generateWebhookSecret() {
  return `whsec_${randomBytes(24).toString('base64url')}`;
}

/** Personal API token: shown once, stored as a SHA-256 hash. */
export function generateApiToken() {
  const token = `qaf_pat_${randomBytes(30).toString('base64url')}`;
  return {
    token,
    prefix: token.slice(0, 12),
    hash: createHash('sha256').update(token).digest('hex'),
  };
}
