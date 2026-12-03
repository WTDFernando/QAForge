import { createHash } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { fromNodeHeaders } from 'better-auth/node';
import { API_TOKEN_PREFIX } from '@qaforge/shared';
import { PrismaService } from '../prisma/prisma.module';
import { AUTH, type Auth } from './auth';
import { IS_PUBLIC } from './decorators';
import type { AuthedRequest } from './principal';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard: every route requires a valid session, or a personal API token
 * (`Authorization: Bearer qaf_pat_…`), unless marked @Public().
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH) private readonly auth: Auth,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (bearer?.startsWith(API_TOKEN_PREFIX)) return this.fromToken(req, bearer);
    const session = await this.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) throw new UnauthorizedException('Sign in required');
    req.principal = {
      type: 'USER',
      userId: session.user.id,
      email: session.user.email,
      name: session.user.name,
      sessionId: session.session.id,
    };
    return true;
  }

  private async fromToken(req: AuthedRequest, token: string) {
    const t = await this.prisma.client.apiToken.findUnique({
      where: { tokenHash: createHash('sha256').update(token).digest('hex') },
      include: { user: { select: { id: true, email: true, name: true } } },
    });
    // One message for unknown, revoked and expired tokens.
    if (!t || t.revokedAt || (t.expiresAt && t.expiresAt <= new Date()))
      throw new UnauthorizedException('Invalid or expired API token');
    if (t.scope === 'READ' && !SAFE_METHODS.has(req.method))
      throw new ForbiddenException('This API token is read-only');
    // Recording use at most once a minute keeps reads cheap.
    if (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > 60_000)
      await this.prisma.client.apiToken
        .update({ where: { id: t.id }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
    req.principal = {
      type: 'API_TOKEN',
      userId: t.user.id,
      email: t.user.email,
      name: t.user.name,
      sessionId: `token:${t.id}`,
      token: { id: t.id, organizationId: t.organizationId, scope: t.scope },
    };
    return true;
  }
}
