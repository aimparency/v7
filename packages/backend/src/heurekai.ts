import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';

const address = z.string().regex(/^@[^\s:]+:\S+$/).max(255);
export const identity = z.object({ identity: address, peer: address });
const config = () => join(homedir(), '.config', 'heurekai');

// Only probe the local, owner-selected socket. Never take a path from an idea space.
export function probe(socket = join(config(), 'active.sock')) {
  return exchange(socket, '{"op":"identity"}', 3000).then(reply => identity.parse(z.object({ok: identity}).parse(reply).ok));
}

function exchange(socket: string, message: string, timeout: number) {
  return new Promise<unknown>((resolve, reject) => {
    const client = createConnection(socket);
    const timer = setTimeout(() => client.destroy(), timeout);
    let response = '';
    client.setEncoding('utf8');
    client.on('connect', () => client.write(message + "\n"));
    client.on('error', reject);
    client.on('close', () => {
      clearTimeout(timer);
      reject(new Error('Heurekai is unavailable'));
    });
    client.on('data', chunk => {
      response += chunk;
      if (response.length > 4096) return client.destroy();
      if (!response.includes('\n')) return;
      try { resolve(JSON.parse(response)); }
      catch { reject(new Error('Invalid gateway reply')); }
      client.destroy();
    });
  });
}

export async function binding(space: string, change?: z.infer<typeof identity> | null) {
  const root = await realpath(basename(space) === '.bowman' ? dirname(space) : space);
  await realpath(join(root, '.bowman', 'meta.json'));
  const dir = join(config(), 'spaces');
  const file = join(dir, createHash('sha256').update(root).digest('hex') + '.json');
  if (change === undefined) {
    try { return identity.parse(JSON.parse(await readFile(file, 'utf8'))); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
  }
  if (!change) {
    await rm(file, { force: true });
    return null;
  }
  const current = await probe();
  if (current.identity !== change.identity || current.peer !== change.peer) throw new Error('Gateway changed');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = file + randomUUID();
  await writeFile(temp, JSON.stringify(current), { mode: 0o600, flag: 'wx' });
  await rename(temp, file);
  return current;
}

// A separate, short-lived owner listener accepts only the selected idea space.
// No registration token or Matrix credentials cross this socket.
export const registration = z.object({
  domain: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]*(:[0-9]{1,5})?$/).max(255),
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
});

export async function registerSpace(space: string, request?: z.infer<typeof registration>) {
  const path = await realpath(basename(space) === '.bowman' ? dirname(space) : space);
  if (request && await binding(space)) throw new Error('Already linked');
  const response = await exchange(join(config(), 'register.sock'),
    JSON.stringify({ op: request ? 'register' : 'status', path, ...request }), request ? 120000 : 1500);
  const result = z.object({ domain: registration.shape.domain, identity: address.optional() }).parse(response);
  if (request && result.identity !== `@heurekai-${request.name}:${request.domain}`) throw new Error('Check owner terminal');
  return result;
}
