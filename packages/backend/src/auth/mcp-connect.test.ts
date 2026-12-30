import { test } from 'vitest';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyWSSHandler } from '@trpc/server/adapters/ws';
import { WebSocketServer } from 'ws';
import { updateServerConfig } from 'shared/server-config';
import { appRouter } from '../server';
import { createContext } from '../trpc';
import { clearIndices } from '../search';
import { listSpaces } from '../spaces/registry';
import * as accounts from './accounts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

test('terminal MCP setup authenticates, limits the token to one space and discards the password login', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'aim-mcp-connect-'));
  const original = process.env.AIMPARENCY_SERVER_DIR;
  process.env.AIMPARENCY_SERVER_DIR = home;
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/trpc' });
  applyWSSHandler({ wss, router: appRouter, createContext });
  try {
    await once(wss, 'listening');
    const address = wss.address();
    assert(address && typeof address !== 'string');
    updateServerConfig({ login: 'accounts', port: address.port });
    const password = 'example password';
    await accounts.createAccount('ana', password);
    const owner = appRouter.createCaller({ session: { token: (await accounts.login('ana', password))! } });
    const first = (await owner.spaces.create({ name: 'First' })).slug;
    const second = (await owner.spaces.create({ name: 'Second' })).slug;
    const connect = async (space: string) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/connect-mcp.mjs',
        'json', '--account', 'ana', '--space', space], {
        cwd: root, env: { ...process.env, HOME: home, AIMPARENCY_ENV_FILE: path.join(home, '.env') },
        timeout: 10000,
      });
      let out = '', err = '';
      child.stdout.on('data', chunk => out += chunk);
      child.stderr.on('data', chunk => err += chunk);
      child.stdin.end(password + '\n');
      const [code] = await once(child, 'close');
      assert(!out.includes(password) && !err.includes(password));
      return { code, out, err };
    };
    const bad = await connect('missing');
    assert.equal(bad.code, 1);
    assert.equal((await owner.auth.listTokens()).length, 1);
    const { code, out, err } = await connect(first);
    assert.equal(code, 0, err);
    const launch = JSON.parse(out).mcpServers.aimparency;
    const [flag, file] = launch.args.slice(-2);
    assert.equal(flag, '--profile');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const profile = JSON.parse(await readFile(file, 'utf8'));
    assert(!out.includes(profile.token) && !err.includes(profile.token));
    assert.equal(profile.space, first);
    assert.equal(profile.url, 'ws://127.0.0.1:' + address.port + '/trpc');
    assert.equal((await owner.auth.listTokens()).length, 2);
    // Launch the exact generated entry from outside the checkout. The profile
    // must supply the default slug even when there is no local .bowman.
    const child = spawn(launch.command, launch.args, {
      cwd: home, env: { ...process.env, ...launch.env, HOME: home }, timeout: 8000,
    });
    try {
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const receive = async () => {
        const line = await lines.next();
        assert(!line.done, 'MCP exited before replying');
        return JSON.parse(line.value);
      };
      const send = (method: string, params: object, id?: number) =>
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n');
      send('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } }, 1);
      assert.equal((await receive()).result.serverInfo.name, 'aimparency');
      send('notifications/initialized', {});
      send('tools/call', { name: 'list_phases', arguments: {} }, 2);
      const reply = await receive();
      assert.equal(reply.id, 2);
      assert(reply.result.content.length && !reply.result.isError);
    } finally {
      child.stdin.end();
      child.kill();
    }
    const agent = appRouter.createCaller({ session: { token: profile.token } });
    assert.deepEqual(await agent.mcpAuth.tokenInfo(), { account: 'ana', spaces: [first] });
    await agent.idea.createFloatingIdea({ space: first, idea: { text: 'Allowed' } });
    await assert.rejects(agent.idea.createFloatingIdea({ space: second, idea: { text: 'Denied' } }), /log in to edit/);
  } finally {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    for (const space of listSpaces()) clearIndices(space.path);
    if (original === undefined) delete process.env.AIMPARENCY_SERVER_DIR;
    else process.env.AIMPARENCY_SERVER_DIR = original;
    await rm(home, { recursive: true, force: true });
  }
}, 25000);
