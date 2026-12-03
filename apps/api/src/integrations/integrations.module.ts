import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { ZodValidationPipe } from 'nestjs-zod';
import { z } from 'zod';
import {
  formatRef,
  importRequirementsSchema,
  INTEGRATION_SECRET_FIELDS,
  integrationSchema,
  type BugStatus,
  type IntegrationInput,
} from '@qaforge/shared';
import { decryptJson, emitEvent, encryptJson, Prisma } from '@qaforge/db';
import {
  integrationsAllowPrivate,
  mapStatus,
  parseInbound,
  sendChat,
  trackerClient,
} from '@qaforge/integrations';
import { AuditService } from '../audit/audit.service';
import { projectTransitions } from '../customization/customization.module';
import { Public, RequirePermission } from '../auth/decorators';
import { Ctx } from '../common/project-ctx.decorator';
import type { ProjectCtx } from '../common/project-scope';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.module';

const pipe = (s: z.ZodType) => new ZodValidationPipe(s);
const schemaBody = (s: z.ZodType) =>
  ApiBody({ schema: z.toJSONSchema(s, { unrepresentable: 'any' }) as object });
const json = (v: unknown) => v as Prisma.InputJsonValue;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const TRACKERS = new Set(['JIRA', 'GITHUB', 'GITLAB']);

/** Split an integration's input into stored settings and encrypted secrets. */
function split(input: IntegrationInput) {
  const config: Record<string, unknown> = { ...input };
  const secrets: Record<string, string> = {};
  for (const f of INTEGRATION_SECRET_FIELDS)
    if (f in config) {
      secrets[f] = String(config[f]);
      delete config[f];
    }
  delete config.name;
  delete config.kind;
  return { config, secrets };
}

/** Update body: like create, but secrets may be left empty to keep the stored ones. */
const updateIntegrationSchema = z.object({
  input: z.unknown(),
  enabled: z.boolean().optional(),
});

