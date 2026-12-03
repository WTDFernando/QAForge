import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMcpHttpServer } from './http';
import { createServer } from './server';

const PID = '11111111-1111-4111-8111-111111111111';
const calls: { method: string; url: string; auth: string | null; body: unknown }[] = [];

/** A stand-in for the QAForge API. */
const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const auth = new Headers(init?.headers).get('authorization');
  calls.push({
    method: init?.method ?? 'GET',
    url: url.pathname + url.search,
    auth,
    body: init?.body ? JSON.parse(String(init.body)) : null,
  });
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (auth === 'Bearer qaf_pat_revoked')
    return json(401, { message: 'Invalid or expired API token' });
  const p = url.pathname;
  if (p === '/v1/me')
    return json(200, {
      user: { id: 'u1', name: 'Lee Lead', email: 'lead@example.com' },
      organizations: [{ id: 'o1', name: 'Acme', slug: 'acme', role: 'QA_LEAD' }],
      token: { organizationId: 'o1', scope: auth?.includes('read') ? 'READ' : 'WRITE' },
    });
  if (p === '/v1/orgs/o1/projects')
    return json(200, [
      { id: PID, key: 'PAY', name: 'Payments', description: null, archivedAt: null },
    ]);
  if (p === `/v1/projects/${PID}/bugs` && init?.method === 'GET')
    return json(200, {
      total: 1,
      items: [
        {
          id: 'b1',
          ref: 'BUG-0007',
          title: 'Total is wrong',
          status: 'NEW',
          severity: 'CRITICAL',
          priority: 'HIGH',
          aiNotes: { secret: 'noise' },
        },
      ],
    });
  if (p === `/v1/projects/${PID}/bugs/by-ref/7`)
    return json(200, {
      id: 'b1',
      ref: 'BUG-0007',
      title: 'Total is wrong',
      status: 'NEW',
      testCases: [],
    });
  if (p === `/v1/projects/${PID}/bugs/b1/status`)
    return auth?.includes('read')
      ? json(403, { message: 'This API token is read-only' })
      : json(200, { id: 'b1', status: 'TRIAGED' });
  return json(404, { message: 'Not found' });
};

async function connect(token = 'qaf_pat_write') {
  const server = createServer({
    apiUrl: 'http://api.test',
    token,
    webUrl: 'https://qa.example.com',
    fetch: fakeFetch,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const textOf = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;

describe('MCP tools', () => {
  it('lists the QAForge tools with read/write hints', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'whoami',
        'list_projects',
        'search_test_cases',
        'get_test_run',
        'search_bugs',
        'create_bug',
        'set_bug_status',
        'get_release_readiness',
        'create_report',
        'get_report',
      ]),
    );
    expect(tools.find((t) => t.name === 'search_bugs')!.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === 'create_bug')!.annotations?.readOnlyHint).toBe(false);
    expect(client.getInstructions()).toMatch(/project, named by its key/);
  });

  it('resolves the project key, sends the token and trims noisy fields', async () => {
    const client = await connect();
    const r = await client.callTool({
      name: 'search_bugs',
      arguments: { project: 'pay', severity: ['CRITICAL', 'BLOCKER'], openOnly: true },
    });
    const data = JSON.parse(textOf(r));
    expect(data).toEqual({
      total: 1,
      items: [
        {
          ref: 'BUG-0007',
          title: 'Total is wrong',
          status: 'NEW',
          severity: 'CRITICAL',
          priority: 'HIGH',
        },
      ],
    });
    const call = calls.find((c) => c.url.startsWith(`/v1/projects/${PID}/bugs?`))!;
    expect(call.auth).toBe('Bearer qaf_pat_write');
    expect(call.url).toContain('severity=CRITICAL%2CBLOCKER');
    expect(call.url).toContain('openOnly=true');
  });

  it('adds links to the web app', async () => {
    const client = await connect();
    const data = JSON.parse(
      textOf(
        await client.callTool({ name: 'get_bug', arguments: { project: 'PAY', ref: 'bug-7' } }),
      ),
    );
    expect(data.url).toBe('https://qa.example.com/acme/p/PAY/bugs/BUG-0007');
  });

  it('returns errors the assistant can act on', async () => {
    const client = await connect();
    const unknown = await client.callTool({ name: 'search_bugs', arguments: { project: 'NOPE' } });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toBe('No project "NOPE". Projects: PAY');

    const badRef = await client.callTool({
      name: 'get_bug',
      arguments: { project: 'PAY', ref: 'TC-0001' },
    });
    expect(textOf(badRef)).toMatch(/not a valid BUG ref/);

    const ro = await connect('qaf_pat_read');
    const denied = await ro.callTool({
      name: 'set_bug_status',
      arguments: { project: 'PAY', ref: 'BUG-0007', status: 'TRIAGED' },
    });
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toMatch(/read-only.*READ token/);

    const revoked = await connect('qaf_pat_revoked');
    expect(textOf(await revoked.callTool({ name: 'whoami', arguments: {} }))).toMatch(
      /Create a new one/,
    );
  });

  it('validates arguments before calling QAForge', async () => {
    const client = await connect();
    const before = calls.length;
    const r = await client.callTool({
      name: 'set_bug_status',
      arguments: { project: 'PAY', ref: 'BUG-0007', status: 'DONE' },
    });
    expect(r.isError).toBe(true);
    expect(calls.length).toBe(before);
  });
});

describe('Streamable HTTP', () => {
  const http = createMcpHttpServer({ apiUrl: 'http://api.test', fetch: fakeFetch });
  let url = '';
  beforeAll(async () => {
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    http.close();
  });

  it('needs a token', async () => {
    const res = await fetch(`${url}/mcp`, {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/Bearer/);
    expect((await fetch(`${url}/mcp`)).status).toBe(405);
    expect((await fetch(`${url}/health`)).status).toBe(200);
  });

  it('serves tools as the token’s owner', async () => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
        requestInit: { headers: { authorization: 'Bearer qaf_pat_write' } },
      }),
    );
    const who = JSON.parse(textOf(await client.callTool({ name: 'whoami', arguments: {} })));
    expect(who).toEqual({
      user: { name: 'Lee Lead', email: 'lead@example.com' },
      organization: { id: 'o1', name: 'Acme', slug: 'acme', role: 'QA_LEAD' },
      tokenScope: 'WRITE',
    });
    await client.close();
  });
});
