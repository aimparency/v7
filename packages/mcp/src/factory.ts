import type { ToolDefinition } from "./tools/types.js";
import { SPACE_DIRECTION } from "./constants.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { registerResources } from "./resources.js";
import { registerTools } from "./tools/index.js";
import { registerPrompts } from "./prompts.js";
import type { BackendClient } from "./client.js";

/** `space`: the one space this session is for (its tools then need no projectPath). */
export function createMcpServer(trpc: BackendClient, space?: string, chat?: ToolDefinition) {
  const server = new Server(
    {
      name: "aimparency",
      version: "1.0.0",
    },
    {
      instructions: `${SPACE_DIRECTION} Idea and phase IDs accept unique UUID prefixes. Use get_idea_tree or get_phase_tree for compact navigation.`,
      capabilities: {
        resources: {},
        tools: {},
        prompts: {},
      },
    }
  );

  // Register handlers
  registerResources(server, trpc);
  registerTools(server, trpc, space, chat);
  registerPrompts(server, trpc);
  
  return server;
}
