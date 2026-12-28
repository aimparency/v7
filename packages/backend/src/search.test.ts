import { afterEach, beforeEach, test } from 'vitest';
import assert from 'node:assert';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'path';
import type { Idea } from 'shared';
import { closeDb } from './db.js';
import { embedIdea, hasCurrentEmbeddingFor, invalidateVectorCache, saveEmbeddings } from './embeddings.js';
import { clearIndices, keywordRanking, searchIdeasRanked, withSnippets } from './search.js';

let projectPath = '';

beforeEach(async () => {
  projectPath = await fs.mkdtemp(path.join(os.tmpdir(), 'aimparency-search-test-'));
});

afterEach(async () => {
  closeDb(projectPath);
  invalidateVectorCache(projectPath);
  clearIndices(projectPath);
  await fs.remove(projectPath);
});

const DAY = 24 * 60 * 60 * 1000;

function idea(id: string, text: string, extra: Partial<Idea> & { state?: string, comment?: string, date?: number } = {}): Idea {
  const { state = 'open', comment = '', date = Date.now(), ...rest } = extra;
  return {
    id, text, description: '', tags: [], supportedIdeas: [], supportingConnections: [], committedIn: [],
    status: { state, comment, date }, ...rest
  } as Idea;
}

const ids = (results: { id: string }[]) => results.map(result => result.id);

test('keyword ranking reads description, tags and status comment, title first', () => {
  const ideas = [
    idea('described', 'Validation messages', { description: 'Shows the zod error as one readable line.' }),
    idea('commented', 'Schema upgrade', { comment: 'Blocked by a zod error in the loader.' }),
    idea('titled', 'Zod error formatting'),
    idea('tagged', 'Parser', { tags: ['zod'] }),
    idea('unrelated', 'Garden layout')
  ];
  const ranked = ids(keywordRanking('k', 'zod error', ideas));
  assert.equal(ranked[0], 'titled');
  assert.deepEqual(new Set(ranked), new Set(['titled', 'described', 'commented', 'tagged']));
});

test('keyword ranking matches identifiers exactly and word starts', () => {
  const ideas = [
    idea('exact', 'Index on open', { description: 'ensureSearchIndex builds it once per process.' }),
    idea('prefix', 'Search ranking')
  ];
  assert.deepEqual(ids(keywordRanking('k', 'ensureSearchIndex', ideas)), ['exact']);
  assert.deepEqual(ids(keywordRanking('k', 'rank', ideas)), ['prefix']);
});

test('keyword ranking follows changed text and removed ideas', () => {
  const before = [idea('a', 'Apple pie'), idea('b', 'Banana bread')];
  assert.deepEqual(ids(keywordRanking('k', 'apple', before)), ['a']);
  const after = [idea('b', 'Apple crumble')];
  assert.deepEqual(ids(keywordRanking('k', 'apple', after)), ['b']);
});

test('an id prefix is pinned first; verbatim titles beat word matches', async () => {
  const target = idea('8fe1aa4e-0000-4000-8000-000000000000', 'Something else entirely');
  const ideas = [
    idea('words', 'Notes about the release plan', { description: 'plan release notes' }),
    idea('verbatim', 'Release plan'),
    target
  ];
  assert.equal((await searchIdeasRanked(projectPath, '8fe1aa4e', ideas))[0]!.id, target.id);
  assert.deepEqual(ids(await searchIdeasRanked(projectPath, 'release plan', ideas)).slice(0, 2), ['verbatim', 'words']);
});

test('long-settled ideas rank below open ones unless includeSettled', async () => {
  const ideas = [
    idea('settled', 'Search ranking', { state: 'implemented', date: Date.now() - 365 * DAY }),
    idea('open', 'Search ranking')
  ];
  const demoted = await searchIdeasRanked(projectPath, 'search ranking', ideas);
  assert.equal(demoted[0]!.id, 'open');
  const settledScore = (results: { id: string, score?: number }[]) => results.find(result => result.id === 'settled')!.score!;
  const equal = await searchIdeasRanked(projectPath, 'search ranking', ideas, { includeSettled: true });
  assert.ok(settledScore(equal) > settledScore(demoted));
});

test('snippets show where the query occurs outside the title', () => {
  const [hit] = withSnippets([idea('a', 'Errors', { description: `${'Intro text. '.repeat(30)}Here the zod error is described.` })], 'zod');
  assert.ok(hit!.snippet!.includes('zod error'));
  assert.ok(hit!.snippet!.startsWith('…'));
});

test('an embedding goes stale when the idea text changes', async () => {
  const original = idea('a', 'Release plan');
  await saveEmbeddings(projectPath, [(await embedIdea(original))!]);
  assert.equal(await hasCurrentEmbeddingFor(projectPath, original), true);
  assert.equal(await hasCurrentEmbeddingFor(projectPath, { ...original, description: 'Edited by git pull' }), false);
  // Status changes are not embedded: still current.
  assert.equal(await hasCurrentEmbeddingFor(projectPath, { ...original, status: { ...original.status, state: 'implemented' } }), true);
});

test('exact titles precede longer prefixes even when settled, after ID matches', async () => {
  const ideas = [
    idea('details', 'Graph UI details'),
    idea('layout', 'Graph UI layout'),
    idea('exact', 'Graph UI', { state: 'implemented', date: Date.now() - 365 * DAY }),
    idea('hex', '8fe1aa4e'),
    idea('8fe1aa4e-0000-4000-8000-000000000000', 'A different title')
  ];
  assert.equal((await searchIdeasRanked(projectPath, ' graph ui ', ideas))[0]!.id, 'exact');
  assert.deepEqual(ids(await searchIdeasRanked(projectPath, '8fe1aa4e', ideas)).slice(0, 2),
    ['8fe1aa4e-0000-4000-8000-000000000000', 'hex']);
});
