import { afterEach, beforeEach, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { checkSpaceConsistency } from 'shared';
import { READ_ONLY_MARKER } from 'shared/bowman-migration';
import { updateServerConfig } from 'shared/server-config';
import { createAccount, issueToken } from './auth/accounts.js';
import { onChange, type ChangeEvent } from './change-events.js';
import { appRouter } from './server.js';
import { addCheckout, setSpaceAccess } from './spaces/registry.js';
import { readProjectMeta, updateProjectMeta } from './storage/project.js';
import { listIdeas, writeIdea } from './storage/ideas.js';
import { listPhases } from './storage/phases.js';

const caller = appRouter.createCaller({});
let root: string, space: string, sourceSpace: string;
const merge = (confirmationToken?: string) => caller.space.mergeIdeaSpace({ space, sourceSpace, confirmationToken });

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aimparency-merge-'));
  vi.stubEnv('AIMPARENCY_SERVER_DIR', path.join(root, 'server'));
  space = path.join(root, 'destination', '.bowman');
  sourceSpace = path.join(root, 'source', '.bowman');
  await Promise.all([readProjectMeta(space), readProjectMeta(sourceSpace)]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.remove(root);
});

test('preview and merge preserve both graphs, ordered phases, archives and portable links', async () => {
  const local = await caller.phase.create({ space, phase: { name: 'Local' } });
  const dest = await readProjectMeta(space);
  const external = { repoId: randomUUID(), name: 'Partner', host: 'https://example.org/spaces/partner' };
  const custom = { key: 'queued', color: '#123456' };
  await updateProjectMeta(sourceSpace, meta => ({
    ...meta, statuses: [...meta.statuses!, custom], linkedRepos: [external], initialInstructions: 'Private'
  }));
  const origin = { space: sourceSpace };
  const later = await caller.phase.create({ ...origin, phase: { name: 'Later' } });
  const first = await caller.phase.create({ ...origin, phase: { name: 'First', order: 0 } });
  const child = await caller.phase.create({ ...origin, phase: { name: 'Sub', parent: first.id } });
  const parent = await caller.idea.createIdeaInPhase({ ...origin, phaseId: child.id, idea: { text: 'Root', status: { state: 'queued' } } });
  const leaf = await caller.idea.createSubIdea({ ...origin, parentIdeaId: parent.id, idea: { text: 'Leaf' }, hypothesis: 'Effect', weight: 3 });
  await writeIdea(sourceSpace, {
    ...leaf, supportedIdeas: [parent.id], archived: true, status: { ...leaf.status, state: 'archived' },
    supportingRepos: [external.repoId, dest.repoId!].map(repoId => ({ repoId, weight: 2, relativePosition: [1, 2] })),
  });
  // A spin-off can share IDs with its original space.
  await writeIdea(space, { ...parent, text: 'Original', committedIn: [], status: { ...parent.status, state: 'open' } });
  const original = await listIdeas(space);
  const before = await listIdeas(sourceSpace);
  const sourceMeta = await fs.readFile(path.join(sourceSpace, 'meta.json'), 'utf8');
  const changes: ChangeEvent[] = [];
  const stop = onChange(change => changes.push(change));
  try {
    const preview = await merge();
    assert.equal(preview.state, 'preview');
    assert.deepEqual([preview.ideas, preview.archived, preview.phases], [1, 1, 3]);
    assert.deepEqual(preview.statuses, [custom]);
    assert.equal(preview.skippedSelfLinks, 1);
    assert.equal(changes.length, 0);
    assert.deepEqual(await listIdeas(space), original);
    assert.deepEqual(await readProjectMeta(space), dest);
    const results = await Promise.all([merge(preview.confirmationToken), merge(preview.confirmationToken)]);
    assert.deepEqual(results.map(r => r.state).sort(), ['alreadyMerged', 'merged']);
    assert.equal(changes.length, 6);
    assert.ok(changes.every(change => change.projectPath === space && change.previous !== undefined));
  } finally {
    stop();
  }

  const ideas = await listIdeas(space);
  const [archived] = await listIdeas(space, true);
  const phases = await listPhases(space);
  const meta = await readProjectMeta(space);
  assert.deepEqual(checkSpaceConsistency([...ideas, archived!], phases), []);
  assert.equal(ideas.length, 2);
  assert.deepEqual(ideas.find(i => i.id === parent.id), original[0]);
  const copy = ideas.find(i => i.text === 'Root')!;
  assert.notEqual(copy.id, parent.id);
  assert.deepEqual(copy.supportingConnections, [{ ...before[0]!.supportingConnections[0], ideaId: archived!.id }]);
  assert.deepEqual(archived!.supportedIdeas, [copy.id]);
  assert.deepEqual(archived!.supportingRepos?.map(link => link.repoId), [external.repoId]);
  const phase = (name: string) => phases.find(p => p.name === name)!;
  assert.notEqual(phase('Later').id, later.id);
  assert.deepEqual(phase('First').childPhaseIds, [phase('Sub').id]);
  assert.equal(phase('Sub').parent, phase('First').id);
  assert.deepEqual(phase('Sub').commitments, [copy.id]);
  assert.deepEqual(copy.committedIn, [phase('Sub').id]);
  assert.deepEqual(meta, {
    ...dest, statuses: [...dest.statuses!, custom], linkedRepos: [external],
    rootPhaseIds: [local.id, phase('First').id, phase('Later').id]
  });
  assert.deepEqual(await listIdeas(sourceSpace), before);
  assert.equal(await fs.readFile(path.join(sourceSpace, 'meta.json'), 'utf8'), sourceMeta);
});

