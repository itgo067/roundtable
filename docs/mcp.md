# Remote MCP servers

Roundtable can call tools from remote [Model Context Protocol](https://modelcontextprotocol.io)
servers. Each user connects their own servers; nothing is shared between users.
Only remote servers are supported (Streamable HTTP, with SSE fallback). There
is no stdio transport: the API never spawns processes for MCP.

## Connect a server

Services in the connectors directory, and any server that implements MCP OAuth,
connect without a token: Settings > Connectors > Connect (or Add by URL). The
OAuth flow, token storage, refresh and revocation are in [connectors.md](connectors.md).
For servers that use a static token:

1. Settings > Connectors > Custom connector > Add connector.
2. Enter a name and the server URL (https). Optionally choose an auth type:
   bearer token, or a custom header (name + value). The secret is encrypted at
   rest with `@chat/crypto` (AES-256-GCM) and only a masked form is returned to the UI.
   A stored secret is only ever sent to the host it was given for: moving a
   connector to another origin, or testing another address, needs the secret
   again. For OAuth, the server's protected-resource metadata must describe
   that same server (RFC 9728 §3.3), otherwise the connection is refused.
3. Press Test connection. This lists the server's tools.
4. Enable or disable each tool. Only enabled tools are offered to the model.
   For tools that can modify data, choose Ask every time (default) or Always allow.

Tools reach the model as `mcp__<server>__<tool>` (single-chat mode, through the
tool registry, see `docs/agent-tools.md`) and render with the MCP tool card.

## Approval policy

Every enabled tool is offered to the model. What happens when it calls one:

- Read-only tools (the server declares `readOnlyHint: true`) and tools you set to
  **Always allow** in Settings > Connectors run directly.
- Any other tool (it may write, send or delete) is set to **Ask every time** by
  default. The server does not run it: the chat stream shows a card with the tool,
  the server and a summary of the arguments, with **Allow** / **Deny** buttons.
  - Allow: the call runs and its result goes back to the model, which continues.
  - Deny: the model receives "The user denied this action" and continues.
  - No answer within 5 minutes, or the generation is stopped: treated as denied.

Approval prompts exist only in single-chat mode with a live stream (the streaming
chat route). In the non-streaming `POST /chat` path, Council, Mixin and the unattended
daily briefing there is no card to answer, so approval-gated tools are not offered
(the briefing offers only read-only MCP tools; see Security model). In Council and Mixin there is no
card to answer, so tools that need approval are not offered there (read-only and
Always-allow tools still are).

### How it works

The AI SDK 7 `toolApproval` / `tool-approval-request` mechanism ends the turn and
resumes it from a second request carrying a `tool-approval-response`. Roundtable
streams one long-lived turn through its own SSE hub, so it does not use that
protocol. Instead the tool's `execute` registers a pending approval
(`apps/api/src/lib/mcp/approvals.ts`), publishes a `tool.event` named
`approval.request` (`callId`, `server`, `tool`, `argsSummary`, `conversationId`)
and waits. The web card posts the decision to `POST /mcp/approvals/:callId` with
`{ approved, conversationId }`; an `approval.resolved` event updates the card.

- The pending store is an in-memory, per-process map (no Redis): the waiting turn
  and the deciding request must hit the same API process (single instance or
  sticky routing). With several replicas and no stickiness the decision can 404,
  which fails safe (the call expires as denied).
- The endpoint requires authentication and matches user id + conversation id +
  call id. Unknown, expired, already-decided or another user's ids all answer 404.
  A decision is single use. At most 20 approvals can be pending per user.
- The tool guard's timeout for MCP tools covers approval wait + connect + tool
  call (`mcpModule.timeoutMs`), so the call is never reported to the model as
  timed out while the user can still decide. The per-call abort signal also settles
  the approval as denied (`approval.resolved` closes the card) and a call that was
  settled is never executed.
- The card shows the full arguments (pretty JSON, scrollable, monospace), never a
  truncated summary. Arguments over 20,000 characters are refused with an error
  instead of being sent for approval.
- If the API restarts while a call waits, the turn is lost with it and nothing runs.

## Security model

- SSRF guard (`packages/sdk` network-guard, reused by `apps/api/src/lib/mcp/guarded-fetch.ts`):
  blocks private, loopback, link-local, cloud metadata and IPv4-mapped IPv6
  addresses, plus non-https URLs. The hostname is resolved and the resulting IP
  is re-checked on every connection (defence against DNS rebinding). Redirects are re-validated.
- `MCP_ALLOW_PRIVATE_NETWORKS=true` disables the guard for self-hosting on a LAN. Never set it on a shared instance.
- Tool output is untrusted data: it is size-capped, wrapped as a tool result and
  never treated as instructions. A server can still try prompt injection through
  its output; keep tools you do not trust disabled.
- Unattended runs (daily briefing) can only use read-only MCP tools, and the
  registry disables every module flagged `writes` (calendar creation, reminders,
  notes, `create_file`) there.
- Response bodies are byte-capped (`MCP_MAX_RESPONSE_BYTES`, default 5 MB): the
  guarded fetch wraps every body (streamable HTTP and SSE, counted cumulatively
  per response) and errors the stream once it is exceeded; a declared
  Content-Length over the cap is refused up front. Tools whose serialized
  `inputSchema` is over 32 KB are skipped, and one server's cached tools are
  limited to 1 MB in total.
- Per-call and connect timeouts; errors are returned to the model as tool results.
- Every query is scoped by the authenticated user id; per-user server and tool caps apply.

## Environment variables

See `.env.example`: `MCP_ALLOW_PRIVATE_NETWORKS`, `MCP_CONNECT_TIMEOUT_MS`,
`MCP_TOOL_TIMEOUT_MS`, `MCP_MAX_OUTPUT_CHARS`, `MCP_MAX_RESPONSE_BYTES`, `MCP_MAX_SERVERS_PER_USER`,
`MCP_MAX_TOOLS_PER_SERVER`, `MCP_MAX_TOOLS_PER_TURN`.

## Known gaps

- No OAuth flow for MCP servers (static bearer/header only), no resources/prompts, no stdio.
- Approval state is in-memory (see above); no approval prompt in Council/Mixin.
