// Measures idea search on a real space with ground truth the space already has:
//   title:  an idea's own title must bring it back first (keyword path);
//   phrase: a phrase found in only one idea's description must find that idea;
//   parent: a child's title should have its parent in the top 5 (related ideas).
// Usage: pnpm --filter backend eval:search [space path] [samples per set]
import path from 'node:path';
import type { Idea } from 'shared';
import { searchIdeasRanked } from '../src/search.js';
import { getNeighboursOf } from '../src/semantic-neighbours.js';
import { listIdeas } from '../src/storage/ideas.js';

const space = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '../../../.bowman'));
const samples = Number(process.argv[3] ?? 150);

// Deterministic sample, so runs before and after a change compare the same queries.
function sample<T>(items: T[], count: number): T[] {
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  return [...items].map(item => ({ item, key: random() })).sort((a, b) => a.key - b.key).slice(0, count).map(({ item }) => item);
}

type Case = { query: string, targets: Set<string>, exclude?: string };
type Ranker = (testCase: Case) => Promise<{ id: string, status: { state: string } }[]>;

function phraseCase(idea: Idea, ideas: Idea[]): Case | null {
  const words = (idea.description ?? '').toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? [];
  for (let start = 0; start + 3 <= words.length; start += 5) {
    const phrase = words.slice(start, start + 3).join(' ');
    const holders = ideas.filter(other => `${other.text} ${other.description ?? ''}`.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, ' ').includes(phrase));
    if (holders.length === 1) return { query: phrase, targets: new Set([idea.id]) };
  }
  return null;
}

async function measure(name: string, cases: Case[], rank: Ranker = testCase => searchIdeasRanked(space, testCase.query, ideas)) {
  let reciprocalRanks = 0;
  let top1 = 0;
  let top5 = 0;
  let settledInTop5 = 0;
  const misses: string[] = [];
  const startedAt = Date.now();
  for (const testCase of cases) {
    const ranked = (await rank(testCase)).filter(result => result.id !== testCase.exclude);
    const position = ranked.findIndex(result => testCase.targets.has(result.id)) + 1;
    if (position > 0) reciprocalRanks += 1 / position;
    if (position === 1) top1++;
    if (position > 0 && position <= 5) top5++;
    else if (misses.length < 5) misses.push(`  "${testCase.query.slice(0, 70)}" → rank ${position || 'none'}`);
    settledInTop5 += ranked.slice(0, 5).filter(result => ['implemented', 'cancelled', 'failed'].includes(result.status.state)).length;
  }
  const n = cases.length;
  const pct = (value: number) => `${(100 * value / n).toFixed(1)}%`.padStart(6);
  console.log(`${name.padEnd(7)} n=${String(n).padEnd(4)} MRR ${(reciprocalRanks / n).toFixed(3)}  hit@1 ${pct(top1)}  recall@5 ${pct(top5)}  settled/top5 ${(settledInTop5 / n).toFixed(2)}  ${((Date.now() - startedAt) / n).toFixed(0)} ms/query`);
  if (process.env.VERBOSE) console.log(misses.join('\n'));
}

// Sorted: the listing comes in file-read order, which would change the sample.
const ideas = (await listIdeas(space)).sort((a, b) => a.id.localeCompare(b.id));
const byId = new Map(ideas.map(idea => [idea.id, idea]));
console.log(`${space}: ${ideas.length} ideas`);

await measure('title', sample(ideas, samples).map(idea => ({ query: idea.text, targets: new Set([idea.id]) })));
await measure('phrase', sample(ideas.filter(idea => (idea.description ?? '').length > 80), samples * 2).flatMap(idea => phraseCase(idea, ideas) ?? []).slice(0, samples));
const parentCases = sample(ideas.filter(idea => idea.supportedIdeas.some(id => byId.has(id))), samples).map(idea => ({
  query: idea.text,
  targets: new Set(idea.supportedIdeas.filter(id => byId.has(id))),
  exclude: idea.id
}));
await measure('parent', parentCases);
// The same question answered from the stored neighbours (get_idea_context's related ideas).
await measure('nearest', parentCases, async testCase => getNeighboursOf(space, testCase.exclude!).flatMap(({ id }) => byId.get(id) ?? []));
process.exit(0);
