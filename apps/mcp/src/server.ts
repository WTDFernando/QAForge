import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  BUG_RESOLUTIONS,
  BUG_SEVERITIES,
  BUG_STATUSES,
  parseRef,
  PRIORITIES,
  REPORT_TYPES,
  TEST_CASE_STATUSES,
  TEST_RUN_STATUSES,
  type EntityKind,
} from '@qaforge/shared';
import { QAForgeClient, QAForgeError } from './client';

export const SERVER_INFO = { name: 'qaforge', version: '0.1.0' };

const INSTRUCTIONS = `QAForge is a QA management platform. Every tool works in one project, named by its key (for example "PAY"); call list_projects to see the keys.
Items have refs: TC-0001 test case, RUN-0001 test run, BUG-0001 bug, REL-0001 release.
Tools that change data need a WRITE token; with a READ token they return an error saying so.`;

type Row = Record<string, unknown>;
type Page<T> = { items: T[]; total: number };

const project = z.string().min(1).describe('Project key, e.g. "PAY" (or its name or id)');
const ref = (kind: string, example: string) =>
  z.string().min(1).describe(`${kind} ref, e.g. "${example}"`);
const limit = z.number().int().min(1).max(100).default(20).describe('How many to return (1-100)');

function pick(r: Row | null | undefined, keys: string[]) {
  if (!r) return r;
  return Object.fromEntries(keys.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));
}

function seqOf(kind: EntityKind, value: string) {
  const parsed = parseRef(value);
  if (parsed?.kind === kind) return parsed.seq;
  if (/^\d+$/.test(value.trim())) return Number(value.trim());
  throw new QAForgeError(
    400,
    `"${value}" is not a valid ${kind === 'testRun' ? 'RUN' : kind === 'testCase' ? 'TC' : 'BUG'} ref`,
  );
}

const text = (data: unknown): CallToolResult => ({
  content: [
    { type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) },
  ],
});

/** Errors come back as tool results (isError), so the assistant can read and recover from them. */
function tool<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return text(await fn(args));
    } catch (e) {
      const status = e instanceof QAForgeError ? e.status : 0;
      const hint =
        status === 401
          ? ' The API token is missing, expired or revoked. Create a new one in QAForge: Settings → API & webhooks.'
          : status === 403
            ? ' Your role or a READ token does not allow this.'
            : '';
      return { isError: true, content: [{ type: 'text', text: `${(e as Error).message}${hint}` }] };
    }
  };
}

export interface ServerOptions {
  apiUrl: string;
  token: string;
  /** QAForge web address, to include links to items */
  webUrl?: string;
  fetch?: typeof fetch;
}

