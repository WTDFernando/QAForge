import { decryptJson, getPrisma, signWebhook } from '@qaforge/db';
import { assertAllowedUrl, createDispatcher } from '@qaforge/runner';
import { WEBHOOK_DISABLE_AFTER, WEBHOOK_RETRY_DELAYS_SEC } from '@qaforge/shared';
import { request } from 'undici';
import { logger } from '../logger';

const BATCH = 20;
const TIMEOUT_MS = 10_000;
/** A delivery left in SENDING this long (worker crashed) is picked up again. */
const STUCK_MS = 5 * 60_000;

export function webhooksAllowPrivate() {
  const v = process.env.WEBHOOKS_ALLOW_PRIVATE_NETWORKS;
  return v === undefined ? process.env.NODE_ENV !== 'production' : v === 'true';
}

/** Claim up to BATCH due deliveries. SKIP LOCKED lets several workers share the queue safely. */
async function claimDue(now: Date) {
  const db = getPrisma();
  await db.webhookDelivery.updateMany({
    where: { status: 'SENDING', nextAttemptAt: { lt: new Date(now.getTime() - STUCK_MS) } },
    data: { status: 'PENDING' },
  });
  return db.$queryRaw<{ id: string }[]>`
    UPDATE webhook_delivery SET status = 'SENDING', "nextAttemptAt" = ${now}
    WHERE id IN (
      SELECT id FROM webhook_delivery
      WHERE status = 'PENDING' AND "nextAttemptAt" <= ${now}
      ORDER BY "nextAttemptAt" LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id`;
}

/** Send one delivery and record the outcome (success, retry later, or give up). */
export async function deliverOne(id: string, now = new Date()) {
  const db = getPrisma();
  const d = await db.webhookDelivery.findUniqueOrThrow({
    where: { id },
    include: { endpoint: true },
  });
  const ep = d.endpoint;
  if (!ep.enabled && d.event !== 'ping') {
    await db.webhookDelivery.update({
      where: { id },
      data: { status: 'FAILED', error: 'The endpoint is turned off' },
    });
    return 'skipped';
  }
  const body = JSON.stringify(d.payload);
  const signature = signWebhook(
    decryptJson<string>(ep.secretEnc),
    body,
    Math.floor(now.getTime() / 1000),
  );
  const dispatcher = createDispatcher({
    allowPrivate: webhooksAllowPrivate(),
    timeoutMs: TIMEOUT_MS,
  });
  const started = Date.now();
  let status: number | null = null;
  let text = '';
  let error: string | null = null;
  try {
    // IP-literal URLs skip the DNS lookup the dispatcher guards, so check the URL itself too.
    assertAllowedUrl(new URL(ep.url), webhooksAllowPrivate());
    const res = await request(ep.url, {
      method: 'POST',
      dispatcher,
      headersTimeout: TIMEOUT_MS,
      bodyTimeout: TIMEOUT_MS,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'QAForge-Webhooks/1',
        'qaforge-event': d.event,
        'qaforge-delivery': d.eventId,
        'qaforge-signature': signature,
      },
      body,
    });
    status = res.statusCode;
    text = (await res.body.text()).slice(0, 2000);
  } catch (e) {
    error = (e as Error).message.slice(0, 1000);
  } finally {
    await dispatcher.close().catch(() => undefined);
  }
  const ok = status !== null && status >= 200 && status < 300;
  const attempts = d.attempts + 1;
  const retryIn = WEBHOOK_RETRY_DELAYS_SEC[attempts - 1];
  await db.$transaction(async (tx) => {
    await tx.webhookDelivery.update({
      where: { id },
      data: {
        attempts,
        responseStatus: status,
        responseBody: text || null,
        error: ok ? null : (error ?? `Endpoint answered ${status}`),
        durationMs: Date.now() - started,
        ...(ok
          ? { status: 'SUCCEEDED', deliveredAt: new Date() }
          : retryIn !== undefined
            ? { status: 'PENDING', nextAttemptAt: new Date(now.getTime() + retryIn * 1000) }
            : { status: 'FAILED' }),
      },
    });
    if (ok)
      await tx.webhookEndpoint.update({
        where: { id: ep.id },
        data: { failureCount: 0, lastSuccessAt: new Date() },
      });
    else {
      const e = await tx.webhookEndpoint.update({
        where: { id: ep.id },
        data: { failureCount: { increment: 1 }, lastFailureAt: new Date() },
      });
      if (e.enabled && e.failureCount >= WEBHOOK_DISABLE_AFTER) {
        await tx.webhookEndpoint.update({ where: { id: ep.id }, data: { enabled: false } });
        await tx.auditLog.create({
          data: {
            organizationId: ep.organizationId,
            projectId: ep.projectId,
            actorType: 'SYSTEM',
            entityType: 'webhook',
            entityId: ep.id,
            action: 'disable',
            metadata: { reason: `${WEBHOOK_DISABLE_AFTER} failed deliveries in a row` },
          },
        });
        logger.warn({ endpointId: ep.id }, 'webhook endpoint turned off after repeated failures');
      }
    }
  });
  return ok ? 'delivered' : retryIn !== undefined ? 'retry' : 'failed';
}

/** One sweep: claim due deliveries and send them in parallel. */
export async function deliverDue(now = new Date()) {
  const due = await claimDue(now);
  const results = await Promise.all(
    due.map((d) =>
      deliverOne(d.id, now).catch((err) => {
        logger.error({ err, deliveryId: d.id }, 'webhook delivery crashed');
        return 'error';
      }),
    ),
  );
  return { claimed: due.length, results };
}
