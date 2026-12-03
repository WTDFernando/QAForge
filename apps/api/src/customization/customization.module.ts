import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { ZodValidationPipe } from 'nestjs-zod';
import { z } from 'zod';
import {
  BUG_TRANSITIONS,
  bugTemplateContentSchema,
  bugTransitionsFor,
  bugWorkflowSchema,
  CUSTOM_FIELD_ENTITIES,
  customFieldSchema,
  fieldKey,
  MAX_CUSTOM_FIELDS,
  testCaseTemplateContentSchema,
  templateSchema,
  updateCustomFieldSchema,
  updateTemplateSchema,
  validateCustomValues,
  type BugTransitions,
  type CustomFieldDef,
  type CustomFieldEntity,
  type CustomFieldInput,
  type CustomValues,
  type TemplateInput,
  type UpdateCustomFieldInput,
} from '@qaforge/shared';
import { Prisma } from '@qaforge/db';
import { AuditService } from '../audit/audit.service';
import { RequirePermission } from '../auth/decorators';
import { Ctx } from '../common/project-ctx.decorator';
import type { ProjectCtx } from '../common/project-scope';
import { PrismaService } from '../prisma/prisma.module';

type Tx = Prisma.TransactionClient;
const pipe = (s: z.ZodType) => new ZodValidationPipe(s);
const schemaBody = (s: z.ZodType) =>
  ApiBody({ schema: z.toJSONSchema(s, { unrepresentable: 'any', io: 'input' }) as object });
const json = (v: unknown) => v as Prisma.InputJsonValue;

async function fieldDefs(tx: Tx, projectId: string, entity: CustomFieldEntity) {
  return (await tx.customField.findMany({
    where: { projectId, entity },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  })) as unknown as CustomFieldDef[];
}

/**
 * Check custom field values for a create (no `before`) or an update, inside the caller's
 * transaction. Returns the values to store, or throws 400 listing every problem.
 */
export async function resolveCustomValues(
  tx: Tx,
  ctx: Pick<ProjectCtx, 'projectId' | 'organizationId'>,
  entity: CustomFieldEntity,
  input: unknown,
  before?: unknown,
): Promise<CustomValues> {
  const defs = await fieldDefs(tx, ctx.projectId, entity);
  if (!defs.length && (input === undefined || input === null))
    return (before as CustomValues) ?? {};
  const { values, errors } = validateCustomValues(defs, input, before as CustomValues | undefined);
  const people = defs
    .filter((d) => d.type === 'USER' && typeof values[d.key] === 'string')
    .map((d) => [d, values[d.key] as string] as const);
  if (people.length) {
    const members = await tx.membership.findMany({
      where: { organizationId: ctx.organizationId, userId: { in: people.map(([, v]) => v) } },
      select: { userId: true },
    });
    const ok = new Set(members.map((m) => m.userId));
    for (const [d, v] of people) if (!ok.has(v)) errors.push(`${d.label} must be a member`);
  }
  if (errors.length) throw new BadRequestException(errors.join('; '));
  return values;
}

/** The project's bug workflow, for status changes. */
export async function projectTransitions(tx: Tx, projectId: string): Promise<BugTransitions> {
  const p = await tx.project.findUnique({ where: { id: projectId }, select: { settings: true } });
  return bugTransitionsFor(p?.settings);
}

const listQuery = z.object({ entity: z.enum(CUSTOM_FIELD_ENTITIES).optional() });

