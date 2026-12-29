import { createHash } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import fs from 'fs-extra';
import { v5 as uuid } from 'uuid';
import {
  checkSpaceConsistency, CURRENT_DATA_MODEL_VERSION, INITIAL_STATES, ProjectMetaSchema,
  type Idea, type Phase, type ProjectMeta,
} from 'shared';
import { assertWritableBowman } from 'shared/bowman-migration';
import { hasAccounts } from 'shared/server-config';
import { emitChange } from '../change-events.js';
import { resolveBowmanPath } from '../path-completion.js';
import { directoryBytes, spaceLimitBytes, SpaceTooLargeError } from '../spaces/size-limit.js';
import { markFileChanged } from './directory-cache.js';
import { readIdea } from './ideas.js';
import { entityFile, readJsonOrNull, withFileLock, writeJsonAtomic } from './json.js';
import { deriveLegacySiblingIds } from './phase-files.js';
import { readPhase } from './phases.js';
import { ensureProjectStructure } from './project.js';

type SpaceMeta = ProjectMeta & { repoId: string };

// Opening a space can initialize or migrate it. A merge preview must do neither,
// and the source stays untouched even when the merge is confirmed.
async function mergeMeta(directory: string, side: 'source' | 'destination'): Promise<SpaceMeta> {
  const raw = await readJsonOrNull(path.join(directory, 'meta.json'));
  const parsed = ProjectMetaSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.repoId || parsed.data.dataModelVersion !== CURRENT_DATA_MODEL_VERSION) {
    throw new Error(`Open the ${side} space in Aimparency first. It needs a valid, current .bowman/meta.json with a space ID.`);
  }
  // Keep any extra settings in the destination. Only schema fields may cross spaces.
  return side === 'source' ? { ...parsed.data, repoId: parsed.data.repoId } : raw;
}

async function fileIds(directory: string, folder: string) {
  const dir = path.join(directory, folder);
  if (!await fs.pathExists(dir)) return [];
  return (await fs.readdir(dir)).filter(file => file.endsWith('.json')).sort().map(file => file.slice(0, -5));
}

async function readAll<T extends { id: string }>(
  directory: string, ids: string[], read: (directory: string, id: string) => Promise<T>
): Promise<T[]> {
  return Promise.all(ids.map(async id => {
    const item = await read(directory, id).catch(() => null);
    if (!item || item.id !== id) throw new Error(`Unreadable or misnamed source file ${id}.json. Repair it before merging.`);
    return item;
  }));
}

async function readSource(directory: string, meta: SpaceMeta) {
  const active = await fileIds(directory, 'ideas');
  const archived = await fileIds(directory, 'archived-ideas');
  const ids = [...active, ...archived];
  if (new Set(ids).size !== ids.length) throw new Error('A source idea exists in both the active and archived folders.');
  const ideas = await readAll(directory, ids, readIdea);
  const phases = await readAll(directory, await fileIds(directory, 'phases'), readPhase);
  const [issue] = checkSpaceConsistency(ideas, phases);
  if (issue) throw new Error(`Repair the source space before merging. ${issue.message}`);

  // Commitments are checked above. Also require each phase to be reachable
  // exactly once, in the order shown by the source space.
  const roots = meta.rootPhaseIds ?? await deriveLegacySiblingIds(directory, null);
  const byId = new Map(phases.map(phase => [phase.id, phase]));
  const seen = new Set<string>();
  const pending = roots.map(id => ({ id, parent: null as string | null }));
  while (pending.length) {
    const { id, parent } = pending.pop()!;
    const phase = byId.get(id);
    if (!phase || phase.parent !== parent || seen.has(id)) throw new Error('Repair the source phase tree before merging.');
    seen.add(id);
    for (const child of phase.childPhaseIds ?? []) pending.push({ id: child, parent: id });
  }
  if (seen.size !== phases.length) throw new Error('The source has unreachable phases. Repair its phase tree before merging.');
  return { ideas, phases, roots };
}

function planMerge(source: SpaceMeta, target: SpaceMeta, graph: Awaited<ReturnType<typeof readSource>>) {
  // Linked spaces may be open in the same client, where an idea ID determines
  // which space receives edits. Give the copy its own stable IDs, also making
  // a repeat import recognizable without storing a journal in either space.
  const namespace = uuid(source.repoId, target.repoId);
  const ideaId = (id: string) => uuid(`idea:${id}`, namespace);
  const phaseId = (id: string) => uuid(`phase:${id}`, namespace);
  const states = new Set((target.statuses ?? INITIAL_STATES).map(status => status.key));
  const links = new Set([target.repoId, ...(target.linkedRepos ?? []).map(link => link.repoId)]);
  const statuses: NonNullable<ProjectMeta['statuses']> = [];
  const linkedRepos: NonNullable<ProjectMeta['linkedRepos']> = [];
  let selfLinks = 0;
  const ideas = graph.ideas.map(idea => {
    const state = idea.status.state;
    if (state !== 'archived' && !states.has(state)) {
      const status = source.statuses?.find(s => s.key === state) ?? INITIAL_STATES.find(s => s.key === state);
      if (!status) throw new Error(`The source space has an undefined status "${state}".`);
      statuses.push(status);
      states.add(state);
    }
    const supportingRepos = idea.supportingRepos?.filter(({ repoId }) => {
      if (repoId === target.repoId) {
        selfLinks++;
        return false;
      }
      if (!links.has(repoId)) {
        const link = source.linkedRepos?.find(link => link.repoId === repoId);
        if (link) linkedRepos.push(link);
        links.add(repoId);
      }
      return true;
    });
    const { calculatedValue, calculatedCost, calculatedDoneCost, calculatedPriority, ...storedIdea } = idea;
    return {
      ...storedIdea, id: ideaId(idea.id),
      supportingConnections: idea.supportingConnections.map(c => ({ ...c, ideaId: ideaId(c.ideaId) })),
      supportedIdeas: idea.supportedIdeas.map(ideaId),
      committedIn: idea.committedIn.map(phaseId),
      ...(supportingRepos ? { supportingRepos } : {}),
    };
  });
  const phases = graph.phases.map(phase => ({
    ...phase, id: phaseId(phase.id),
    parent: phase.parent && phaseId(phase.parent),
    childPhaseIds: phase.childPhaseIds?.map(phaseId),
    commitments: phase.commitments.map(ideaId),
  }));
  return { ideas, phases, roots: graph.roots.map(phaseId), statuses, linkedRepos, selfLinks };
}

