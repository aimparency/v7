import Fuse from 'fuse.js';
import { isSettledState, type Idea, type Phase, type SearchIdeaResult } from 'shared';
import { generateQueryEmbedding, searchVectors } from './embeddings.js';
import { normalizeProjectPath } from './project-path.js';
import { phaseTreeDistances } from './phase-tree-distance.js';

// Idea search: several rankings fused by their positions (Reciprocal Rank
// Fusion), never by their raw scores, which do not share a scale:
//   literal  - the whole query inside the title (verbatim, any language);
//   keyword  - BM25 over title, tags, description and status comment;
//   semantic - bge embedding similarity.
// An id prefix (8+ characters) is pinned first. Everything reads the ideas
// passed in, which come from disk on each search, so nothing goes stale.

// Small: with about a thousand ideas the first places carry the signal
// (scripts/search-eval.ts: k=5 beats the textbook 60 on every set).
const RRF_K = 5;
// A verbatim title hit is the strongest signal, also for non-English text the
// embedder does not understand.
const TITLE_WEIGHT = 2;
const SEMANTIC_CANDIDATES = 50;
// Settled ideas (implemented, cancelled, ...) whose status has not changed for
// this long rank below open ones of similar relevance.
const SETTLED_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const SETTLED_FACTOR = 0.8;
const SNIPPET_CHARS = 160;

export type IdeaSearchOptions = {
  /** Rank long-settled ideas like open ones (default: below them). */
  includeSettled?: boolean;
  /** The ideas are the archived ones (they get their own keyword corpus). */
  archived?: boolean;
};

/** All of `ideas` that match `query`, best first. */
export async function searchIdeasRanked(rawProjectPath: string, query: string, ideas: Idea[], options: IdeaSearchOptions = {}): Promise<SearchIdeaResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const projectPath = normalizeProjectPath(rawProjectPath);
  const byId = new Map(ideas.map(idea => [idea.id, idea]));

  const corpusKey = options.archived ? `${projectPath}\u0000archived` : projectPath;
  // The embedding runs on native threads: rank by keywords meanwhile.
  const semanticPending = semanticRanking(projectPath, trimmed, byId);
  const keyword = keywordRanking(corpusKey, trimmed, ideas);
  const semantic = (await semanticPending).map(hit => hit.id);
  const lowerQuery = trimmed.toLowerCase();
  const literal = ideas
    .map(idea => ({ idea, position: idea.text.toLowerCase().indexOf(lowerQuery) }))
    .filter(({ position }) => position !== -1)
    .sort((a, b) => Number(a.position !== 0) - Number(b.position !== 0) || a.idea.text.length - b.idea.text.length)
    .map(({ idea }) => idea.id);

  const fused = new Map<string, { score: number, matchedBy: Set<string> }>();
  const add = (name: string, ids: string[], weight = 1) => ids.forEach((id, index) => {
    const entry = fused.get(id) ?? { score: 0, matchedBy: new Set<string>() };
    entry.score += weight / (RRF_K + index + 1);
    entry.matchedBy.add(name);
    fused.set(id, entry);
  });
  add('title', literal, TITLE_WEIGHT);
  add('keyword', keyword.map(hit => hit.id));
  add('semantic', semantic);

  const now = Date.now();
  const results: SearchIdeaResult[] = [...fused].map(([id, { score, matchedBy }]) => {
    const idea = byId.get(id)!;
    const longSettled = isSettledState(idea.status.state) && now - (idea.status.date ?? 0) > SETTLED_AFTER_MS;
    return {
      ...idea,
      score: options.includeSettled || !longSettled ? score : score * SETTLED_FACTOR,
      matchedBy: [...matchedBy]
    };
  });
  // An exact title is a lookup. Keep relevance and recency as tie breakers
  // within each group. Explicit ID matches still take precedence below.
  const exact = new Set(literal.filter(id => byId.get(id)!.text.trim().toLowerCase() === lowerQuery));
  results.sort((a, b) => Number(exact.has(b.id)) - Number(exact.has(a.id)) || b.score! - a.score!);

  const idMatches = lowerQuery.length >= 8 && /^[0-9a-f-]+$/.test(lowerQuery)
    ? ideas.filter(idea => idea.id.startsWith(lowerQuery))
    : [];
  if (idMatches.length === 0) return results;
  const pinned = new Set(idMatches.map(idea => idea.id));
  return [
    ...idMatches.map(idea => ({ ...idea, score: 1, matchedBy: ['id'], idMatch: { prefix: idea.id.slice(0, lowerQuery.length) } })),
    ...results.filter(result => !pinned.has(result.id))
  ];
}