@Injectable()
export class CustomizationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async field(projectId: string, id: string) {
    const f = await this.prisma.client.customField.findFirst({ where: { id, projectId } });
    if (!f) throw new NotFoundException('Field not found');
    return f;
  }

  listFields(projectId: string, entity?: CustomFieldEntity) {
    return this.prisma.client.customField.findMany({
      where: {
        projectId,
        ...(entity ? { entity } : { entity: { in: [...CUSTOM_FIELD_ENTITIES] } }),
      },
      orderBy: [{ entity: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async createField(ctx: ProjectCtx, input: CustomFieldInput) {
    const key = input.key ?? fieldKey(input.label);
    return this.prisma.client.$transaction(async (tx) => {
      const count = await tx.customField.count({
        where: { projectId: ctx.projectId, entity: input.entity, archivedAt: null },
      });
      if (count >= MAX_CUSTOM_FIELDS)
        throw new BadRequestException(
          `A project can have up to ${MAX_CUSTOM_FIELDS} fields per item`,
        );
      const clash = await tx.customField.findUnique({
        where: { projectId_entity_key: { projectId: ctx.projectId, entity: input.entity, key } },
      });
      if (clash)
        throw new ConflictException(
          clash.archivedAt
            ? `An archived field already uses the key "${key}". Restore it, or choose another key.`
            : `A field with the key "${key}" already exists`,
        );
      const f = await tx.customField.create({
        data: {
          projectId: ctx.projectId,
          entity: input.entity,
          key,
          label: input.label,
          type: input.type,
          options: json(input.options),
          required: input.required,
          position: count,
        },
      });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'custom_field',
        entityId: f.id,
        action: 'create',
        after: { entity: f.entity, key, label: f.label, type: f.type, required: f.required },
      });
      return f;
    });
  }

  async updateField(ctx: ProjectCtx, id: string, input: UpdateCustomFieldInput) {
    const before = await this.field(ctx.projectId, id);
    if (input.options && ['SELECT', 'MULTI_SELECT'].includes(before.type) && !input.options.length)
      throw new BadRequestException('Add at least one option');
    const { archived, ...rest } = input;
    const data: Prisma.CustomFieldUpdateInput = {
      ...(rest.label !== undefined && { label: rest.label }),
      ...(rest.options !== undefined && { options: json(rest.options) }),
      ...(rest.required !== undefined && { required: rest.required }),
      ...(rest.position !== undefined && { position: rest.position }),
      ...(archived !== undefined && { archivedAt: archived ? new Date() : null }),
    };
    return this.prisma.client.$transaction(async (tx) => {
      const f = await tx.customField.update({ where: { id }, data });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'custom_field',
        entityId: id,
        action: archived === undefined ? 'update' : archived ? 'archive' : 'restore',
        before,
        after: data,
      });
      return f;
    });
  }

  /** Save the order of a list of fields (drag and drop, or move up/down). */
  async reorder(ctx: ProjectCtx, entity: CustomFieldEntity, ids: string[]) {
    await this.prisma.client.$transaction(async (tx) => {
      const rows = await tx.customField.findMany({
        where: { projectId: ctx.projectId, entity, id: { in: ids } },
      });
      if (rows.length !== ids.length) throw new BadRequestException('Unknown field in the list');
      await Promise.all(
        ids.map((id, position) => tx.customField.update({ where: { id }, data: { position } })),
      );
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'custom_field',
        entityId: ctx.projectId,
        action: 'reorder',
        after: { entity, order: ids },
      });
    });
    return this.listFields(ctx.projectId, entity);
  }

  // ---- templates --------------------------------------------------------------------------

  listTemplates(projectId: string, entity?: string) {
    return this.prisma.client.template.findMany({
      where: { projectId, ...(entity ? { entity: entity as never } : {}) },
      orderBy: [{ entity: 'asc' }, { isDefault: 'desc' }, { name: 'asc' }],
    });
  }

  private async checkTemplateFields(
    tx: Tx,
    ctx: ProjectCtx,
    entity: 'BUG' | 'TEST_CASE',
    content: { customFields?: unknown },
  ) {
    // Templates may leave required fields empty (the form asks for them); values must still be valid.
    content.customFields = await resolveCustomValues(
      tx,
      ctx,
      entity,
      content.customFields ?? {},
      {},
    );
  }

  async createTemplate(ctx: ProjectCtx, input: TemplateInput) {
    return this.prisma.client.$transaction(async (tx) => {
      await this.checkTemplateFields(tx, ctx, input.entity, input.content);
      if (input.isDefault)
        await tx.template.updateMany({
          where: { projectId: ctx.projectId, entity: input.entity },
          data: { isDefault: false },
        });
      const t = await tx.template
        .create({
          data: {
            projectId: ctx.projectId,
            entity: input.entity,
            name: input.name,
            content: json(input.content),
            isDefault: input.isDefault,
            createdById: ctx.actor.id,
          },
        })
        .catch((e: unknown) => {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
            throw new ConflictException(`A template called "${input.name}" already exists`);
          throw e;
        });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'template',
        entityId: t.id,
        action: 'create',
        after: { entity: t.entity, name: t.name, isDefault: t.isDefault },
      });
      return t;
    });
  }

  async updateTemplate(ctx: ProjectCtx, id: string, input: z.infer<typeof updateTemplateSchema>) {
    return this.prisma.client.$transaction(async (tx) => {
      const before = await tx.template.findFirst({ where: { id, projectId: ctx.projectId } });
      if (!before) throw new NotFoundException('Template not found');
      const entity = before.entity as 'BUG' | 'TEST_CASE';
      let content: Record<string, unknown> | undefined;
      if (input.content !== undefined) {
        const parsed = (
          entity === 'BUG' ? bugTemplateContentSchema : testCaseTemplateContentSchema
        ).safeParse(input.content);
        if (!parsed.success)
          throw new BadRequestException(parsed.error.issues.map((i) => i.message).join('; '));
        content = parsed.data;
        await this.checkTemplateFields(tx, ctx, entity, content);
      }
      if (input.isDefault)
        await tx.template.updateMany({
          where: { projectId: ctx.projectId, entity: before.entity, id: { not: id } },
          data: { isDefault: false },
        });
      const data = {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.isDefault !== undefined && { isDefault: input.isDefault }),
        ...(content && { content: json(content) }),
      };
      const t = await tx.template.update({ where: { id }, data }).catch((e: unknown) => {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
          throw new ConflictException(`A template called "${input.name}" already exists`);
        throw e;
      });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'template',
        entityId: id,
        action: 'update',
        before,
        after: data,
      });
      return t;
    });
  }

  async removeTemplate(ctx: ProjectCtx, id: string) {
    await this.prisma.client.$transaction(async (tx) => {
      const before = await tx.template.findFirst({ where: { id, projectId: ctx.projectId } });
      if (!before) throw new NotFoundException('Template not found');
      await tx.template.delete({ where: { id } });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'template',
        entityId: id,
        action: 'delete',
        before: { entity: before.entity, name: before.name },
      });
    });
  }

  // ---- bug workflow -----------------------------------------------------------------------

  async workflow(projectId: string) {
    const p = await this.prisma.client.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { settings: true },
    });
    const custom = !!(p.settings as { bugWorkflow?: unknown } | null)?.bugWorkflow;
    return {
      transitions: bugTransitionsFor(p.settings),
      isDefault: !custom,
      defaults: BUG_TRANSITIONS,
    };
  }

  /** Save a workflow, or `null` to go back to the default one. */
  async setWorkflow(ctx: ProjectCtx, transitions: BugTransitions | null) {
    await this.prisma.client.$transaction(async (tx) => {
      const p = await tx.project.findUniqueOrThrow({
        where: { id: ctx.projectId },
        select: { settings: true },
      });
      const settings = { ...((p.settings as Record<string, unknown>) ?? {}) };
      const before = bugTransitionsFor(settings);
      if (transitions) settings.bugWorkflow = { transitions };
      else delete settings.bugWorkflow;
      await tx.project.update({ where: { id: ctx.projectId }, data: { settings: json(settings) } });
      await this.audit.record(tx, ctx.actor, {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        entityType: 'project',
        entityId: ctx.projectId,
        action: transitions ? 'update_bug_workflow' : 'reset_bug_workflow',
        before: { bugWorkflow: before },
        after: { bugWorkflow: transitions ?? BUG_TRANSITIONS },
      });
    });
    return this.workflow(ctx.projectId);
  }
}

