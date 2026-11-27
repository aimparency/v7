import { test, beforeEach, afterEach, expect, vi } from 'vitest';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { markFileChanged, readDirectoryCached } from './directory-cache.js';

// The cache must never serve stale content: own writes show at once, writes by
// other processes as soon as the watcher reports them, and a replaced
// directory is read whole again.

let dir = '';
let reads = 0;
const read = async (file: string) => {
  reads++;
  return fs.readJson(file).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error)) as Promise<{ text: string } | null>;
};
const texts = async () => (await readDirectoryCached(dir, read)).map(entry => entry.text).sort();

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aimparency-directory-cache-test-'));
  reads = 0;
  await fs.writeJson(path.join(dir, 'a.json'), { text: 'a' });
  await fs.writeJson(path.join(dir, 'b.json'), { text: 'b' });
});

afterEach(async () => {
  await fs.remove(dir);
});

test('reads unchanged files only once', async () => {
  expect(await texts()).toEqual(['a', 'b']);
  expect(await texts()).toEqual(['a', 'b']);
  expect(reads).toBe(2);
});

test('a file marked changed is read again at once', async () => {
  await texts();
  await fs.writeJson(path.join(dir, 'a.json'), { text: 'a2' });
  markFileChanged(path.join(dir, 'a.json'));
  await fs.remove(path.join(dir, 'b.json'));
  markFileChanged(path.join(dir, 'b.json'));
  expect(await texts()).toEqual(['a2']);
});

test('the watcher reports writes by others', async () => {
  await texts();
  await fs.writeJson(path.join(dir, 'c.json'), { text: 'c' });
  await vi.waitFor(async () => expect(await texts()).toEqual(['a', 'b', 'c']));
});

test('a replaced directory is read whole again', async () => {
  await texts();
  await fs.remove(dir);
  expect(await texts()).toEqual([]);
  await fs.ensureDir(dir);
  await fs.writeJson(path.join(dir, 'z.json'), { text: 'z' });
  expect(await texts()).toEqual(['z']);
});
