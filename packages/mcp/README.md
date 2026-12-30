# Aimparency MCP Server

Model Context Protocol (MCP) server for Aimparency. It lets external LLM tooling interact with ideas, phases, project metadata, and hypotheses and their reflections through the local Aimparency backend.

## Headless setup

Run one of these commands in the Aimparency checkout on the same machine as the running backend, as the OS user who runs the agent. This needs the checkout’s dependencies (`pnpm install`). It does not start or restart Aimparency.

```sh
pnpm mcp:connect codex
pnpm mcp:connect claude
pnpm -s mcp:connect json
```

Codex and Claude Code get a user-level stdio entry named `aimparency`. Use `--name garden` to keep an existing entry and its approvals. The JSON command prints an `mcpServers` configuration on stdout for other clients. Restart or reconnect the client after setup.

- **Local mode** uses the backend WebSocket port from the running checkout’s runtime configuration, then `PORT_BACKEND_WS` or 3001. Override it with `--port 3002`. Start the agent in a project with a `.bowman` directory or pass an absolute path as `space` in tool calls.
- **Account mode** uses the server’s single HTTP port and `/trpc`. Use the same `--server` as the launcher, or omit it for the default server. If another OS user runs the server, supply its port directly. Both modes require a loopback listener.

```sh
pnpm mcp:connect codex --server community --account alex --space garden
pnpm mcp:connect claude --port 4000 --account alex --space garden
```

Enter the account password at the hidden prompt or supply one line on stdin from a password manager. The command signs in, requests a token scoped to the chosen slug and logs out the temporary session. It checks the token and reads the space’s phases before installing. The token grants the account’s existing space permissions. Public reads remain available elsewhere.

The MCP entry refers to a private file under `~/.config/aimparency/mcp/` (mode 0600). Keep it private and use trusted clients. The token stays out of command arguments and JSON output. Each successful account setup issues a new token. Revoke unused logins in the account’s token list. A client with a profile defaults to its configured slug from any working directory.

## Compact navigation

In a session bound to a space, omit `space`. Otherwise pass an absolute project path or server space name.
Use displayed ID prefixes directly in subsequent calls.

| Call | Result |
| --- | --- |
| `get_phase_tree({"query":"Januar"})` | Matching phase names with their ancestor paths |
| `get_phase_tree({"phaseId":"507e51d3","includeIdeas":true})` | Subtree with committed idea titles |
| `get_idea_tree({"depth":2})` | Root ideas and their children, with ID, state and title |
| `get_idea_tree({"ideaId":"a12bc345","query":"layout"})` | Matching paths within one idea subtree |
| `list_ideas({"status":"open","compact":true,"limit":20})` | Filtered ID, state and title rows |

Trees show three levels by default, counting the starting node. A case-insensitive
title substring query searches all levels unless you set `depth`. A depth limit
collapses deeper paths. `maxLines` defaults to 1000 and includes any truncation
notice. `[n]` counts direct phase commitments, `(+n)` counts hidden children,
and `↩` points to a previously expanded idea. Use `get_idea` for full details.
The default list tools still return JSON.

## Architecture

The MCP server acts as a **tRPC client** to the existing Aimparency backend:

```
LLM (Claude) → MCP Server (stdio) → tRPC Client → Backend Server (WS) → Files
```

This architecture allows:
- Clean separation of concerns
- Future-ready for tRPC subscriptions (live updates across web + MCP clients)
- Single source of truth (all mutations go through backend)
- Backend doesn't need to understand MCP protocol

## Prerequisites

1. Aimparency backend running locally
2. Node.js 20+ installed
3. Workspace dependencies installed with `pnpm install`

By default the MCP server connects to the local backend on `ws://localhost:3001`. If you run Aimparency on different ports, set the relevant environment variables before launching the MCP server.

## Installation

### For Codex with a local Aimparency checkout

In Aimparency's **Connect an agent** dialog, select **Codex** and run the
command it shows. For the default backend address the command is:

```bash
codex mcp add aimparency -- /absolute/path/to/aimparency/v7/packages/mcp/node_modules/.bin/tsx /absolute/path/to/aimparency/v7/packages/mcp/src/index.ts
```

If Aimparency is already configured, update its `command` and `args` in
`~/.codex/config.toml` to preserve your per-tool approvals. Remove `cwd` if it
pins every session to the Aimparency checkout. From the project where you'll
use the tools, run `codex mcp get aimparency --json` to check the effective
entry there. A trusted project's `.codex/config.toml` can override the global
entry. Use `BACKEND_WS_URL` in the MCP entry's `env` if the dialog shows one
for your backend.

Plain `pnpm dev` runs the backend that these tools call. Codex starts the
stdio MCP process itself. Restart Codex after changing its configuration or
after pulling changes to the MCP tool schemas, then resume your thread.