@Injectable()
export class IntegrationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async getOrThrow(projectId: string, id: string) {
    const i = await this.prisma.client.integration.findFirst({ where: { id, projectId } });
    if (!i) throw new NotFoundException('Integration not found');
    return i;
  }

  /** Full input (config + decrypted secrets), for clients and tests of the connection. */
  private full(i: { kind: string; name: string; config: unknown; secretsEnc: string }) {
    return {
      kind: i.kind,
      name: i.name,
      ...(i.config as object),
      ...decryptJson<Record<string, string>>(i.secretsEnc),
    } as IntegrationInput;
  }

  inboundUrl(id: string, token: string) {
    const base = (env().PUBLIC_APP_URL ?? env().API_URL).replace(/\/+$/, '');
    return `${base}/v1/hooks/integrations/${id}/${token}`;
  }

  async list(projectId: string) {
    const rows = await this.prisma.client.integration.findMany({
      where: { projectId },
      orderBy: { createdAt: 'asc' },
      include: { _count: { select: { links: true } } },
    });
    return rows.map(({ secretsEnc: _s, inboundHash, ...r }) => ({
      ...r,
      hasInbound: !!inboundHash,
    }));
  }

  async create(ctx: ProjectCtx, input: IntegrationInput) {
    const { config, secrets } = split(input);
    const token = TRACKERS.has(input.kind) ? randomBytes(24).toString('base64url') : null;
    const row = await this.prisma.client.$transaction(async (tx) => {
      const i = await tx.integration.create({
        data: {
          projectId: ctx.projectId,
          kind: input.kind,
          name: input.name,
          config: json(config),
          secretsEnc: encryptJson(secrets),
          inboundHash: token ? hash(token) : null,
          createdById: ctx.actor.id,
        },
      });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'integration',
        entityId: i.id,
        action: 'create',
        after: { kind: i.kind, name: i.name, config },
      });
      return i;
    });
    const { secretsEnc: _s, inboundHash: _h, ...rest } = row;
    // The inbound URL carries its own secret, so it is shown once (like a token).
    return { ...rest, inboundUrl: token ? this.inboundUrl(row.id, token) : null };
  }

  async update(ctx: ProjectCtx, id: string, body: { input?: unknown; enabled?: boolean }) {
    const before = await this.getOrThrow(ctx.projectId, id);
    const data: Prisma.IntegrationUpdateInput = {};
    if (body.input !== undefined) {
      const current = this.full(before);
      const raw = { ...(body.input as object), kind: before.kind } as Record<string, unknown>;
      // Empty secret fields mean "keep the stored value".
      for (const f of INTEGRATION_SECRET_FIELDS)
        if (f in current && (raw[f] === undefined || raw[f] === ''))
          raw[f] = (current as Record<string, unknown>)[f];
      const parsed = integrationSchema.safeParse(raw);
      if (!parsed.success)
        throw new BadRequestException(parsed.error.issues.map((i) => i.message).join('; '));
      const { config, secrets } = split(parsed.data);
      Object.assign(data, {
        name: parsed.data.name,
        config: json(config),
        secretsEnc: encryptJson(secrets),
      });
    }
    if (body.enabled !== undefined) data.enabled = body.enabled;
    return this.prisma.client.$transaction(async (tx) => {
      const i = await tx.integration.update({ where: { id }, data });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'integration',
        entityId: id,
        action: 'update',
        before: { name: before.name, enabled: before.enabled, config: before.config },
        after: { name: i.name, enabled: i.enabled, config: i.config },
      });
      const { secretsEnc: _s, inboundHash: _h, ...rest } = i;
      return rest;
    });
  }

  async rotateInbound(ctx: ProjectCtx, id: string) {
    const i = await this.getOrThrow(ctx.projectId, id);
    if (!TRACKERS.has(i.kind))
      throw new BadRequestException('Only issue trackers send updates back');
    const token = randomBytes(24).toString('base64url');
    await this.prisma.client.$transaction(async (tx) => {
      await tx.integration.update({ where: { id }, data: { inboundHash: hash(token) } });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'integration',
        entityId: id,
        action: 'rotate_inbound',
      });
    });
    return { inboundUrl: this.inboundUrl(id, token) };
  }

  async remove(ctx: ProjectCtx, id: string) {
    const i = await this.getOrThrow(ctx.projectId, id);
    await this.prisma.client.$transaction(async (tx) => {
      await tx.integration.delete({ where: { id } });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'integration',
        entityId: id,
        action: 'delete',
        before: { kind: i.kind, name: i.name },
      });
    });
  }

  /** Check the connection now (or send a test message to a chat channel). */
  async test(ctx: ProjectCtx, id: string) {
    const i = await this.getOrThrow(ctx.projectId, id);
    const c = this.full(i);
    const http = { allowPrivate: integrationsAllowPrivate() };
    try {
      let detail: string;
      if (c.kind === 'SLACK' || c.kind === 'TEAMS') {
        await sendChat(
          c.kind,
          c.webhookUrl,
          {
            title: 'QAForge is connected',
            text: `Messages for ${i.name} will appear here.`,
            facts: [],
            url: null,
            tone: 'good',
          },
          http,
        );
        detail = 'Test message sent';
      } else detail = await trackerClient(c, http).test();
      await this.prisma.client.integration.update({ where: { id }, data: { lastError: null } });
      return { ok: true, detail };
    } catch (e) {
      const message = (e as Error).message;
      await this.prisma.client.integration.update({ where: { id }, data: { lastError: message } });
      return { ok: false, detail: message };
    }
  }

  async startImport(ctx: ProjectCtx, id: string, query?: string) {
    const i = await this.getOrThrow(ctx.projectId, id);
    if (!TRACKERS.has(i.kind))
      throw new BadRequestException('Only issue trackers can import requirements');
    const task = await this.prisma.client.$transaction(async (tx) => {
      const t = await tx.integrationTask.create({
        data: {
          integrationId: id,
          kind: 'import',
          payload: json({ query: query ?? null, requestedById: ctx.actor.id }),
        },
      });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'integration',
        entityId: id,
        action: 'import',
        metadata: { query: query ?? null },
      });
      return t;
    });
    return { taskId: task.id };
  }

  tasks(projectId: string, id: string) {
    return this.prisma.client.integrationTask.findMany({
      where: { integrationId: id, integration: { projectId } },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        kind: true,
        status: true,
        attempts: true,
        error: true,
        result: true,
        createdAt: true,
        finishedAt: true,
      },
    });
  }

  /** External issues linked to a bug or requirement (shown on its page). */
  links(projectId: string, entityType: string, entityId: string) {
    return this.prisma.client.externalLink.findMany({
      where: { entityType, entityId, integration: { projectId } },
      select: {
        id: true,
        externalKey: true,
        url: true,
        lastSyncedAt: true,
        integration: { select: { kind: true, name: true } },
      },
    });
  }

  /**
   * Inbound webhook from Jira/GitHub/GitLab. The token in the URL is the grant. A status change
   * on a linked issue moves the QAForge bug (if the workflow allows that move) and is not sent back.
   */
  async inbound(
    id: string,
    token: string,
    body: unknown,
    headers: Record<string, string | string[] | undefined>,
  ) {
    const i = await this.prisma.client.integration.findFirst({
      where: { id, inboundHash: hash(token), enabled: true },
      include: { project: { select: { organizationId: true } } },
    });
    if (!i || !TRACKERS.has(i.kind)) throw new NotFoundException('Unknown integration');
    const change = parseInbound(i.kind as 'JIRA', body, headers);
    if (!change) return { applied: false, reason: 'ignored' };
    const link = await this.prisma.client.externalLink.findUnique({
      where: { integrationId_externalId: { integrationId: id, externalId: change.externalId } },
    });
    if (!link || link.entityType !== 'bug') return { applied: false, reason: 'not linked' };
    const config = i.config as { statusMap?: Record<string, string> };
    const target = mapStatus(
      i.kind as 'JIRA',
      change.remoteStatus,
      config.statusMap,
    ) as BugStatus | null;
    if (!target) return { applied: false, reason: `no mapping for "${change.remoteStatus}"` };
    return this.prisma.client.$transaction(async (tx) => {
      const bug = await tx.bug.findUnique({ where: { id: link.entityId } });
      if (!bug || bug.deletedAt) return { applied: false, reason: 'bug deleted' };
      if (bug.status === target) return { applied: false, reason: 'already in that status' };
      const transitions = await projectTransitions(tx, i.projectId);
      if (!transitions[bug.status as BugStatus].includes(target)) {
        await tx.integration.update({
          where: { id },
          data: {
            lastError: `${link.externalKey} → ${target}: not allowed from ${bug.status} in QAForge`,
          },
        });
        return { applied: false, reason: `QAForge doesn't allow ${bug.status} → ${target}` };
      }
      const updated = await tx.bug.update({
        where: { id: bug.id },
        data: {
          status: target,
          ...(target === 'CLOSED'
            ? { closedAt: new Date(), resolution: bug.resolution ?? 'FIXED' }
            : {}),
          ...(target === 'FIXED' ? { resolution: 'FIXED' } : {}),
          ...(target === 'REOPENED' ? { closedAt: null } : {}),
        },
      });
      await tx.externalLink.update({ where: { id: link.id }, data: { lastSyncedAt: new Date() } });
      await tx.auditLog.create({
        data: {
          organizationId: i.project.organizationId,
          projectId: i.projectId,
          actorType: 'SYSTEM',
          entityType: 'bug',
          entityId: bug.id,
          action: 'update',
          changes: { status: { from: bug.status, to: target } },
          metadata: {
            source: i.kind.toLowerCase(),
            externalKey: link.externalKey,
            remoteStatus: change.remoteStatus,
          },
        },
      });
      await emitEvent(
        tx,
        {
          organizationId: i.project.organizationId,
          projectId: i.projectId,
          type: 'bug.status_changed',
          data: {
            id: updated.id,
            ref: formatRef('bug', updated.seq),
            title: updated.title,
            status: updated.status,
            previousStatus: bug.status,
            severity: updated.severity,
            priority: updated.priority,
            source: `${i.kind.toLowerCase()} ${link.externalKey}`,
          },
        },
        undefined,
        { skipIntegrationId: id },
      );
      return { applied: true, status: target };
    });
  }
}