/** Ideas by embedding similarity (cosine) to the query, best first, within `byId`. */
export async function semanticRanking(projectPath: string, query: string, byId: Map<string, Idea>, limit = SEMANTIC_CANDIDATES): Promise<{ id: string, score: number }[]> {
  try {
    const queryVector = await generateQueryEmbedding(query);
    if (!queryVector) return [];
    // Vectors of archived or filtered-out ideas still exist: ask for more.
    const hits = await searchVectors(projectPath, queryVector, limit * 2);
    return hits.filter(hit => byId.has(hit.id)).slice(0, limit);
  } catch (error) {
    console.warn('Semantic search failed:', error);
    return [];
  }
}

// --- keyword ranking (BM25F) ---

const FIELD_WEIGHTS = { title: 3, tags: 2, description: 1, comment: 1 } as const;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
// A query word also matches longer words it starts with ("rank" → "ranking"),
// at this fraction; a poor man's stemming, and typing-as-you-go for the picker.
const PREFIX_WEIGHT = 0.6;
const MIN_PREFIX_LENGTH = 3;

type Fields = ReturnType<typeof fieldsOf>;
type IndexedIdea = { fields: Fields, termFrequencies: Map<string, number>, length: number };
// Per space: ideas tokenized once per content, and per word the ideas holding it
// with its (field-weighted) frequency there.
type Corpus = { ideas: Map<string, IndexedIdea>, postings: Map<string, Map<string, number>>, totalLength: number };
const corpora = new Map<string, Corpus>();

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
}

function fieldsOf(idea: Idea) {
  return {
    title: idea.text,
    tags: (idea.tags ?? []).join(' '),
    description: idea.description ?? '',
    comment: idea.status.comment ?? ''
  };
}

const sameFields = (a: Fields, b: Fields) =>
  a.title === b.title && a.tags === b.tags && a.description === b.description && a.comment === b.comment;

function indexFields(fields: Fields): IndexedIdea {
  const termFrequencies = new Map<string, number>();
  let length = 0;
  for (const field of Object.keys(FIELD_WEIGHTS) as (keyof typeof FIELD_WEIGHTS)[]) {
    const weight = FIELD_WEIGHTS[field];
    for (const term of tokenize(fields[field])) {
      termFrequencies.set(term, (termFrequencies.get(term) ?? 0) + weight);
      length += weight;
    }
  }
  return { fields, termFrequencies, length };
}

function add(corpus: Corpus, id: string, indexed: IndexedIdea) {
  corpus.ideas.set(id, indexed);
  corpus.totalLength += indexed.length;
  for (const [term, frequency] of indexed.termFrequencies) {
    let posting = corpus.postings.get(term);
    if (!posting) corpus.postings.set(term, posting = new Map());
    posting.set(id, frequency);
  }
}

function remove(corpus: Corpus, id: string, indexed: IndexedIdea) {
  corpus.ideas.delete(id);
  corpus.totalLength -= indexed.length;
  for (const term of indexed.termFrequencies.keys()) {
    const posting = corpus.postings.get(term)!;
    posting.delete(id);
    if (posting.size === 0) corpus.postings.delete(term);
  }
}

// Ideas are re-read from disk on each search: re-tokenize only what changed.
function syncCorpus(key: string, ideas: Idea[]): Corpus {
  let corpus = corpora.get(key);
  if (!corpus) corpora.set(key, corpus = { ideas: new Map(), postings: new Map(), totalLength: 0 });
  const present = new Set<string>();
  for (const idea of ideas) {
    present.add(idea.id);
    const fields = fieldsOf(idea);
    const indexed = corpus.ideas.get(idea.id);
    if (indexed && sameFields(indexed.fields, fields)) continue;
    if (indexed) remove(corpus, idea.id, indexed);
    add(corpus, idea.id, indexFields(fields));
  }
  for (const [id, indexed] of corpus.ideas) if (!present.has(id)) remove(corpus, id, indexed);
  return corpus;
}