After changing the MCP configuration or tool schemas, verify the configured
launch and two read-only calls against an existing space. Run this from the
Aimparency checkout:

```bash
pnpm --filter mcp check:codex /absolute/path/to/your/project
```

If the check reports a schema without `space`, look for an old
`packages/mcp/build/index.js` entry in the project or global Codex config. If
the check passes while an open thread still asks for `graph`, restart that
Codex client to load the updated tools.

### For Claude Code

Build the package first:

```bash
pnpm --filter mcp build
```

Then add this MCP server to your Claude Code configuration:

```json
{
  "mcpServers": {
    "aimparency": {
      "command": "node",
      "args": [
        "/absolute/path/to/aimparency/v7/packages/mcp/build/index.js"
      ]
    }
  }
}
```

Use an absolute path, not a relative one.

### For Claude for Desktop

Add the same command entry to your Claude Desktop configuration:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\\Claude\\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "aimparency": {
      "command": "node",
      "args": [
        "/absolute/path/to/aimparency/v7/packages/mcp/build/index.js"
      ]
    }
  }
}
```

Restart Claude after updating the configuration.

### A server with accounts

An Aimparency server for other people (see the root README, "Hosting It for a
Group") serves this MCP over SSE at `https://<host>/mcp/sse`. Without a token it
can only read. "MCP" in the UI's account corner makes a link with `?token=…`
that acts as that account, on all its spaces or only on chosen ones; a client
that sends headers may pass the token as `Authorization: Bearer <token>`
instead. There `space` is the slug of a space (the last part of
`https://<host>/spaces/<slug>`), never a path. A space's own address,
`https://<host>/spaces/<slug>/mcp/sse`, serves a session for that one space: its
tools need no `space`.

```bash
claude mcp add --transport sse aimparency "https://<host>/mcp/sse?token=<token>"
```

Where the server names its public address (`publicUrl` in `server.json`), a
client can log in by itself instead of carrying a token in its address:
`https://<host>/mcp/login/sse` answers a client without a login with where to
get one (OAuth 2.1 with PKCE and dynamic client registration). The client
opens the server's page, the person approves it there for all their spaces or
chosen ones, and it comes back with a token for exactly that.

```bash
claude mcp add --transport sse aimparency "https://<host>/mcp/login/sse"
```

## Choosing `space`

Over stdio, `space` defaults to the space of the directory the client started
the server in (the nearest `.bowman` upwards, within that repository). Name a
space only to work on another one. The tools suggest a direction without
enforcing it: an agent may descend into spaces that contribute to its own (its
linked repos), but not rise into spaces its own contributes to.

Aimparency stores project state inside a `.bowman` directory, but MCP calls can usually use either of these absolute paths:

- the repo or workspace root, for example `/home/user/my-project`
- the explicit Aimparency directory, for example `/home/user/my-project/.bowman`

The backend normalizes repo-root paths to the matching `.bowman` directory.

## Usage

### Resources (Read-Only Context)

Resources let the LLM read current state without calling functions. All resources require `?space=/path/to/project` query parameter.

**Ideas:**
- `idea://<uuid>?space=/path` - Single idea details
- `idea://<uuid>/incoming?space=/path` - Ideas this idea depends on
- `idea://<uuid>/outgoing?space=/path` - Ideas that depend on this idea
- `ideas://all?space=/path` - All ideas list

**Phases:**
- `phase://<uuid>?space=/path` - Single phase details
- `phase://<uuid>/ideas?space=/path` - Ideas committed to phase
- `phases://all?space=/path` - All phases
- `phases://<parent-uuid>/children?space=/path` - Child phases

**Project:**
- `project://meta?space=/path` - Project metadata (name, color)

**Example:**
```
Read ideas://all?space=/home/user/my-project to see all ideas
```

### Tools (Actions)

Tools allow the LLM to modify state. All tools take `space`.

**Idea Operations:**
- `create-idea` - Create new idea with text, status, relationships
- `update-idea` - Update idea text, status (its comment holds the evidence), or relationships; a parent link carries a hypothesis and, once the child is settled, a reflection on it
- `delete-idea` - Delete idea (removes from all phases)