const reorderSchema = z.object({
  entity: z.enum(CUSTOM_FIELD_ENTITIES),
  ids: z.array(z.uuid()).min(1).max(100),
});
const workflowBody = z.union([bugWorkflowSchema, z.object({ reset: z.literal(true) })]);

@ApiTags('customization')
@Controller('v1/projects/:projectId')
export class CustomizationController {
  constructor(private readonly svc: CustomizationService) {}

  @Get('custom-fields')
  @RequirePermission('project:read')
  fields(@Ctx() ctx: ProjectCtx, @Query(pipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.svc.listFields(ctx.projectId, q.entity);
  }

  @Post('custom-fields')
  @RequirePermission('project:update')
  @schemaBody(customFieldSchema)
  createField(@Ctx() ctx: ProjectCtx, @Body(pipe(customFieldSchema)) body: CustomFieldInput) {
    return this.svc.createField(ctx, body);
  }

  @Post('custom-fields/reorder')
  @HttpCode(200)
  @RequirePermission('project:update')
  reorder(@Ctx() ctx: ProjectCtx, @Body(pipe(reorderSchema)) body: z.infer<typeof reorderSchema>) {
    return this.svc.reorder(ctx, body.entity, body.ids);
  }

  @Patch('custom-fields/:id')
  @RequirePermission('project:update')
  @schemaBody(updateCustomFieldSchema)
  updateField(
    @Ctx() ctx: ProjectCtx,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(pipe(updateCustomFieldSchema)) body: UpdateCustomFieldInput,
  ) {
    return this.svc.updateField(ctx, id, body);
  }

  @Get('templates')
  @RequirePermission('project:read')
  templates(@Ctx() ctx: ProjectCtx, @Query('entity') entity?: string) {
    if (entity && entity !== 'BUG' && entity !== 'TEST_CASE')
      throw new BadRequestException('entity must be BUG or TEST_CASE');
    return this.svc.listTemplates(ctx.projectId, entity);
  }

  @Post('templates')
  @RequirePermission('project:update')
  @schemaBody(templateSchema)
  createTemplate(@Ctx() ctx: ProjectCtx, @Body(pipe(templateSchema)) body: TemplateInput) {
    return this.svc.createTemplate(ctx, body);
  }

  @Patch('templates/:id')
  @RequirePermission('project:update')
  updateTemplate(
    @Ctx() ctx: ProjectCtx,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(pipe(updateTemplateSchema)) body: z.infer<typeof updateTemplateSchema>,
  ) {
    return this.svc.updateTemplate(ctx, id, body);
  }

  @Delete('templates/:id')
  @HttpCode(204)
  @RequirePermission('project:update')
  async removeTemplate(@Ctx() ctx: ProjectCtx, @Param('id', ParseUUIDPipe) id: string) {
    await this.svc.removeTemplate(ctx, id);
  }

  @Get('bug-workflow')
  @RequirePermission('project:read')
  workflow(@Ctx() ctx: ProjectCtx) {
    return this.svc.workflow(ctx.projectId);
  }

  /** `{ transitions }` to save a workflow, `{ reset: true }` to go back to the default. */
  @Put('bug-workflow')
  @RequirePermission('project:update')
  setWorkflow(
    @Ctx() ctx: ProjectCtx,
    @Body(pipe(workflowBody)) body: z.infer<typeof workflowBody>,
  ) {
    return this.svc.setWorkflow(ctx, 'reset' in body ? null : body.transitions);
  }
}

@Module({ controllers: [CustomizationController], providers: [CustomizationService] })
export class CustomizationModule {}
