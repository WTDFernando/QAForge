import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { ZodValidationPipe } from 'nestjs-zod';
import { z } from 'zod';
import {
  createApiTokenSchema,
  hasPermission,
  updateWebhookEndpointSchema,
  webhookEndpointSchema,
  type CreateApiTokenInput,
  type WebhookEndpointInput,
} from '@qaforge/shared';
import {
  decryptJson,
  emitEvent,
  encryptJson,
  generateApiToken,
  generateWebhookSecret,
} from '@qaforge/db';
import { assertAllowedUrl } from '@qaforge/runner';
import { actorOf, AuditService } from '../audit/audit.service';
import { RequirePermission } from '../auth/decorators';
import type { AuthedRequest } from '../auth/principal';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.module';

const schemaBody = (s: z.ZodType) =>
  ApiBody({ schema: z.toJSONSchema(s, { unrepresentable: 'any' }) as object });
const pipe = (s: z.ZodType) => new ZodValidationPipe(s);

/** Webhooks may reach private addresses only outside production, or when explicitly allowed. */
export function webhooksAllowPrivate() {
  const v = process.env.WEBHOOKS_ALLOW_PRIVATE_NETWORKS;
  return v === undefined ? env().NODE_ENV !== 'production' : v === 'true';
}

@Injectable()
export class DeveloperService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ---- API tokens --------------------------------------------------------------------------

  async tokens(orgId: string, req: AuthedRequest, all: boolean) {
    const canManage = !!req.membership && hasPermission(req.membership.role, 'apitoken:manage');
    const rows = await this.prisma.client.apiToken.findMany({
      where: {
        organizationId: orgId,
        ...(all && canManage ? {} : { userId: req.principal!.userId }),
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        prefix: true,
        scope: true,
        expiresAt: true,
        lastUsedAt: true,
        revokedAt: true,
        createdAt: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });
    return rows;
  }

  async createToken(orgId: string, req: AuthedRequest, input: CreateApiTokenInput) {
    if (req.principal!.type === 'API_TOKEN')
      throw new ForbiddenException('API tokens can’t create other tokens; use the web app');
    const { token, prefix, hash } = generateApiToken();
    const expiresAt = input.expiresInDays
      ? new Date(Date.now() + input.expiresInDays * 86_400_000)
      : null;
    const row = await this.prisma.client.$transaction(async (tx) => {
      const t = await tx.apiToken.create({
        data: {
          organizationId: orgId,
          userId: req.principal!.userId,
          name: input.name,
          prefix,
          tokenHash: hash,
          scope: input.scope,
          expiresAt,
        },
      });
      await this.audit.record(tx, actorOf(req.principal), {
        organizationId: orgId,
        entityType: 'api_token',
        entityId: t.id,
        action: 'create',
        after: { name: t.name, scope: t.scope, expiresAt },
      });
      return t;
    });
    return { id: row.id, name: row.name, prefix, scope: row.scope, expiresAt, token };
  }

  async revokeToken(orgId: string, req: AuthedRequest, id: string) {
    await this.prisma.client.$transaction(async (tx) => {
      const t = await tx.apiToken.findFirst({ where: { id, organizationId: orgId } });
      const canManage = !!req.membership && hasPermission(req.membership.role, 'apitoken:manage');
      if (!t || (t.userId !== req.principal!.userId && !canManage))
        throw new NotFoundException('Token not found');
      if (t.revokedAt) return;
      await tx.apiToken.update({ where: { id }, data: { revokedAt: new Date() } });
      await this.audit.record(tx, actorOf(req.principal), {
        organizationId: orgId,
        entityType: 'api_token',
        entityId: id,
        action: 'revoke',
        before: { name: t.name },
      });
    });
  }

  // ---- webhooks -------------------------------------------------------------------------------

  private checkUrl(url: string) {
    try {
      assertAllowedUrl(new URL(url), webhooksAllowPrivate());
    } catch (e) {
      throw new BadRequestException(
        (e as Error).message.replace('can be tested', 'can receive webhooks'),
      );
    }
    if (env().NODE_ENV === 'production' && !url.startsWith('https://'))
      throw new BadRequestException('Webhook URLs must use https');
  }

  private async checkProject(orgId: string, projectId?: string | null) {
    if (!projectId) return;
    const ok = await this.prisma.client.project.count({
      where: { id: projectId, organizationId: orgId },
    });
    if (!ok) throw new BadRequestException('Project not found in this organization');
  }

  async webhooks(orgId: string) {
    const rows = await this.prisma.client.webhookEndpoint.findMany({
      where: { organizationId: orgId },
      orderBy: { createdAt: 'asc' },
      include: { project: { select: { id: true, key: true, name: true } } },
    });
    return rows.map(({ secretEnc, ...r }) => ({
      ...r,
      secretHint: `whsec_…${decryptJson<string>(secretEnc).slice(-4)}`,
    }));
  }

  async createWebhook(orgId: string, req: AuthedRequest, input: WebhookEndpointInput) {
    this.checkUrl(input.url);
    await this.checkProject(orgId, input.projectId);
    const secret = generateWebhookSecret();
    const ep = await this.prisma.client.$transaction(async (tx) => {
      const e = await tx.webhookEndpoint.create({
        data: {
          organizationId: orgId,
          projectId: input.projectId ?? null,
          name: input.name,
          url: input.url,
          events: input.events,
          enabled: input.enabled,
          secretEnc: encryptJson(secret),
          createdById: req.principal!.userId,
        },
      });
      await this.audit.record(tx, actorOf(req.principal), {
        organizationId: orgId,
        projectId: input.projectId ?? undefined,
        entityType: 'webhook',
        entityId: e.id,
        action: 'create',
        after: { name: e.name, url: e.url, events: e.events },
      });
      return e;
    });
    const { secretEnc: _omit, ...rest } = ep;
    return { ...rest, secret };
  }

  async updateWebhook(
    orgId: string,
    req: AuthedRequest,
    id: string,
    input: Partial<WebhookEndpointInput>,
  ) {
    if (input.url) this.checkUrl(input.url);
    await this.checkProject(orgId, input.projectId);
    return this.prisma.client.$transaction(async (tx) => {
      const before = await tx.webhookEndpoint.findFirst({ where: { id, organizationId: orgId } });
      if (!before) throw new NotFoundException('Webhook not found');
      const e = await tx.webhookEndpoint.update({
        where: { id },
        data: {
          ...input,
          // Turning an endpoint back on clears its failure streak.
          ...(input.enabled === true && !before.enabled ? { failureCount: 0 } : {}),
        },
      });
      await this.audit.record(tx, actorOf(req.principal), {
        organizationId: orgId,
        entityType: 'webhook',
        entityId: id,
        action: 'update',
        before: { url: before.url, events: before.events, enabled: before.enabled },
        after: { url: e.url, events: e.events, enabled: e.enabled },
      });
      const { secretEnc: _omit, ...rest } = e;
      return rest;
    });
  }

  async rotateSecret(orgId: string, req: AuthedRequest, id: string) {
    const secret = generateWebhookSecret();
    await this.prisma.client.$transaction(async (tx) => {
      const e = await tx.webhookEndpoint.findFirst({ where: { id, organizationId: orgId } });
      if (!e) throw new NotFoundException('Webhook not found');
      await tx.webhookEndpoint.update({ where: { id }, data: { secretEnc: encryptJson(secret) } });
      await this.audit.record(tx, actorOf(req.principal), {
        organizationId: orgId,
        entityType: 'webhook',
        entityId: id,
        action: 'rotate_secret',
      });
    });
    return { secret };
  }

  async deleteWebhook(orgId: string, req: AuthedRequest, id: string) {
    await this.prisma.client.$transaction(async (tx) => {
      const e = await tx.webhookEndpoint.findFirst({ where: { id, organizationId: orgId } });
      if (!e) throw new NotFoundException('Webhook not found');
      await tx.webhookEndpoint.delete({ where: { id } });
      await this.audit.record(tx, actorOf(req.principal), {
        organizationId: orgId,
        entityType: 'webhook',
        entityId: id,
        action: 'delete',
        before: { name: e.name, url: e.url },
      });
    });
  }

  /** Queue a `ping` to this endpoint only (works even if the endpoint is off). */
  async ping(orgId: string, id: string) {
    const e = await this.prisma.client.webhookEndpoint.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!e) throw new NotFoundException('Webhook not found');
    await emitEvent(
      this.prisma.client,
      {
        organizationId: orgId,
        projectId: e.projectId,
        type: 'ping',
        data: { message: 'Hello from QAForge' },
      },
      { endpointId: id },
    );
    return { queued: true };
  }

  async deliveries(orgId: string, id: string, limit = 50) {
    const e = await this.prisma.client.webhookEndpoint.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!e) throw new NotFoundException('Webhook not found');
    return this.prisma.client.webhookDelivery.findMany({
      where: { endpointId: id },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 200),
      select: {
        id: true,
        eventId: true,
        event: true,
        status: true,
        attempts: true,
        nextAttemptAt: true,
        responseStatus: true,
        responseBody: true,
        error: true,
        durationMs: true,
        deliveredAt: true,
        createdAt: true,
        payload: true,
      },
    });
  }

  /** Send a delivery again now (same event id, so receivers can still de-duplicate). */
  async redeliver(orgId: string, deliveryId: string) {
    const d = await this.prisma.client.webhookDelivery.findFirst({
      where: { id: deliveryId, endpoint: { organizationId: orgId } },
    });
    if (!d) throw new NotFoundException('Delivery not found');
    return this.prisma.client.webhookDelivery.update({
      where: { id: d.id },
      data: { status: 'PENDING', nextAttemptAt: new Date(), attempts: 0, error: null },
      select: { id: true, status: true },
    });
  }
}

