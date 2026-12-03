import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from '@qaforge/mcp';
import { addMember, bootTestApp, createOrg, signUp, type TestUser } from './test/helpers';

// The MCP server against the real API: tokens, permissions and data all come from QAForge.
let app: INestApplication;
let apiUrl = '';
let lead: TestUser;
let writeToken: string;
let readToken: string;

beforeAll(async () => {
  app = await bootTestApp();
  app.useLogger(false);
  await app.listen(0, '127.0.0.1');
  apiUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  lead = await signUp(app, 'MCP Lead');
  const orgId = (await createOrg(lead)).id;
  await lead
    .agent('post', `/v1/orgs/${orgId}/projects`)
    .send({ name: 'Payments', key: 'PAY' })
    .expect(201);
  // A second organization the tokens must not see.
  const other = await signUp(app, 'Other');
  const otherOrg = (await createOrg(other)).id;
  await addMember(other, otherOrg, lead, 'QA_LEAD');
  writeToken = (
    await lead
      .agent('post', `/v1/orgs/${orgId}/api-tokens`)
      .send({ name: 'MCP', scope: 'WRITE' })
      .expect(201)
  ).body.token;
  readToken = (
    await lead
      .agent('post', `/v1/orgs/${orgId}/api-tokens`)
      .send({ name: 'MCP read', scope: 'READ' })
      .expect(201)
  ).body.token;
});
afterAll(async () => {
  await app.close();
});

async function connect(token: string) {
  const server = createServer({ apiUrl, token });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'e2e', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    async call(name: string, args: Record<string, unknown> = {}) {
      const r = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { text: string }[];
      };
      const text = r.content[0]!.text;
      return { isError: !!r.isError, text, data: r.isError ? null : JSON.parse(text) };
    },
  };
}

describe('MCP server against QAForge', () => {
  it('acts as the token’s owner in the token’s organization only', async () => {
    const mcp = await connect(writeToken);
    const who = await mcp.call('whoami');
    expect(who.data).toMatchObject({
      user: { name: 'MCP Lead' },
      tokenScope: 'WRITE',
      organization: { role: 'OWNER' },
    });
    expect((await mcp.call('list_projects')).data).toEqual([
      { key: 'PAY', name: 'Payments', description: null, archivedAt: null },
    ]);
  });

  it('writes and reads test cases and bugs', async () => {
    const mcp = await connect(writeToken);
    const tc = await mcp.call('create_test_case', {
      project: 'PAY',
      title: 'Pay with a saved card',
      steps: [{ action: 'Open checkout', expected: 'Saved cards are listed' }],
      priority: 'HIGH',
    });
    expect(tc.data).toMatchObject({ ref: 'TC-0001', status: 'DRAFT', priority: 'HIGH' });
    expect(
      (await mcp.call('search_test_cases', { project: 'PAY', query: 'saved card' })).data.items[0],
    ).toMatchObject({ ref: 'TC-0001' });
    expect(
      (await mcp.call('get_test_case', { project: 'PAY', ref: 'TC-0001' })).data.steps[0],
    ).toMatchObject({ action: 'Open checkout' });

    const bug = await mcp.call('create_bug', {
      project: 'PAY',
      title: 'Saved card is charged twice',
      stepsToReproduce: ['Pay with a saved card', 'Look at the statement'],
      severity: 'CRITICAL',
      testCaseRefs: ['TC-0001'],
    });
    expect(bug.data).toMatchObject({ ref: 'BUG-0001', status: 'NEW', severity: 'CRITICAL' });
    const full = await mcp.call('get_bug', { project: 'PAY', ref: 'BUG-0001' });
    expect(full.data.testCases).toEqual([{ ref: 'TC-0001', title: 'Pay with a saved card' }]);
    expect(full.data.stepsToReproduce).toHaveLength(2);

    expect(
      (await mcp.call('set_bug_status', { project: 'PAY', ref: 'BUG-0001', status: 'TRIAGED' }))
        .data,
    ).toEqual({ ref: 'BUG-0001', from: 'NEW', to: 'TRIAGED' });
    // The workflow still applies.
    const skip = await mcp.call('set_bug_status', {
      project: 'PAY',
      ref: 'BUG-0001',
      status: 'READY_FOR_RETEST',
    });
    expect(skip.isError).toBe(true);
    const open = await mcp.call('search_bugs', {
      project: 'PAY',
      openOnly: true,
      severity: ['CRITICAL'],
    });
    expect(open.data.items.map((b: { ref: string }) => b.ref)).toEqual(['BUG-0001']);
  });

  it('a READ token can look but not change anything', async () => {
    const mcp = await connect(readToken);
    expect((await mcp.call('search_bugs', { project: 'PAY' })).data.total).toBe(1);
    const denied = await mcp.call('create_bug', { project: 'PAY', title: 'Nope' });
    expect(denied.isError).toBe(true);
    expect(denied.text).toMatch(/READ token/);
  });

  it('reports a revoked token plainly', async () => {
    const mcp = await connect('qaf_pat_not_a_real_token_000000000000');
    const r = await mcp.call('list_projects');
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/expired or revoked/);
  });

  it('release readiness and reports', async () => {
    const mcp = await connect(writeToken);
    expect((await mcp.call('list_releases', { project: 'PAY' })).data).toEqual([]);
    const missing = await mcp.call('get_release_readiness', { project: 'PAY', ref: 'REL-0009' });
    expect(missing.isError).toBe(true);
    const report = await mcp.call('create_report', { project: 'PAY', type: 'BUG_SUMMARY' });
    expect(report.data).toMatchObject({ type: 'BUG_SUMMARY', status: 'QUEUED' });
    expect(
      (await mcp.call('get_report', { project: 'PAY', id: report.data.id })).data,
    ).toMatchObject({ id: report.data.id, kpis: null });
  });
});
