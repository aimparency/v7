#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { projectChat } from "./tools/agent-chat.js";
import { createMcpServer } from "./factory.js";
import { createBackendClient } from "./client.js";
import { readProfile, verifyProfile } from "./profile.js";
import { spaceOfDirectory } from "./working-space.js";

// Leave time for discovery and a tool call within the Codex check's 8s budget.
const profile = process.argv[2] === "--profile" ? readProfile(process.argv[3]) : undefined;
const backend = createBackendClient(profile?.token ?? process.env.AIMPARENCY_TOKEN, 2000, profile?.url);

async function main() {
  // The client starts this server in its working directory: that repo's space
  // is the default, and calls name another space to work there.
  if (profile) await verifyProfile(backend.trpc, profile);
  const space = profile?.space ?? spaceOfDirectory(process.cwd());
  const server = createMcpServer(backend.trpc, space, profile ? undefined : projectChat(space));
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Aimparency MCP Server running on stdio");
}

// Cleanup handler to close WebSocket and exit gracefully
function cleanup() {
  backend.close();
  process.exit(0);
}

// Listen for stdin close (when the agent exits)
process.stdin.on('close', cleanup);

// Listen for termination signals
process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