export function createServer(opts: ServerOptions) {
  const api = new QAForgeClient(opts.apiUrl, opts.token, opts.fetch);
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
  const read = { readOnlyHint: true, openWorldHint: false } as const;
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

  const base = (p: { id: string }) => `v1/projects/${p.id}`;
  const link = async (p: { key: string }, path: string) => {
    if (!opts.webUrl) return undefined;
    const org = await api.organization();
    return `${opts.webUrl.replace(/\/+$/, '')}/${org.slug}/p/${p.key}/${path}`;
  };

  async function testCaseByRef(p: { id: string }, value: string) {
    const seq = seqOf('testCase', value);
    const page = await api.get<Page<Row>>(`${base(p)}/test-cases`, { q: `TC-${seq}`, pageSize: 5 });
    const hit = page.items.find((c) => c.seq === seq);
    if (!hit) throw new QAForgeError(404, `Test case ${value} not found`);
    return api.get<Row>(`${base(p)}/test-cases/${String(hit.id)}`);
  }

  // ---- context ------------------------------------------------------------------------------

  server.registerTool(
    'whoami',
    {
      title: 'Who am I',
      description: 'The QAForge user, organization and token scope this server acts as.',
      annotations: read,
    },
    tool(async () => {
      const [me, org] = await Promise.all([api.whoami(), api.organization()]);
      return {
        user: pick(me.user, ['name', 'email']),
        organization: org,
        tokenScope: me.token?.scope ?? null,
      };
    }),
  );

  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description: 'Projects in the organization, with the keys other tools use.',
      annotations: read,
    },
    tool(async () =>
      (await api.listProjects()).map((p) =>
        pick(p as unknown as Row, ['key', 'name', 'description', 'archivedAt']),
      ),
    ),
  );

  // ---- test cases ---------------------------------------------------------------------------

  server.registerTool(
    'search_test_cases',
    {
      title: 'Search test cases',
      description: 'Find test cases by text, ref, tag, status or priority.',
      inputSchema: {
        project,
        query: z
          .string()
          .max(200)
          .optional()
          .describe('Words in the title, a tag, or a ref like TC-0012'),
        status: z.array(z.enum(TEST_CASE_STATUSES)).optional(),
        priority: z.array(z.enum(PRIORITIES)).optional(),
        limit,
      },
      annotations: read,
    },
    tool(
      async (a: {
        project: string;
        query?: string;
        status?: string[];
        priority?: string[];
        limit: number;
      }) => {
        const p = await api.project(a.project);
        const page = await api.get<Page<Row>>(`${base(p)}/test-cases`, {
          q: a.query,
          status: a.status,
          priority: a.priority,
          pageSize: a.limit,
        });
        return {
          total: page.total,
          items: page.items.map((c) =>
            pick(c, ['ref', 'title', 'status', 'priority', 'type', 'automationStatus', 'tags']),
          ),
        };
      },
    ),
  );

  server.registerTool(
    'get_test_case',
    {
      title: 'Get a test case',
      description: 'A test case with its preconditions, steps and linked requirements.',
      inputSchema: { project, ref: ref('Test case', 'TC-0012') },
      annotations: read,
    },
    tool(async (a: { project: string; ref: string }) => {
      const p = await api.project(a.project);
      const c = await testCaseByRef(p, a.ref);
      return {
        ...pick(c, [
          'ref',
          'title',
          'status',
          'priority',
          'type',
          'technique',
          'automationStatus',
          'tags',
          'preconditions',
          'steps',
          'testData',
          'version',
        ]),
        requirements: c.requirements,
        url: await link(p, `test-cases/${String(c.ref)}`),
      };
    }),
  );

  server.registerTool(
    'create_test_case',
    {
      title: 'Create a test case',
      description: 'Add a test case (as a draft unless a status is given). Needs a WRITE token.',
      inputSchema: {
        project,
        title: z.string().min(1).max(300),
        preconditions: z.string().max(10000).optional(),
        steps: z
          .array(
            z.object({ action: z.string().max(4000), expected: z.string().max(4000).default('') }),
          )
          .max(200)
          .default([]),
        priority: z.enum(PRIORITIES).default('MEDIUM'),
        tags: z.array(z.string().max(40)).max(30).default([]),
      },
      annotations: write,
    },
    tool(
      async (a: {
        project: string;
        title: string;
        preconditions?: string;
        steps: unknown[];
        priority: string;
        tags: string[];
      }) => {
        const p = await api.project(a.project);
        const { project: _p, ...body } = a;
        const c = await api.post<Row>(`${base(p)}/test-cases`, body);
        return {
          ...pick(c, ['ref', 'title', 'status', 'priority']),
          url: await link(p, `test-cases/${String(c.ref)}`),
        };
      },
    ),
  );

  // ---- test runs ----------------------------------------------------------------------------

  server.registerTool(
    'list_test_runs',
    {
      title: 'List test runs',
      description: 'Recent test runs with their result counts, newest first.',
      inputSchema: {
        project,
        status: z.array(z.enum(TEST_RUN_STATUSES)).optional(),
        query: z.string().max(200).optional().describe('Words in the run name or build'),
        limit,
      },
      annotations: read,
    },
    tool(async (a: { project: string; status?: string[]; query?: string; limit: number }) => {
      const p = await api.project(a.project);
      const page = await api.get<Page<Row>>(`${base(p)}/test-runs`, {
        status: a.status,
        q: a.query,
        pageSize: a.limit,
      });
      return {
        total: page.total,
        items: page.items.map((r) =>
          pick(r, ['ref', 'name', 'status', 'build', 'counts', 'startedAt', 'completedAt']),
        ),
      };
    }),
  );

  server.registerTool(
    'get_test_run',
    {
      title: 'Get a test run',
      description: 'A test run with its result counts and the cases that failed or are blocked.',
      inputSchema: { project, ref: ref('Test run', 'RUN-0003') },
      annotations: read,
    },
    tool(async (a: { project: string; ref: string }) => {
      const p = await api.project(a.project);
      const run = await api.get<Row>(`${base(p)}/test-runs/by-ref/${seqOf('testRun', a.ref)}`);
      const results = await api.get<Row[] | Page<Row>>(
        `${base(p)}/test-runs/${String(run.id)}/results`,
        { status: ['FAILED', 'BLOCKED'] },
      );
      const rows = Array.isArray(results) ? results : results.items;
      return {
        ...pick(run, [
          'ref',
          'name',
          'status',
          'build',
          'counts',
          'startedAt',
          'completedAt',
          'dueDate',
        ]),
        environment: (run.environment as Row | null)?.name ?? null,
        problems: rows.slice(0, 50).map((r) => ({
          status: r.status,
          testCase: pick(r.testCase as Row, ['ref', 'title']),
          comment: r.comment ?? null,
        })),
        url: await link(p, `runs/${String(run.ref)}`),
      };
    }),
  );

  // ---- bugs ---------------------------------------------------------------------------------

  server.registerTool(
    'search_bugs',
    {
      title: 'Search bugs',
      description: 'Find bugs by text, status, severity or priority. Newest first.',
      inputSchema: {
        project,
        query: z
          .string()
          .max(200)
          .optional()
          .describe('Words in the title, or a ref like BUG-0007'),
        status: z.array(z.enum(BUG_STATUSES)).optional(),
        severity: z.array(z.enum(BUG_SEVERITIES)).optional(),
        openOnly: z.boolean().optional().describe('Only bugs that are not closed'),
        assignedToMe: z.boolean().optional(),
        limit,
      },
      annotations: read,
    },
    tool(
      async (a: {
        project: string;
        query?: string;
        status?: string[];
        severity?: string[];
        openOnly?: boolean;
        assignedToMe?: boolean;
        limit: number;
      }) => {
        const p = await api.project(a.project);
        const page = await api.get<Page<Row>>(`${base(p)}/bugs`, {
          q: a.query,
          status: a.status,
          severity: a.severity,
          openOnly: a.openOnly,
          assigneeId: a.assignedToMe ? 'me' : undefined,
          pageSize: a.limit,
        });
        return {
          total: page.total,
          items: page.items.map((b) =>
            pick(b, ['ref', 'title', 'status', 'severity', 'priority', 'component', 'createdAt']),
          ),
        };
      },
    ),
  );

  server.registerTool(
    'get_bug',
    {
      title: 'Get a bug',
      description:
        'A bug with steps to reproduce, expected and actual results, and linked test cases.',
      inputSchema: { project, ref: ref('Bug', 'BUG-0007') },
      annotations: read,
    },
    tool(async (a: { project: string; ref: string }) => {
      const p = await api.project(a.project);
      const b = await api.get<Row>(`${base(p)}/bugs/by-ref/${seqOf('bug', a.ref)}`);
      return {
        ...pick(b, [
          'ref',
          'title',
          'status',
          'resolution',
          'severity',
          'priority',
          'component',
          'descriptionText',
          'stepsToReproduce',
          'expectedResult',
          'actualResult',
          'envDetails',
          'createdAt',
          'updatedAt',
        ]),
        testCases: (b.testCases as Row[] | undefined)?.map((t) => pick(t, ['ref', 'title'])),
        url: await link(p, `bugs/${String(b.ref)}`),
      };
    }),
  );

  server.registerTool(
    'create_bug',
    {
      title: 'Report a bug',
      description: 'File a new bug. Needs a WRITE token.',
      inputSchema: {
        project,
        title: z.string().min(1).max(300),
        stepsToReproduce: z.array(z.string().min(1).max(2000)).max(50).default([]),
        expectedResult: z.string().max(5000).default(''),
        actualResult: z.string().max(5000).default(''),
        severity: z.enum(BUG_SEVERITIES).default('MAJOR'),
        priority: z.enum(PRIORITIES).default('MEDIUM'),
        component: z.string().max(100).optional(),
        testCaseRefs: z
          .array(z.string())
          .max(20)
          .default([])
          .describe('Test cases this bug was found by, e.g. ["TC-0012"]'),
      },
      annotations: write,
    },
    tool(
      async (a: {
        project: string;
        title: string;
        stepsToReproduce: string[];
        expectedResult: string;
        actualResult: string;
        severity: string;
        priority: string;
        component?: string;
        testCaseRefs: string[];
      }) => {
        const p = await api.project(a.project);
        const testCaseIds = await Promise.all(
          a.testCaseRefs.map(async (r) => String((await testCaseByRef(p, r)).id)),
        );
        const { project: _p, testCaseRefs: _t, ...body } = a;
        const b = await api.post<Row>(`${base(p)}/bugs`, { ...body, testCaseIds });
        return {
          ...pick(b, ['ref', 'title', 'status', 'severity', 'priority']),
          url: await link(p, `bugs/${String(b.ref)}`),
        };
      },
    ),
  );

  server.registerTool(
    'set_bug_status',
    {
      title: 'Move a bug',
      description:
        'Change a bug’s status. The project workflow decides which moves are allowed (for example NEW → TRIAGED → IN_PROGRESS → FIXED → READY_FOR_RETEST → CLOSED). Needs a WRITE token.',
      inputSchema: {
        project,
        ref: ref('Bug', 'BUG-0007'),
        status: z.enum(BUG_STATUSES),
        resolution: z.enum(BUG_RESOLUTIONS).optional().describe('Why it was closed (when closing)'),
      },
      annotations: { ...write, idempotentHint: true },
    },
    tool(async (a: { project: string; ref: string; status: string; resolution?: string }) => {
      const p = await api.project(a.project);
      const b = await api.get<Row>(`${base(p)}/bugs/by-ref/${seqOf('bug', a.ref)}`);
      const next = await api.post<Row>(`${base(p)}/bugs/${String(b.id)}/status`, {
        status: a.status,
        resolution: a.resolution,
      });
      return { ref: b.ref, from: b.status, to: next.status };
    }),
  );

  // ---- releases and reports -----------------------------------------------------------------

  server.registerTool(
    'list_releases',
    {
      title: 'List releases',
      description: 'Releases with status, target date and live readiness score (0-100).',
      inputSchema: { project },
      annotations: read,
    },
    tool(async (a: { project: string }) => {
      const p = await api.project(a.project);
      const rows = await api.get<Row[]>(`${base(p)}/releases`);
      return rows.map((r) =>
        pick(r, [
          'ref',
          'name',
          'version',
          'status',
          'targetDate',
          'readiness',
          'gatesPassed',
          'gatesTotal',
        ]),
      );
    }),
  );

  server.registerTool(
    'get_release_readiness',
    {
      title: 'Release readiness',
      description:
        'Is a release ready to ship? Returns the readiness score, each quality gate (passed or not, with the measured value), and approvals.',
      inputSchema: { project, ref: ref('Release', 'REL-0001') },
      annotations: read,
    },
    tool(async (a: { project: string; ref: string }) => {
      const p = await api.project(a.project);
      const r = await api.get<Row>(
        `${base(p)}/releases/${encodeURIComponent(a.ref.trim().toUpperCase())}`,
      );
      return {
        ...pick(r, [
          'ref',
          'name',
          'version',
          'status',
          'targetDate',
          'readiness',
          'metrics',
          'gates',
        ]),
        approvals: (r.approvals as Row[] | undefined)?.map((x) => ({
          approver: (x.approver as Row | undefined)?.name ?? null,
          status: x.status,
          comment: x.comment ?? null,
        })),
        url: await link(p, `releases/${String(r.ref)}`),
      };
    }),
  );

  server.registerTool(
    'create_report',
    {
      title: 'Create a report',
      description:
        'Start building a report (PDF, DOCX, XLSX and CSV). It is ready within a minute; check it with get_report. GO_NO_GO and TRACEABILITY_MATRIX need a release; TEST_EXECUTION needs a release or test runs. Needs a WRITE token.',
      inputSchema: {
        project,
        type: z.enum(REPORT_TYPES),
        title: z.string().max(200).optional(),
        releaseRef: z.string().optional().describe('e.g. "REL-0001"'),
        testRunRefs: z.array(z.string()).max(50).optional().describe('e.g. ["RUN-0003"]'),
        from: z.string().optional().describe('Start date (YYYY-MM-DD) for period reports'),
        to: z.string().optional().describe('End date (YYYY-MM-DD)'),
      },
      annotations: write,
    },
    tool(
      async (a: {
        project: string;
        type: string;
        title?: string;
        releaseRef?: string;
        testRunRefs?: string[];
        from?: string;
        to?: string;
      }) => {
        const p = await api.project(a.project);
        const releaseId = a.releaseRef
          ? String(
              (
                await api.get<Row>(
                  `${base(p)}/releases/${encodeURIComponent(a.releaseRef.trim().toUpperCase())}`,
                )
              ).id,
            )
          : undefined;
        const testRunIds = a.testRunRefs?.length
          ? await Promise.all(
              a.testRunRefs.map(async (r) =>
                String(
                  (await api.get<Row>(`${base(p)}/test-runs/by-ref/${seqOf('testRun', r)}`)).id,
                ),
              ),
            )
          : undefined;
        const report = await api.post<Row>(`${base(p)}/reports`, {
          type: a.type,
          title: a.title,
          params: { releaseId, testRunIds, from: a.from, to: a.to },
        });
        return {
          ...pick(report, ['id', 'title', 'type', 'status']),
          next: 'Call get_report with this id in a few seconds.',
        };
      },
    ),
  );

  server.registerTool(
    'get_report',
    {
      title: 'Get a report',
      description:
        'A report’s status, headline numbers, verdict and written summary, with a link to open it.',
      inputSchema: { project, id: z.uuid().describe('Report id from create_report') },
      annotations: read,
    },
    tool(async (a: { project: string; id: string }) => {
      const p = await api.project(a.project);
      const r = await api.get<Row>(`${base(p)}/reports/${a.id}`);
      const doc = r.data as Row | null | undefined;
      return {
        ...pick(r, ['id', 'title', 'type', 'status', 'error', 'createdAt', 'finishedAt']),
        verdict: doc?.verdict ?? null,
        kpis: doc?.kpis ?? null,
        narrative: r.narrative ?? doc?.narrative ?? null,
        url: await link(p, `reports/${a.id}`),
      };
    }),
  );

  return server;
}
