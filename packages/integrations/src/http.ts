import { assertAllowedUrl, createDispatcher } from '@qaforge/runner';
import { request } from 'undici';

export class IntegrationError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

export interface HttpOptions {
  /** Self-hosted Jira/GitLab often sit on a private network; allowed outside production by default. */
  allowPrivate: boolean;
  timeoutMs?: number;
}

export function integrationsAllowPrivate() {
  const v = process.env.INTEGRATIONS_ALLOW_PRIVATE_NETWORKS;
  return v === undefined ? process.env.NODE_ENV !== 'production' : v === 'true';
}

/** JSON over HTTP with the SSRF guard, a timeout, and readable errors (never including credentials). */
export async function callJson<T>(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown },
  opts: HttpOptions,
): Promise<T> {
  const u = new URL(url);
  try {
    assertAllowedUrl(u, opts.allowPrivate);
  } catch (e) {
    throw new IntegrationError((e as Error).message);
  }
  const timeout = opts.timeoutMs ?? 15_000;
  const dispatcher = createDispatcher({ allowPrivate: opts.allowPrivate, timeoutMs: timeout });
  try {
    const res = await request(u, {
      method: (init.method ?? 'GET') as 'GET',
      dispatcher,
      headersTimeout: timeout,
      bodyTimeout: timeout,
      headers: {
        accept: 'application/json',
        'user-agent': 'QAForge',
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...init.headers,
      },
      body:
        init.body === undefined
          ? undefined
          : typeof init.body === 'string'
            ? init.body
            : JSON.stringify(init.body),
    });
    const text = await res.body.text();
    if (res.statusCode >= 400) {
      let detail = text.slice(0, 300);
      try {
        const j = JSON.parse(text) as {
          message?: string;
          errorMessages?: string[];
          errors?: unknown;
        };
        detail =
          j.message ?? j.errorMessages?.join('; ') ?? JSON.stringify(j.errors ?? j).slice(0, 300);
      } catch {
        /* not JSON */
      }
      const hint =
        res.statusCode === 401
          ? ' (check the token)'
          : res.statusCode === 403
            ? ' (the token lacks permission)'
            : res.statusCode === 404
              ? ' (check the URL and project/repository)'
              : '';
      throw new IntegrationError(`${res.statusCode}${hint}: ${detail}`, res.statusCode);
    }
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  } catch (e) {
    if (e instanceof IntegrationError) throw e;
    throw new IntegrationError(`Could not reach ${u.host}: ${(e as Error).message}`);
  } finally {
    await dispatcher.close().catch(() => undefined);
  }
}