@ApiTags('integrations')
@Controller('v1/projects/:projectId')
export class IntegrationsController {
  constructor(private readonly svc: IntegrationsService) {}

  @Get('integrations')
  @RequirePermission('project:read')
  list(@Ctx() ctx: ProjectCtx) {
    return this.svc.list(ctx.projectId);
  }

  /** Issue trackers return an inbound webhook URL once; add it in the tracker's webhook settings. */
  @Post('integrations')
  @RequirePermission('project:update')
  @schemaBody(integrationSchema)
  create(@Ctx() ctx: ProjectCtx, @Body(pipe(integrationSchema)) body: IntegrationInput) {
    return this.svc.create(ctx, body);
  }

  @Patch('integrations/:id')
  @RequirePermission('project:update')
  update(
    @Ctx() ctx: ProjectCtx,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(pipe(updateIntegrationSchema)) body: { input?: unknown; enabled?: boolean },
  ) {
    return this.svc.update(ctx, id, body);
  }

  @Delete('integrations/:id')
  @HttpCode(204)
  @RequirePermission('project:update')
  async remove(@Ctx() ctx: ProjectCtx, @Param('id', ParseUUIDPipe) id: string) {
    await this.svc.remove(ctx, id);
  }

  @Post('integrations/:id/test')
  @HttpCode(200)
  @RequirePermission('project:update')
  test(@Ctx() ctx: ProjectCtx, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.test(ctx, id);
  }

