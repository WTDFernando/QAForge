# QAForge MCP server

Lets AI assistants (Claude Code, Claude Desktop, IDEs and other MCP clients) work with QAForge
as you: search test cases, read test runs, file and move bugs, check release readiness and
build reports.

It is a thin layer over the QAForge REST API. Every call is made with **your personal API
token**, so your role, project access and the token's scope (READ or WRITE) apply exactly as
they do in the app. The server stores nothing and calls no AI model itself.

## Tools

| Tool | What it does | Token |
|---|---|---|
| `whoami` | User, organization and token scope | READ |
| `list_projects` | Projects and their keys | READ |
| `search_test_cases`, `get_test_case` | Find and read test cases | READ |
| `create_test_case` | Add a draft test case | WRITE |
| `list_test_runs`, `get_test_run` | Runs, result counts, failed and blocked cases | READ |
| `search_bugs`, `get_bug` | Find and read bugs | READ |
| `create_bug`, `set_bug_status` | File a bug, move it through the workflow | WRITE |
| `list_releases`, `get_release_readiness` | Readiness score, quality gates, approvals | READ |
| `create_report`, `get_report` | Build a report and read its numbers | WRITE / READ |

Tools take a project key (`PAY`) and item refs (`TC-0012`, `RUN-0003`, `BUG-0007`, `REL-0001`).

## Connect

1. In QAForge, open **Settings → API & webhooks** and create a token (`qaf_pat_…`).
2. Pick one of these.

**Over HTTP** (the web app forwards `/mcp` to this server):

```bash
claude mcp add --transport http qaforge http://localhost:3000/mcp --header "Authorization: Bearer qaf_pat_..."
```

**Over stdio** (for clients that only start local programs). Build once with `pnpm build`, then
configure the client to run:

```json
{
  "mcpServers": {
    "qaforge": {
      "command": "node",
      "args": ["/path/to/qaforge/apps/mcp/dist/stdio.js"],
      "env": { "QAFORGE_TOKEN": "qaf_pat_...", "QAFORGE_API_URL": "http://localhost:4000" }
    }
  }
}
```

## Run

```bash
pnpm --filter @qaforge/mcp dev     # HTTP on :4100 with reload (also started by `pnpm dev`)
pnpm --filter @qaforge/mcp start   # HTTP, built
```

| Variable | Default | |
|---|---|---|
| `QAFORGE_API_URL` | `API_URL`, else `http://localhost:4000` | Where the QAForge API is |
| `QAFORGE_WEB_URL` | `WEB_URL` | Adds links to items in tool results |
| `MCP_PORT` | `4100` | HTTP port |
| `QAFORGE_TOKEN` | — | stdio only: the token to act as |

The HTTP server is stateless: each POST to `/mcp` is handled by a fresh server for the token in
its `Authorization` header, so one deployment serves every user and can be scaled out freely.

## Tests

`pnpm --filter @qaforge/mcp test` (stubbed API) and `apps/api/src/mcp.e2e.test.ts` (the real API).
