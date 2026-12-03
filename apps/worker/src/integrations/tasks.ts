import { decryptJson, getPrisma, nextSeq, type Prisma } from '@qaforge/db';
import {
  chatMessage,
  integrationsAllowPrivate,
  sendChat,
  trackerClient,
  type BugForSync,
  type RemoteIssue,
} from '@qaforge/integrations';
import {
  formatRef,
  plainToRichText,
  richTextToPlain,
  WEBHOOK_RETRY_DELAYS_SEC,
  type IntegrationInput,
  type RichTextNode,
  type WebhookPayload,
} from '@qaforge/shared';
import { logger } from '../logger';

const BATCH = 10;
const STUCK_MS = 10 * 60_000;
const json = (v: unknown) => v as Prisma.InputJsonValue;

type IntegrationRow = Prisma.IntegrationGetPayload<{
  include: {
    project: {
      select: {
        id: true;
        key: true;
        name: true;
        organizationId: true;
        organization: { select: { slug: true } };
      };
    };
  };
}>;

function fullConfig(i: IntegrationRow): IntegrationInput {
  return {
    kind: i.kind,
    name: i.name,
    ...(i.config as object),
    ...decryptJson<Record<string, string>>(i.secretsEnc),
  } as IntegrationInput;
}

const appUrl = () => process.env.PUBLIC_APP_URL ?? process.env.WEB_URL ?? null;

async function claimDue(now: Date) {
  const db = getPrisma();
  await db.integrationTask.updateMany({
    where: { status: 'SENDING', nextAttemptAt: { lt: new Date(now.getTime() - STUCK_MS) } },
    data: { status: 'PENDING' },
  });
  return db.$queryRaw<{ id: string }[]>`
    UPDATE integration_task SET status = 'SENDING', "nextAttemptAt" = ${now}
    WHERE id IN (
      SELECT id FROM integration_task
      WHERE status = 'PENDING' AND "nextAttemptAt" <= ${now}
      ORDER BY "nextAttemptAt" LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id`;
}

// ---- task kinds ------------------------------------------------------------------------------

async function notify(i: IntegrationRow, payload: { type: string; data: unknown }) {
  const c = fullConfig(i);
  if (c.kind !== 'SLACK' && c.kind !== 'TEAMS') throw new Error('Not a chat integration');
  const event = {
    id: '',
    type: payload.type,
    createdAt: new Date().toISOString(),
    organization: { id: i.project.organizationId, slug: i.project.organization.slug },
    project: { id: i.project.id, key: i.project.key, name: i.project.name },
    data: payload.data,
  } as WebhookPayload;
  await sendChat(c.kind, c.webhookUrl, chatMessage(event, appUrl()), {
    allowPrivate: integrationsAllowPrivate(),
  });
  return { sent: payload.type };
}

async function pushBug(i: IntegrationRow, payload: { bugId: string; event: string }) {
  const db = getPrisma();
  const bug = await db.bug.findUnique({ where: { id: payload.bugId } });
  if (!bug || bug.deletedAt) return { skipped: 'bug deleted' };
  const ref = formatRef('bug', bug.seq);
  const base = appUrl();
  const sync: BugForSync = {
    ref,
    title: bug.title,
    description: bug.descriptionText || richTextToPlain(bug.description as RichTextNode | null),
    stepsToReproduce: bug.stepsToReproduce,
    expectedResult: bug.expectedResult,
    actualResult: bug.actualResult,
    severity: bug.severity,
    priority: bug.priority,
    status: bug.status,
    url: base
      ? `${base.replace(/\/+$/, '')}/${i.project.organization.slug}/p/${i.project.key}/bugs/${ref}`
      : null,
  };
  const client = trackerClient(fullConfig(i), { allowPrivate: integrationsAllowPrivate() });
  const link = await db.externalLink.findUnique({
    where: {
      integrationId_entityType_entityId: {
        integrationId: i.id,
        entityType: 'bug',
        entityId: bug.id,
      },
    },
  });
  if (!link) {
    const created = await client.createIssue(sync);
    await db.externalLink.create({
      data: { integrationId: i.id, entityType: 'bug', entityId: bug.id, ...created },
    });
    return { created: created.externalKey };
  }
  if (payload.event === 'bug.status_changed') {
    await client.updateStatus(link.externalId, sync);
    await db.externalLink.update({ where: { id: link.id }, data: { lastSyncedAt: new Date() } });
    return { updated: link.externalKey, status: bug.status };
  }
  return { skipped: 'already linked' };
}

const TYPE: Record<string, 'EPIC' | 'FEATURE' | 'STORY'> = {
  epic: 'EPIC',
  feature: 'FEATURE',
  story: 'STORY',
};
function priorityOf(p: string | null): 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' {
  const v = (p ?? '').toLowerCase();
  if (/highest|critical|blocker|p0|urgent/.test(v)) return 'CRITICAL';
  if (/high|p1|major/.test(v)) return 'HIGH';
  if (/low|minor|trivial|p3|p4/.test(v)) return 'LOW';
  return 'MEDIUM';
}

