import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const timeout = 8_000;
const reads = [
  ['list_phases', {}],
  ['search_ideas', { query: '', limit: 1 }],
];

async function check(space) {
  if (!existsSync(path.join(space, '.bowman', 'meta.json'))) {
    throw new Error(`Use the root of an existing Aimparency space. No .bowman/meta.json at ${space}`);
  }

  const { transport: launch, enabled } = JSON.parse(execFileSync('codex', ['mcp', 'get', 'aimparency', '--json'], {
    cwd: space,
    encoding: 'utf8',
    timeout,
  }));
  if (!enabled || launch?.type !== 'stdio') {
    throw new Error('Enable the local Aimparency stdio server in Codex first.');
  }

  const env = {};
  for (const variable of launch.env_vars ?? []) {
    if (typeof variable !== 'string' && variable.source === 'remote') continue;
    const name = typeof variable === 'string' ? variable : variable.name;
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }

  const transport = new StdioClientTransport({
    command: launch.command,
    args: launch.args,
    cwd: launch.cwd ?? space,
    env: { ...env, ...launch.env },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'aimparency-codex-check', version: '1.0.0' });
  try {
    await client.connect(transport, { timeout });
    const { tools } = await client.listTools(undefined, { timeout });
    for (const [name, args] of reads) {
      const tool = tools.find(candidate => candidate.name === name);
      if (!tool?.inputSchema.properties?.space) {
        throw new Error(`${name} does not advertise "space". Check the effective Codex MCP entry, point it at the current Aimparency source, then restart Codex.`);
      }
      const result = await client.callTool({ name, arguments: { ...args, space } }, undefined, { timeout });
      if (result.isError) {
        const detail = result.content?.find(item => item.type === 'text')?.text;
        throw new Error(detail ?? `${name} returned a tool error`);
      }
      console.log(`${name} OK for ${space}`);
    }
  } finally {
    await transport.close();
  }
}

try {
  const [target] = process.argv.slice(2);
  if (!target) throw new Error('Usage: pnpm --filter mcp check:codex /path/to/space');
  await check(path.resolve(process.env.INIT_CWD ?? process.cwd(), target));
} catch (error) {
  console.error(`Aimparency MCP check failed: ${error.message}`);
  process.exitCode = 1;
}
