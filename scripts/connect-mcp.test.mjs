import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endpoint } from './connect-mcp.mjs';
import { readProfile, saveProfile, verifyProfile } from '../packages/mcp/src/profile.ts';

test('target the running local port or the account server /trpc endpoint', () => {
  assert.equal(endpoint(false, undefined, {}, {}), 'ws://127.0.0.1:3001');
  assert.equal(endpoint(false, undefined, {}, { PORT_BACKEND_WS: '3001' }, { backendWsPort: 3002 }), 'ws://127.0.0.1:3002');
  assert.equal(endpoint(true, undefined, { port: 4100 }, { PORT: '4200' }), 'ws://127.0.0.1:4100/trpc');
  assert.equal(endpoint(true, '4101', { port: 4100 }, {}), 'ws://127.0.0.1:4101/trpc');
  assert.throws(() => endpoint(true, '42@elsewhere', {}, {}), /Invalid port/);
});

test('reject insecure profile files, changed scopes and revoked credentials', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-profile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profile = { account: 'ana', space: 'one', url: 'ws://127.0.0.1:4000/trpc', token: 'test' };
  const file = saveProfile(profile, dir);
  assert.deepEqual(readProfile(file), profile);
  symlinkSync(file, join(dir, 'link'));
  assert.throws(() => readProfile(join(dir, 'link')), /private MCP profile/);
  chmodSync(file, 0o644);
  assert.throws(() => readProfile(file), /private MCP profile/);
  for (const info of [null, { account: 'ana', spaces: null }, { account: 'ana', spaces: ['two'] }, { account: 'other', spaces: ['one'] }]) {
    await assert.rejects(verifyProfile({ mcpAuth: { tokenInfo: { query: async () => info } } }, profile), /no longer matches/);
  }
});
