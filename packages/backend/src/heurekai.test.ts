import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { binding, probe, registerSpace } from './heurekai.js';

test('space and .bowman share a pairing, while changed peers and other spaces cannot inherit it', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hk-'));
  vi.stubEnv('HOME', home);
  const dir = join(home, '.config', 'heurekai');
  const pair = { identity: '@garden:test', peer: '@kitchen:test' };
  const server = createServer(socket => socket.once('data', () => socket.end(JSON.stringify({ ok: pair }) + '\n')));
  try {
    await mkdir(dir, { recursive: true });
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(join(dir, 'active.sock'), resolve));
    for (const name of ['garden', 'other']) {
      const space = join(home, name, '.bowman');
      await mkdir(space, { recursive: true });
      await writeFile(join(space, 'meta.json'), '{}');
    }
    const root = join(home, 'garden');
    expect(await probe()).toEqual(pair);
    await expect(binding(root, { ...pair, peer: '@changed:test' })).rejects.toThrow('Gateway changed');
    await binding(root, pair);
    expect(await binding(join(root, '.bowman'))).toEqual(pair);
    expect(await binding(join(home, 'other'))).toBeNull();
    await binding(root, null);
    expect(await binding(root)).toBeNull();
  } finally {
    server.close();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});

test('registration sends only the selected space, domain and name to the owner socket', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hk-'));
  vi.stubEnv('HOME', home);
  const dir = join(home, '.config', 'heurekai');
  const requests: unknown[] = [];
  const server = createServer(socket => socket.once('data', data => {
    requests.push(JSON.parse(data.toString()));
    socket.end(JSON.stringify({ domain: 'test', identity: '@heurekai-garden:test' }) + '\n');
  }));
  try {
    await mkdir(dir, { recursive: true });
    await mkdir(join(home, '.bowman'));
    await writeFile(join(home, '.bowman', 'meta.json'), '{}');
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(join(dir, 'register.sock'), resolve));
    const input = { name: 'garden', domain: 'test' };
    expect((await registerSpace(home, input)).identity).toBe('@heurekai-garden:test');
    expect(requests).toEqual([{ op: 'register', path: await realpath(home), ...input }]);
    await expect(registerSpace(home, { ...input, name: 'other' })).rejects.toThrow('Check owner terminal');
  } finally {
    server.close();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});