@ApiTags('developer')
@Controller('v1/orgs/:orgId')
export class DeveloperController {
  constructor(private readonly svc: DeveloperService) {}

  /** Your own tokens; `?all=1` lists everyone's for admins. Tokens are never shown again. */
  @Get('api-tokens')
  @RequirePermission('org:read')
  tokens(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Req() req: AuthedRequest,
    @Query('all') all?: string,
  ) {
    return this.svc.tokens(orgId, req, all === '1');
  }

  @Post('api-tokens')
  @RequirePermission('org:read')
  @schemaBody(createApiTokenSchema)
  createToken(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Req() req: AuthedRequest,
    @Body(pipe(createApiTokenSchema)) body: CreateApiTokenInput,
  ) {
    return this.svc.createToken(orgId, req, body);
  }

  @Delete('api-tokens/:id')
  @HttpCode(204)
  @RequirePermission('org:read')
  async revokeToken(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthedRequest,
  ) {
    await this.svc.revokeToken(orgId, req, id);
  }

  @Get('webhooks')
  @RequirePermission('webhook:manage')
  webhooks(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.svc.webhooks(orgId);
  }

  /** The signing secret is returned once. */
  @Post('webhooks')
  @RequirePermission('webhook:manage')
  @schemaBody(webhookEndpointSchema)
  createWebhook(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Req() req: AuthedRequest,
    @Body(pipe(webhookEndpointSchema)) body: WebhookEndpointInput,
  ) {
    return this.svc.createWebhook(orgId, req, body);
  }