/** Create or update requirements from tracker issues; existing links are updated, never duplicated. */
async function importRequirements(
  i: IntegrationRow,
  payload: { query: string | null; requestedById?: string },
) {
  const db = getPrisma();
  const c = fullConfig(i);
  const query =
    payload.query ?? (c.kind === 'JIRA' ? c.importJql : 'importLabel' in c ? c.importLabel : '');
  const issues: RemoteIssue[] = await trackerClient(c, {
    allowPrivate: integrationsAllowPrivate(),
  }).listIssues(query ?? '');
  const actor = payload.requestedById ?? i.createdById;
  let created = 0;
  let updated = 0;
  for (const issue of issues) {
    await db.$transaction(async (tx) => {
      const link = await tx.externalLink.findUnique({
        where: { integrationId_externalId: { integrationId: i.id, externalId: issue.externalId } },
      });
      const description = plainToRichText(issue.description);
      const descriptionText = issue.description.trim().slice(0, 100_000);
      if (link && link.entityType === 'requirement') {
        const r = await tx.requirement.findUnique({ where: { id: link.entityId } });
        if (
          r &&
          !r.deletedAt &&
          (r.title !== issue.title || r.descriptionText !== descriptionText)
        ) {
          const next = await tx.requirement.update({
            where: { id: r.id },
            data: {
              title: issue.title.slice(0, 500),
              description: json(description),
              descriptionText,
              version: { increment: 1 },
              updatedById: actor,
            },
          });
          await tx.requirementVersion.create({
            data: {
              requirementId: r.id,
              version: next.version,
              snapshot: json({
                title: next.title,
                type: next.type,
                description: next.description,
                acceptanceCriteria: next.acceptanceCriteria,
                priority: next.priority,
                status: next.status,
                parentId: next.parentId,
              }),
              createdById: actor,
            },
          });
          updated++;
        }
        await tx.externalLink.update({
          where: { id: link.id },
          data: { lastSyncedAt: new Date(), url: issue.url },
        });
        return;
      }
      const seq = await nextSeq(tx, i.projectId, 'requirement');
      const r = await tx.requirement.create({
        data: {
          projectId: i.projectId,
          seq,
          type: TYPE[(issue.type ?? '').toLowerCase()] ?? 'STORY',
          title: issue.title.slice(0, 500),
          description: json(description),
          descriptionText,
          priority: priorityOf(issue.priority),
          createdById: actor,
          updatedById: actor,
        },
      });
      await tx.requirementVersion.create({
        data: {
          requirementId: r.id,
          version: 1,
          snapshot: json({
            title: r.title,
            type: r.type,
            description: r.description,
            acceptanceCriteria: [],
            priority: r.priority,
            status: r.status,
            parentId: null,
          }),
          createdById: actor,
        },
      });
      await tx.externalLink.create({
        data: {
          integrationId: i.id,
          entityType: 'requirement',
          entityId: r.id,
          externalId: issue.externalId,
          externalKey: issue.externalKey,
          url: issue.url,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: i.project.organizationId,
          projectId: i.projectId,
          actorType: 'SYSTEM',
          actorId: null,
          entityType: 'requirement',
          entityId: r.id,
          action: 'import',
          metadata: {
            source: i.kind.toLowerCase(),
            externalKey: issue.externalKey,
            ref: formatRef('requirement', seq),
          },
        },
      });
      created++;
    });
  }
  await db.integration.update({
    where: { id: i.id },
    data: { lastSyncAt: new Date(), lastError: null },
  });
  return { found: issues.length, created, updated };
}

// ---- runner ----------------------------------------------------------------------------------------

export async function runIntegrationTask(id: string, now = new Date()) {
  const db = getPrisma();
  const t = await db.integrationTask.findUniqueOrThrow({
    where: { id },
    include: {
      integration: {
        include: {
          project: {
            select: {
              id: true,
              key: true,
              name: true,
              organizationId: true,
              organization: { select: { slug: true } },
            },
          },
        },
      },
    },
  });
  const i = t.integration;
  try {
    if (!i.enabled)
      throw Object.assign(new Error('The integration is turned off'), { final: true });
    const result =
      t.kind === 'notify'
        ? await notify(i, t.payload as { type: string; data: unknown })
        : t.kind === 'push_bug'
          ? await pushBug(i, t.payload as { bugId: string; event: string })
          : await importRequirements(i, t.payload as { query: string | null });
    await db.integrationTask.update({
      where: { id },
      data: {
        status: 'SUCCEEDED',
        attempts: t.attempts + 1,
        result: json(result),
        error: null,
        finishedAt: new Date(),
      },
    });
    return 'done';
  } catch (e) {
    const err = e as Error & { final?: boolean };
    const attempts = t.attempts + 1;
    // Imports are started by a person, who sees the error and retries; sync tasks retry on their own.
    const retryIn =
      err.final || t.kind === 'import' ? undefined : WEBHOOK_RETRY_DELAYS_SEC[attempts - 1];
    await db.integrationTask.update({
      where: { id },
      data: {
        attempts,
        error: err.message.slice(0, 1000),
        ...(retryIn !== undefined
          ? { status: 'PENDING', nextAttemptAt: new Date(now.getTime() + retryIn * 1000) }
          : { status: 'FAILED', finishedAt: new Date() }),
      },
    });
    await db.integration.update({
      where: { id: i.id },
      data: { lastError: `${t.kind}: ${err.message}`.slice(0, 1000) },
    });
    logger.warn({ taskId: id, kind: t.kind, err: err.message }, 'integration task failed');
    return retryIn !== undefined ? 'retry' : 'failed';
  }
}

export async function runDueIntegrationTasks(now = new Date()) {
  const due = await claimDue(now);
  const results: string[] = [];
  // In order, one at a time: imports and pushes call rate-limited APIs.
  for (const t of due) results.push(await runIntegrationTask(t.id, now).catch(() => 'error'));
  return { claimed: due.length, results };
}