**Phase Operations:**
- `create-phase` - Create new phase with name, dates, parent
- `update-phase` - Update phase properties
- `delete-phase` - Delete phase (uncommits ideas, doesn't delete them)

**Relationship Operations:**
- `commit-idea-to-phase` - Add idea to phase commitments
- `remove-idea-from-phase` - Remove idea from phase

**Visitors' notes (servers with accounts):**
- `list_notes` - Notes visitors left on one idea; untrusted text, marked as such

**Project Operations:**
- `update-project-meta` - Update project name and color

**Examples:**
```javascript
// Create a new idea
create-idea({
  space: "/home/user/my-project",
  text: "Implement user authentication",
  status: { state: "open", comment: "" }
})

// Settle it: evidence in the status comment, a reflection on the parent's hypothesis
update-idea({
  space: "/home/user/my-project",
  ideaId: "some-uuid",
  status: { state: "implemented", comment: "JWT with refresh tokens deployed; auth tests pass" },
  addSupportedIdeas: [{ ideaId: "parent-uuid", reflection: "Held: login no longer blocks the beta" }]
})
```

### Prompts (LLM Workflows)

Prompts are pre-built workflows that guide the LLM through complex tasks:

**Available Prompts:**
- `dream` - Simulate possible futures, find distant synergies and tensions, optionally research reality, and return falsifiable hypotheses plus reversible experiments
- `breakdown` - Break an idea into smaller sub-ideas with dependencies
- `analyze-dependencies` - Analyze idea relationships and suggest improvements
- `plan-phase` - Help plan which ideas to commit to a phase
- `review-progress` - Review phase progress and suggest next actions
- `hypothesis-test` - Structure an idea as a testable hypothesis

**Example usage with Claude:**
```
Use the "breakdown" prompt with ideaId=<uuid> and space=/path/to/project
```

## Workflow Example: Indefinite Goal-Driven Work

The MCP server is designed to support LLMs working indefinitely on goals:

1. **Start with a big goal:**
   ```
   Create an idea for "Build recommendation engine"
   ```

2. **Break it down:**
   ```
   Use the breakdown prompt to split into sub-ideas
   ```

3. **Analyze dependencies:**
   ```
   Use analyze-dependencies to understand what can be worked on now
   ```

4. **Plan a phase:**
   ```
   Create a phase for "Week 1" and use plan-phase prompt to commit ideas
   ```

5. **Work and test:**
   ```
   Use hypothesis-test prompt to structure ideas as testable hypotheses
   Update idea statuses as work progresses
   ```

6. **Review and iterate:**
   ```
   Use review-progress prompt to assess phase completion
   Break down blocked ideas further if needed
   Repeat cycle
   ```

## Development

### Building

```bash
pnpm --filter mcp build
```

This bundles the server with tsdown into `packages/mcp/build` (executable `build/index.js`).

### Development Mode

No build is needed while developing: run the server from source through the
checkout's own tsx, named by its absolute path. A bare `tsx` (or
`node --import tsx`) is resolved from the client's working directory, so it
fails with ENOENT in every other repo. Without accounts, "Connect an agent" in
the UI header shows this command for your checkout:

```bash
claude mcp add --scope user aimparency -- /absolute/path/to/aimparency/v7/packages/mcp/node_modules/.bin/tsx /absolute/path/to/aimparency/v7/packages/mcp/src/index.ts
```

This repo's `.mcp.json` uses `node --import tsx` with `"cwd"` set to the checkout, which works for the same reason.

The MCP client loads the code when it connects, so reconnect it (e.g. `/mcp` in
Claude Code) to pick up changes. `pnpm --filter mcp dev` runs a restarting stdio server for manual testing.

### Testing

1. Start Aimparency locally, usually from the repo root:
   ```bash
   pnpm dev
   ```

2. Configure and restart your MCP client (Claude Code or Claude for Desktop)

3. Try commands like:
   - "List all ideas in /path/to/my-project"
   - "Create a new idea for implementing authentication"
   - "Break down idea <uuid> into sub-ideas"

## Troubleshooting

### MCP server not showing up

1. Check that the path in config is absolute and correct
2. Verify the build output exists: `ls packages/mcp/build/index.js`
3. Rebuild the package: `pnpm --filter mcp build`
4. Restart your MCP client completely

### Tool calls failing

1. **Check backend is running:** `pnpm dev` or `pnpm start` from the repo root
2. **Check logs:** Backend logs will show tRPC errors
3. **Verify space:** Must be an absolute path to a repo/workspace root or its `.bowman` directory
4. **Verify UUIDs:** All idea/phase IDs must exist

### Resource reads failing

Common issue: Missing `space` query parameter

**Wrong:**
```
idea://some-uuid
```

**Correct:**
```
idea://some-uuid?space=/absolute/path/to/project
```

### Connection errors

Error: `Failed to connect to backend`
- Backend not running on the expected local websocket port
- Start Aimparency locally: `pnpm dev` or `pnpm start`
- If you changed backend ports, launch the MCP server with matching environment variables

## Future Enhancements

- **tRPC Subscriptions:** Real-time updates when web UI or other clients modify data
- **Multiple Backend Support:** Connect to different backend instances
- **Batch Operations:** Bulk create/update ideas for efficiency
- **Search/Filter:** Advanced resource queries with filters

## License

ISC
