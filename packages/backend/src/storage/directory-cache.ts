import fs from 'fs-extra';
import { watch, type FSWatcher } from 'node:fs';
import path from 'node:path';

// Directories of JSON entity files held in memory: read whole once, then only
// the files a change touched are read again. A watcher sees every writer (this
// server, git, agents, editors); this process's own writes also mark their file
// directly (markFileChanged), so a read right after a write never sees the old
// content. A directory that was deleted or replaced is read whole again.

type CachedDirectory = {
  identity: string;
  entries: Map<string, unknown>;
  changed: Set<string> | 'all';
  watcher: FSWatcher;
  queue: Promise<unknown>;
};

const directories = new Map<string, CachedDirectory>();

const isJsonFile = (name: string) => name.endsWith('.json');

/**
 * What `read` makes of each JSON file in `dir` (it returns null for a file
 * that is gone), from memory where the file has not changed since.
 * `read` must not depend on anything but the file. `onProgress` hears about a
 * whole read every 2% of the files, and otherwise once at the end.
 */
export async function readDirectoryCached<T>(
  dir: string,
  read: (filePath: string) => Promise<T | null>,
  onProgress?: (done: number, total: number) => void
): Promise<T[]> {
  const stat = await fs.stat(dir).catch(() => null);
  if (!stat?.isDirectory()) {
    forget(dir);
    return [];
  }
  const identity = `${stat.ino}:${stat.birthtimeMs}`;
  let cached = directories.get(dir);
  if (cached?.identity !== identity) {
    forget(dir);
    cached = watchDirectory(dir, identity);
  }
  const target = cached;
  const run = target.queue.then(() => refresh(dir, target, read, onProgress));
  target.queue = run.catch(() => {});
  return run as Promise<T[]>;
}

/** Marks a file written or removed by this process as changed (no wait for the watcher). */
export function markFileChanged(filePath: string): void {
  const cached = directories.get(path.dirname(filePath));
  if (cached && cached.changed !== 'all') cached.changed.add(path.basename(filePath));
}

function watchDirectory(dir: string, identity: string): CachedDirectory {
  // Not persistent: an idle cache must not keep the process alive.
  const watcher = watch(dir, { persistent: false }, (_event, file) => {
    if (!file) cached.changed = 'all';
    else if (cached.changed !== 'all') cached.changed.add(file);
  });
  watcher.on('error', () => forget(dir));
  const cached: CachedDirectory = { identity, entries: new Map(), changed: 'all', watcher, queue: Promise.resolve() };
  directories.set(dir, cached);
  return cached;
}

function forget(dir: string): void {
  directories.get(dir)?.watcher.close();
  directories.delete(dir);
}

async function refresh<T>(
  dir: string,
  cached: CachedDirectory,
  read: (filePath: string) => Promise<T | null>,
  onProgress?: (done: number, total: number) => void
): Promise<T[]> {
  // Taken before reading: a change during the read marks the file again.
  const changed = cached.changed;
  cached.changed = new Set();
  try {
    return await readChanged(dir, cached, changed, read, onProgress);
  } catch (error) {
    cached.changed = 'all';
    throw error;
  }
}

async function readChanged<T>(
  dir: string,
  cached: CachedDirectory,
  changed: Set<string> | 'all',
  read: (filePath: string) => Promise<T | null>,
  onProgress?: (done: number, total: number) => void
): Promise<T[]> {
  const whole = changed === 'all';
  const files = whole ? (await fs.readdir(dir)).filter(isJsonFile) : [...changed].filter(isJsonFile);
  const entries = whole ? new Map<string, unknown>() : cached.entries;
  const reportEvery = Math.max(1, Math.ceil(files.length / 50));
  let done = 0;
  await Promise.all(files.map(async (file) => {
    const entry = await read(path.join(dir, file));
    if (entry === null) entries.delete(file);
    else entries.set(file, entry);
    done++;
    if (whole && (done % reportEvery === 0 || done === files.length)) onProgress?.(done, files.length);
  }));
  cached.entries = entries;
  if (!whole) onProgress?.(entries.size, entries.size);
  return [...entries.values()] as T[];
}
