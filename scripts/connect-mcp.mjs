import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { localMcpCommand } from '../packages/backend/src/local-mcp.ts';
import { createBackendClient } from '../packages/mcp/src/client.ts';
import { saveProfile, verifyProfile } from '../packages/mcp/src/profile.ts';
import { serverConfig, serverDir } from '../packages/shared/src/server-config.ts';
import { isSpaceSlug } from '../packages/shared/src/project-path.ts';
import { askHidden, closeQuestions } from './ask.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const usage = `pnpm mcp:connect <codex|claude|json> [--server NAME] [--port PORT] [--name MCP_NAME]
For a server with accounts add --account USER --space SLUG. Supply the password at the prompt or on stdin.
Port means the local backend WebSocket port, or the single HTTP port with accounts.`;

export function endpoint(accounts, override, config, env, runtime) {
  const port = Number(override ?? (accounts
    ? config.port ?? env.PORT ?? 4000
    : runtime?.backendWsPort ?? env.PORT_BACKEND_WS ?? 3001));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port.');
  return 'ws://127.0.0.1:' + port + (accounts ? '/trpc' : '');
}

async function issue(trpc, account, space, password, label) {
  await trpc.auth.login.mutate({ name: account, password });
  try {
    await trpc.phase.list.query({ space });
    return (await trpc.auth.issueToken.mutate({ label, spaces: [space] })).token;
  } finally {
    await trpc.auth.logout.mutate();
  }
}

function install(client, name, launch) {
  if (client === 'json') {
    console.log(JSON.stringify({ mcpServers: { [name]: launch } }, null, 2));
    return;
  }
  const claude = client === 'claude';
  const env = Object.entries(launch.env).flatMap(([key, value]) => [claude ? '-e' : '--env', key + '=' + value]);
  execFileSync(client, ['mcp', 'add', ...(claude ? ['--scope', 'user', name, ...env] : [...env, name]),
    '--', launch.command, ...launch.args], { stdio: 'inherit' });
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      server: { type: 'string' }, port: { type: 'string' }, name: { type: 'string', default: 'aimparency' },
      account: { type: 'string' }, space: { type: 'string' }, help: { type: 'boolean' },
    },
  });
  if (values.help) return console.log(usage);
  const [client] = positionals;
  const { name, account, space } = values;
  if (positionals.length !== 1 || !['codex', 'claude', 'json'].includes(client) || !/^[\w][\w-]*$/.test(name)) {
    throw new Error(usage);
  }
  const envFile = process.env.AIMPARENCY_ENV_FILE ?? path.join(root, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  if (values.server) process.env.AIMPARENCY_SERVER = values.server;
  const config = serverConfig();
  if (values.server && !existsSync(path.join(serverDir(), 'server.json'))) {
    throw new Error('Unknown server settings. Check --server or use --port alone.');
  }
  // An agent under another OS user may only know the single port and account.
  const accounts = config.login === 'accounts' || account !== undefined;
  if (accounts && (!account?.trim() || !space || !isSpaceSlug(space))) throw new Error(usage);
  if (!accounts && space !== undefined) {
    throw new Error('This server has no accounts. Check --server and server.json.');
  }
  const runtime = path.join(root, 'packages/frontend/public/runtime-config.json');
  const url = endpoint(accounts, values.port, config, process.env,
    !accounts && !values.port && existsSync(runtime) ? JSON.parse(readFileSync(runtime, 'utf8')) : undefined);
  const launch = localMcpCommand();
  launch.env = { BACKEND_WS_URL: url };
  const backend = createBackendClient(undefined, 2500, url);
  try {
    const { trpc } = backend;
    if ((await trpc.auth.me.query()).login !== (accounts ? 'accounts' : 'none')) throw new Error('Wrong server mode. Check --server and --port.');
    if (accounts) {
      console.error('Signing in at ' + url + ' for space ' + space + '.');
      const password = await askHidden('Aimparency password for ' + account + ':', process.stderr);
      const token = await issue(trpc, account.trim(), space, password, name);
      const profile = { account: account.trim(), space, token, url };
      const scoped = createBackendClient(token, 2500, url);
      try {
        await verifyProfile(scoped.trpc, profile);
        await scoped.trpc.phase.list.query({ space });
        const file = saveProfile(profile);
        launch.args.push('--profile', file);
        try {
          install(client, name, launch);
        } catch (error) {
          unlinkSync(file);
          throw error;
        }
      } catch (error) {
        await scoped.trpc.auth.logout.mutate().catch(() => {});
        throw error;
      } finally {
        await scoped.close();
      }
    } else {
      install(client, name, launch);
    }
    console.error('Verified ' + url + (space ? ' for ' + space : '') + '. Reconnect your MCP client to load the tools.');
  } finally {
    await backend.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('MCP setup failed:', error.message);
    process.exitCode = 1;
  }).finally(closeQuestions);
}