test('refuses self, missing, read-only and stale merges before writing', async () => {
  assert.equal((await merge()).state, 'empty');
  await assert.rejects(caller.space.mergeIdeaSpace({ space, sourceSpace: path.dirname(space) }), /itself/);
  const missing = path.join(root, 'missing');
  await assert.rejects(caller.space.mergeIdeaSpace({ space, sourceSpace: missing }), /source space/);
  assert.equal(await fs.pathExists(missing), false);
  await caller.idea.createFloatingIdea({ space: sourceSpace, idea: { text: 'First' } });
  const preview = await merge();
  assert.equal(preview.state, 'preview');
  await caller.idea.createFloatingIdea({ space: sourceSpace, idea: { text: 'Second' } });
  await assert.rejects(merge(preview.confirmationToken), /Preview it again/);
  await fs.writeFile(path.join(space, READ_ONLY_MARKER), '');
  await assert.rejects(merge(), /read-only/);
  assert.deepEqual(await listIdeas(space), []);
});

test('fails on unreadable files and broken commitments instead of importing a subset', async () => {
  const phase = await caller.phase.create({ space: sourceSpace, phase: { name: 'Broken', commitments: [randomUUID()] } });
  await assert.rejects(merge(), /non-existent idea/);
  await fs.writeFile(path.join(sourceSpace, 'phases', phase.id + '.json'), '{');
  await assert.rejects(merge(), /Unreadable/);
  assert.deepEqual(await listPhases(space), []);
});

test('a failed batch rolls back only its own new files', async () => {
  const local = await caller.idea.createFloatingIdea({ space, idea: { text: 'Existing' } });
  const phase = await caller.phase.create({ space: sourceSpace, phase: { name: 'Imported' } });
  await caller.idea.createIdeaInPhase({ space: sourceSpace, phaseId: phase.id, idea: { text: 'New' } });
  const preview = await merge();
  assert.equal(preview.state, 'preview');
  const link = fs.link;
  vi.spyOn(fs, 'link').mockImplementationOnce(link).mockRejectedValueOnce(new Error('Out of space'));
  await assert.rejects(merge(preview.confirmationToken), /Out of space/);
  assert.deepEqual((await listIdeas(space)).map(i => i.id), [local.id]);
  assert.deepEqual((await readProjectMeta(space)).rootPhaseIds, []);
  assert.equal((await merge(preview.confirmationToken)).state, 'merged');
});

test('authorizes each space independently, including account tokens limited to the destination', async () => {
  await caller.idea.createFloatingIdea({ space: sourceSpace, idea: { text: 'Private' } });
  updateServerConfig({ login: 'accounts' });
  const owner = await createAccount('owner', 'owner password');
  await addCheckout(path.dirname(space), owner.id, 'dest');
  await addCheckout(path.dirname(sourceSpace), owner.id, 'src');
  await setSpaceAccess('src', { read: 'selected' });
  const input = { space: 'dest', sourceSpace: 'src' };
  const scoped = appRouter.createCaller({ session: { token: await issueToken('owner', 'mcp', ['dest']) } });
  const both = appRouter.createCaller({ session: { token: await issueToken('owner', 'browser') } });
  await assert.rejects(caller.space.mergeIdeaSpace(input), /read-only/);
  await assert.rejects(scoped.space.mergeIdeaSpace(input), /log in/);
  await assert.rejects(both.space.mergeIdeaSpace({ ...input, sourceSpace }), /addressed by their name/);
  const preview = await both.space.mergeIdeaSpace(input);
  assert.equal(preview.state, 'preview');
  await assert.rejects(scoped.space.mergeIdeaSpace({ ...input, confirmationToken: preview.confirmationToken }), /log in/);
  assert.equal((await both.space.mergeIdeaSpace({ ...input, confirmationToken: preview.confirmationToken })).state, 'merged');
});
