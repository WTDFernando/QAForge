/**
 * QAForge MCP server over Streamable HTTP (stateless): POST /mcp with
 * "Authorization: Bearer qaf_pat_…". Each request gets its own server acting as that token,
 * so one deployment serves every user and nothing is kept between requests.
 *   QAFORGE_API_URL (default http://localhost:4000), QAFORGE_WEB_URL, MCP_PORT (default 4100)
 */
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer } from './server';

const MAX_BODY = 1024 * 1024;

function readBody(req: IncomingMessage) {
  return new Promise<unknown>((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined);
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function rpcError(
  res: ServerResponse,
  status: number,
  message: string,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

export interface HttpOptions {
  apiUrl: string;
  webUrl?: string;
  fetch?: typeof fetch;
}

export function createMcpHttpServer(opts: HttpOptions) {
  return createHttpServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      if (path === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
        return;
      }
      if (path !== '/mcp') return rpcError(res, 404, 'Not found. The MCP endpoint is /mcp');
      // Stateless: no sessions to resume or stream to, so only POST is served.
      if (req.method !== 'POST') return rpcError(res, 405, 'Method not allowed', { allow: 'POST' });
      const auth = req.headers.authorization ?? '';
      const token = /^Bearer\s+(qaf_pat_\S+)$/i.exec(auth)?.[1];
      if (!token)
        return rpcError(
          res,
          401,
          'Send a QAForge personal API token: Authorization: Bearer qaf_pat_…',
          {
            'www-authenticate': 'Bearer realm="qaforge"',
          },
        );
      let body: unknown;
      try {
        body = await readBody(req);
      } catch (e) {
        return rpcError(res, (e as { status?: number }).status ?? 400, (e as Error).message);
      }
      const server = createServer({ ...opts, token });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    })().catch((e: unknown) => {
      console.error(e);
      if (!res.headersSent) rpcError(res, 500, 'Internal error');
    });
  });
}

if (require.main === module) {
  const port = Number(process.env.MCP_PORT ?? 4100);
  createMcpHttpServer({
    apiUrl: process.env.QAFORGE_API_URL ?? process.env.API_URL ?? 'http://localhost:4000',
    webUrl: process.env.QAFORGE_WEB_URL ?? process.env.WEB_URL,
  }).listen(port, () => console.log(`QAForge MCP server on http://localhost:${port}/mcp`));
}