  @Patch('webhooks/:id')
  @RequirePermission('webhook:manage')
  @schemaBody(updateWebhookEndpointSchema)
  updateWebhook(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthedRequest,
    @Body(pipe(updateWebhookEndpointSchema)) body: Partial<WebhookEndpointInput>,
  ) {
    return this.svc.updateWebhook(orgId, req, id, body);
  }

  @Delete('webhooks/:id')
  @HttpCode(204)
  @RequirePermission('webhook:manage')
  async deleteWebhook(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthedRequest,
  ) {
    await this.svc.deleteWebhook(orgId, req, id);
  }

  @Post('webhooks/:id/rotate-secret')
  @RequirePermission('webhook:manage')
  rotate(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthedRequest,
  ) {
    return this.svc.rotateSecret(orgId, req, id);
  }

  @Post('webhooks/:id/ping')
  @HttpCode(202)
  @RequirePermission('webhook:manage')
  ping(@Param('orgId', ParseUUIDPipe) orgId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.ping(orgId, id);
  }

  @Get('webhooks/:id/deliveries')
  @RequirePermission('webhook:manage')
  deliveries(@Param('orgId', ParseUUIDPipe) orgId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deliveries(orgId, id);
  }

  @Post('webhook-deliveries/:id/redeliver')
  @HttpCode(202)
  @RequirePermission('webhook:manage')
  redeliver(@Param('orgId', ParseUUIDPipe) orgId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.redeliver(orgId, id);
  }
}

@Module({
  controllers: [DeveloperController],
  providers: [DeveloperService],
  exports: [DeveloperService],
})
export class DeveloperModule {}
