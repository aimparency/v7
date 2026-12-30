import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { binding, probe } from './heurekai.js';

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
