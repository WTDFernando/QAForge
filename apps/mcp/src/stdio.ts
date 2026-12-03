#!/usr/bin/env node
/**
 * QAForge MCP server over stdio, for desktop assistants (Claude Desktop, Claude Code, IDEs).
 *   QAFORGE_TOKEN    personal API token (qaf_pat_…), required
 *   QAFORGE_API_URL  QAForge API address, default http://localhost:4000
 *   QAFORGE_WEB_URL  optional, adds links to items
 * Logs go to stderr: stdout carries the protocol.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server';

async function main() {
  const token = process.env.QAFORGE_TOKEN?.trim();
  if (!token) {
    console.error('Set QAFORGE_TOKEN to a QAForge personal API token (Settings → API & webhooks).');
    process.exit(1);
  }
  const server = createServer({
    apiUrl: process.env.QAFORGE_API_URL ?? 'http://localhost:4000',
    webUrl: process.env.QAFORGE_WEB_URL,
    token,
  });
  await server.connect(new StdioServerTransport());
  console.error('QAForge MCP server ready on stdio');
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
