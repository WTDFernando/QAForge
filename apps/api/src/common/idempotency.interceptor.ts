import { createHash } from 'node:crypto';
import {
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  Injectable,
  type NestInterceptor,
  type OnModuleDestroy,
  UnprocessableEntityException,
} from '@nestjs/common';
import IORedis from 'ioredis';
import { from, of, type Observable } from 'rxjs';
import { catchError, mergeMap, tap } from 'rxjs/operators';
import type { Response } from 'express';
import type { AuthedRequest } from '../auth/principal';
import { env } from '../config/env';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** How long a response is remembered for a key. */
const TTL_SEC = 24 * 3600;
/** A request still running after this is assumed dead and its key may be reused. */
const LOCK_SEC = 120;

interface Stored {
  state: 'done';
  fingerprint: string;
  status: number;
  body: unknown;
}

/**
 * `Idempotency-Key` on any POST/PUT/PATCH/DELETE: the first response is stored for 24 hours
 * (per caller), and retries with the same key get it back instead of repeating the change.
 * Reusing a key with a different request is rejected, and so is a retry while the first
 * request is still running. Failed requests (4xx/5xx) are not stored, so they can be retried.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor, OnModuleDestroy {
  private readonly redis = new IORedis(env().REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });

  constructor() {
    this.redis.on('error', () => undefined);
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const header = req.headers['idempotency-key'];
    const key = Array.isArray(header) ? header[0] : header;
    // Only authenticated callers: public routes (CI hooks) handle their own keys.
    if (!key || !MUTATING.has(req.method) || !req.principal) return next.handle();
    if (key.length > 200 || !/^[\w.:\-]+$/.test(key))
      throw new BadRequestException('Idempotency-Key must be up to 200 letters, digits or . : _ -');
    const redisKey = `idem:${req.principal.userId}:${createHash('sha256')
      .update(`${req.method} ${req.originalUrl} ${key}`)
      .digest('hex')}`;
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(req.body ?? null))
      .digest('hex');

    return from(this.claim(redisKey, fingerprint)).pipe(
      mergeMap((existing) => {
        if (existing) {
          if (existing.fingerprint !== fingerprint)
            throw new UnprocessableEntityException(
              'This Idempotency-Key was already used for a different request',
            );
          res.status(existing.status).setHeader('Idempotent-Replayed', 'true');
          return of(existing.body);
        }
        return next.handle().pipe(
          tap((body) => {
            const stored: Stored = { state: 'done', fingerprint, status: res.statusCode, body };
            void this.redis
              .set(redisKey, JSON.stringify(stored), 'EX', TTL_SEC)
              .catch(() => undefined);
          }),
          catchError((err: unknown) => {
            void this.redis.del(redisKey).catch(() => undefined);
            throw err;
          }),
        );
      }),
    );
  }

  /** null = we own the key now; Stored = replay it; throws while another request holds it. */
  private async claim(redisKey: string, fingerprint: string): Promise<Stored | null> {
    let raw: string | null;
    try {
      const ok = await this.redis.set(
        redisKey,
        JSON.stringify({ state: 'running', fingerprint }),
        'EX',
        LOCK_SEC,
        'NX',
      );
      if (ok) return null;
      raw = await this.redis.get(redisKey);
    } catch {
      // Redis down: process normally rather than failing every write.
      return null;
    }
    if (!raw) return null;
    const v = JSON.parse(raw) as Stored | { state: 'running'; fingerprint: string };
    if (v.state === 'running') {
      if (v.fingerprint !== fingerprint)
        throw new UnprocessableEntityException(
          'This Idempotency-Key was already used for a different request',
        );
      throw new ConflictException('A request with this Idempotency-Key is still being processed');
    }
    return v;
  }
}
