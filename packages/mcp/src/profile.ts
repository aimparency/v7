import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { BackendClient } from "./client.js";

const schema = z.object({
  url: z.string().regex(/^ws:\/\/127\.0\.0\.1:[0-9]+\/trpc$/),
  account: z.string().min(1),
  space: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  token: z.string().min(1),
});
type Profile = z.infer<typeof schema>;

export function saveProfile(profile: Profile, dir = join(homedir(), ".config", "aimparency", "mcp")) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, randomUUID() + ".json");
  writeFileSync(file, JSON.stringify(schema.parse(profile)), { flag: "wx", mode: 0o600 });
  return file;
}

export function readProfile(file?: string): Profile {
  try {
    if (file) {
      const stat = lstatSync(file);
      if (stat.isFile() && !(stat.mode & 0o077) && stat.uid === process.getuid?.()) {
        return schema.parse(JSON.parse(readFileSync(file, "utf8")));
      }
    }
  } catch {
    // Don't include parse errors containing credentials in client logs.
  }
  throw new Error("Missing or invalid private MCP profile. Run pnpm mcp:connect again.");
}

export async function verifyProfile(trpc: BackendClient, profile: Profile) {
  const info = await trpc.mcpAuth.tokenInfo.query();
  if (info?.account !== profile.account || info.spaces?.length !== 1 || info.spaces[0] !== profile.space) {
    throw new Error("Aimparency account or space no longer matches. Run pnpm mcp:connect again.");
  }
}
