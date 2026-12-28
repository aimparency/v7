import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchFiles } from './coding-tools.js';

test('search_files searches the requested directory without waiting for stdin', { timeout: 5000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-search-'));
  try {
    await mkdir(join(root, 'routers'));
    await writeFile(join(root, 'routers', 'idea.ts'), 'search: --flag');
    await writeFile(join(root, 'other.ts'), 'search: outside');
    for (const query of ['search:', 'find|search', '--flag']) {
      const result = await searchFiles(root, { directory: 'routers', query, context: 0 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /idea.ts:1:search: --flag/);
      assert.doesNotMatch(result.stdout, /outside/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