type Addition = { type: 'idea', entity: Idea } | { type: 'phase', entity: Phase };

// All files except meta are new. Publish meta last and emit the normal undo
// snapshots only once the entire batch has succeeded.
async function applyMerge(directory: string, additions: Addition[], before: SpaceMeta, after: SpaceMeta) {
  await ensureProjectStructure(directory);
  await assertWritableBowman(directory);
  const metaFile = path.join(directory, 'meta.json');
  const created: string[] = [];
  try {
    for (const item of additions) {
      const folder = item.type === 'phase' ? 'phases' : item.entity.status.state === 'archived' ? 'archived-ideas' : 'ideas';
      const file = entityFile(directory, folder, item.entity.id);
      await writeJsonAtomic(file, item.entity, { createOnly: true });
      created.push(file);
      markFileChanged(file);
    }
    if (!isDeepStrictEqual(await readJsonOrNull(metaFile), before)) throw new Error('Destination settings changed. Preview the merge again.');
    if (!isDeepStrictEqual(before, after)) await writeJsonAtomic(metaFile, after);
  } catch (error) {
    for (const file of created) {
      await fs.unlink(file);
      markFileChanged(file);
    }
    throw error;
  }
  for (const item of additions) emitChange({ ...item, projectPath: directory, id: item.entity.id, previous: null });
  if (!isDeepStrictEqual(before, after)) emitChange({ type: 'project', id: 'meta', projectPath: directory, entity: after, previous: before });
}

export async function mergeIdeaSpace(destination: string, source: string, confirmationToken?: string) {
  const targetPath = resolveBowmanPath(destination);
  const sourcePath = resolveBowmanPath(source);
  if (!path.isAbsolute(targetPath) || !path.isAbsolute(sourcePath)) throw new Error('Choose a space on this server or an absolute project path.');
  const target = path.normalize(targetPath);
  const from = path.normalize(sourcePath);
  if (target === from) throw new Error('Choose a different source space. A space cannot merge into itself.');
  await assertWritableBowman(target);
  const sourceMeta = await mergeMeta(from, 'source');
  const graph = await readSource(from, sourceMeta);

  return withFileLock(path.join(target, 'meta.json'), async () => {
    const meta = await mergeMeta(target, 'destination');
    if (sourceMeta.repoId === meta.repoId) throw new Error('Choose a different source space. A space cannot merge into itself.');
    const plan = planMerge(sourceMeta, meta, graph);
    const existing = new Set([
      ...await fileIds(target, 'ideas'), ...await fileIds(target, 'archived-ideas'), ...await fileIds(target, 'phases')
    ]);
    const additions: Addition[] = [
      ...plan.ideas.map(entity => ({ type: 'idea' as const, entity })),
      ...plan.phases.map(entity => ({ type: 'phase' as const, entity })),
    ];
    const present = additions.filter(({ entity }) => existing.has(entity.id)).length;
    if (present && present !== additions.length) {
      throw new Error('Part of this space was already merged. A new merge would conflict with existing copies.');
    }
    const archived = plan.ideas.filter(idea => idea.status.state === 'archived').length;
    const summary = {
      source: sourceMeta.name, destination: meta.name,
      ideas: plan.ideas.length - archived, archived, phases: plan.phases.length,
      statuses: plan.statuses, linkedRepos: plan.linkedRepos.length, skippedSelfLinks: plan.selfLinks,
    };
    if (!additions.length || present) return { ...summary, state: present ? 'alreadyMerged' as const : 'empty' as const };

    const token = createHash('sha256').update(JSON.stringify([summary, plan, sourceMeta.repoId, meta.repoId])).digest('hex');
    if (confirmationToken === undefined) return { ...summary, state: 'preview' as const, confirmationToken: token };
    if (confirmationToken !== token) throw new Error('The merge changed. Preview it again before confirming.');

    const next = { ...meta };
    if (plan.roots.length) next.rootPhaseIds = [...(meta.rootPhaseIds ?? await deriveLegacySiblingIds(target, null)), ...plan.roots];
    if (plan.statuses.length) next.statuses = [...(meta.statuses ?? INITIAL_STATES), ...plan.statuses];
    if (plan.linkedRepos.length) next.linkedRepos = [...(meta.linkedRepos ?? []), ...plan.linkedRepos];
    if (hasAccounts()) {
      const bytes = (data: unknown) => Buffer.byteLength(JSON.stringify(data, null, 2)) + 1;
      const growth = additions.reduce((size, item) => size + bytes(item.entity), bytes(next) - bytes(meta));
      if (await directoryBytes(target, ['cache', 'runtime']) + growth > spaceLimitBytes()) throw new SpaceTooLargeError();
    }
    await applyMerge(target, additions, meta, next);
    return { ...summary, state: 'merged' as const };
  });
}