  @Post('integrations/:id/inbound-url')
  @RequirePermission('project:update')
  rotate(@Ctx() ctx: ProjectCtx, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.rotateInbound(ctx, id);
  }

  @Post('integrations/:id/import')
  @HttpCode(202)
  @RequirePermission('requirement:write')
  @schemaBody(importRequirementsSchema)
  import(
    @Ctx() ctx: ProjectCtx,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(pipe(importRequirementsSchema)) body: { query?: string },
  ) {
    return this.svc.startImport(ctx, id, body.query);
  }

  @Get('integrations/:id/tasks')
  @RequirePermission('project:read')
  tasks(@Ctx() ctx: ProjectCtx, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.tasks(ctx.projectId, id);
  }

  @Get('external-links')
  @RequirePermission('project:read')
  links(
    @Ctx() ctx: ProjectCtx,
    @Query('entityType') entityType: string,
    @Query('entityId', ParseUUIDPipe) entityId: string,
  ) {
    if (entityType !== 'bug' && entityType !== 'requirement')
      throw new BadRequestException('entityType must be bug or requirement');
    return this.svc.links(ctx.projectId, entityType, entityId);
  }
}

@ApiTags('integrations')
@Controller('v1/hooks/integrations')
export class IntegrationHooksController {
  constructor(private readonly svc: IntegrationsService) {}

  @Post(':id/:token')
  @Public()
  @HttpCode(200)
  inbound(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('token') token: string,
    @Body() body: unknown,
    @Headers() headers: Record<string, string | string[] | undefined>,
  ) {
    return this.svc.inbound(id, token, body, headers);
  }
}

@Module({
  controllers: [IntegrationsController, IntegrationHooksController],
  providers: [IntegrationsService],
  exports: [IntegrationsService],
})
export class IntegrationsModule {}