/** Ideas ranked by BM25F, best first; only ideas matching at least one query word. */
export function keywordRanking(corpusKey: string, query: string, ideas: Idea[]): { id: string, score: number }[] {
  const queryTerms = [...new Set(tokenize(query))];
  if (queryTerms.length === 0) return [];
  const { ideas: indexed, postings, totalLength } = syncCorpus(corpusKey, ideas);
  const n = indexed.size;
  const averageLength = totalLength / Math.max(1, n);

  const scores = new Map<string, number>();
  for (const queryTerm of queryTerms) {
    // Best matching form of this query word per idea, not the sum of all its forms.
    const best = new Map<string, number>();
    for (const [term, posting] of postings) {
      const weight = term === queryTerm ? 1
        : queryTerm.length >= MIN_PREFIX_LENGTH && term.startsWith(queryTerm) ? PREFIX_WEIGHT
        : 0;
      if (weight === 0) continue;
      const idf = Math.log(1 + (n - posting.size + 0.5) / (posting.size + 0.5));
      for (const [id, frequency] of posting) {
        const norm = BM25_K1 * (1 - BM25_B + BM25_B * indexed.get(id)!.length / averageLength);
        const score = weight * idf * frequency * (BM25_K1 + 1) / (frequency + norm);
        if (score > (best.get(id) ?? 0)) best.set(id, score);
      }
    }
    for (const [id, score] of best) scores.set(id, (scores.get(id) ?? 0) + score);
  }
  const scored = [...scores].map(([id, score]) => ({ id, score }));
  return scored.sort((a, b) => b.score - a.score);
}

/** Adds to each result where the query occurs outside its title (else the description's start). */
export function withSnippets<T extends Idea>(results: T[], query: string): (T & { snippet?: string })[] {
  const terms = new Set(tokenize(query));
  return results.map(result => ({ ...result, snippet: snippetFor(result, terms) }));
}

function snippetFor(idea: Idea, queryTerms: Set<string>): string | undefined {
  const fields = fieldsOf(idea);
  for (const text of [fields.description, fields.comment]) {
    const words = [...text.matchAll(/[\p{L}\p{N}_]+/gu)];
    const hit = words.find(word => [...queryTerms].some(term => word[0].toLowerCase().startsWith(term)));
    if (hit) return excerpt(text, hit.index!);
  }
  return fields.description ? excerpt(fields.description, 0) : undefined;
}

function excerpt(text: string, at: number): string {
  const start = Math.max(0, at - SNIPPET_CHARS / 4);
  const end = Math.min(text.length, start + SNIPPET_CHARS);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
}

// Search phases by name (Fuzzy search using Fuse.js)
// Fuse scores run from 0 (exact) to the 0.4 threshold; a different word or
// digit costs about 0.25, a longer name with the same start about 0.01.
// Tree distance adds at most TREE_DISTANCE_WEIGHT: it decides between equally
// good text matches without lifting a worse match over a better one.
const TREE_DISTANCE_WEIGHT = 0.1;
const treeDistancePenalty = (steps: number) =>
  steps === Infinity ? TREE_DISTANCE_WEIGHT : TREE_DISTANCE_WEIGHT * steps / (steps + 3);

// Phases matching `query` (all for an empty one), best first. With `near`,
// phases closer in the tree to `near.fromPhaseId` rank higher.
export function searchPhases(
  query: string,
  candidates: Phase[],
  near?: { fromPhaseId: string, phases: Phase[], rootPhaseIds: string[] }
): Phase[] {
  const scored = query.trim()
    ? new Fuse(candidates, {
        keys: ['name'],
        threshold: 0.4, // 0.0 = exact match, 1.0 = match anything
        distance: 100,  // Maximum distance for fuzzy match
        minMatchCharLength: 1,
        includeScore: true,
        ignoreLocation: true, // Don't prioritize matches at start
        findAllMatches: true
      }).search(query).map((result) => ({ phase: result.item, score: result.score ?? 0 }))
    : candidates.map((phase) => ({ phase, score: 0 }));

  if (near) {
    const distance = phaseTreeDistances(near.fromPhaseId, Object.fromEntries(near.phases.map((phase) => [phase.id, phase])), near.rootPhaseIds);
    for (const entry of scored) entry.score += treeDistancePenalty(distance(entry.phase.id));
    scored.sort((a, b) => a.score - b.score);
  }
  return scored.map((entry) => entry.phase);
}

/** Forget a project's keyword corpus (e.g. when the project is deleted). */
export function clearIndices(rawProjectPath: string): void {
  const projectPath = normalizeProjectPath(rawProjectPath);
  for (const key of corpora.keys()) if (key === projectPath || key.startsWith(`${projectPath}\u0000`)) corpora.delete(key);
}
