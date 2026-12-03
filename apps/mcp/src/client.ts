/** A small QAForge REST client that acts with a personal API token. */

export class QAForgeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Me {
  user: { id: string; name: string; email: string };
  organizations: { id: string; name: string; slug: string; role: string }[];
  token: { organizationId: string; scope: 'READ' | 'WRITE' } | null;
}

export interface Project {
  id: string;
  key: string;
  name: string;
  description: string | null;
  archivedAt: string | null;
}

type Query = Record<string, string | number | boolean | string[] | undefined | null>;

export class QAForgeClient {
  private me?: Promise<Me>;
  private projects?: Promise<Project[]>;

  constructor(
    private readonly apiUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async request<T>(
    method: string,
    path: string,
    opts: { query?: Query; body?: unknown } = {},
  ): Promise<T> {
    const url = new URL(path, this.apiUrl.replace(/\/*$/, '/'));
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
      url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
    const res = await this.fetchImpl(url, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: 'application/json',
        'user-agent': 'qaforge-mcp',
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as unknown) : null;
    if (!res.ok) {
      const msg = (data as { message?: unknown } | null)?.message;
      throw new QAForgeError(
        res.status,
        Array.isArray(msg)
          ? msg.join('; ')
          : typeof msg === 'string'
            ? msg
            : `QAForge answered ${res.status}`,
      );
    }
    return data as T;
  }

  get<T>(path: string, query?: Query) {
    return this.request<T>('GET', path, { query });
  }
  post<T>(path: string, body: unknown = {}) {
    return this.request<T>('POST', path, { body });
  }
  patch<T>(path: string, body: unknown) {
    return this.request<T>('PATCH', path, { body });
  }

  whoami() {
    this.me ??= this.get<Me>('v1/me');
    return this.me;
  }

  /** The organization the token belongs to (tokens are bound to one). */
  async organization() {
    const me = await this.whoami();
    const org =
      me.organizations.find((o) => o.id === me.token?.organizationId) ?? me.organizations[0];
    if (!org) throw new QAForgeError(404, 'This token has no organization');
    return org;
  }

  async listProjects() {
    this.projects ??= this.organization().then((o) =>
      this.get<Project[]>(`v1/orgs/${o.id}/projects`),
    );
    return this.projects;
  }

  /** Accepts a project key (PAY), name or id. */
  async project(ref: string) {
    const list = await this.listProjects();
    const r = ref.trim().toLowerCase();
    const p = list.find(
      (x) => x.id === ref || x.key.toLowerCase() === r || x.name.toLowerCase() === r,
    );
    if (!p)
      throw new QAForgeError(
        404,
        `No project "${ref}". Projects: ${list.map((x) => x.key).join(', ') || 'none'}`,
      );
    return p;
  }
}
