import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { registerTools } from '../tools/index.js';
import { MockServer, caller, createCallerProxy, createTestContext } from './test-utils.js';

let ctx: ReturnType<typeof createTestContext>;

beforeEach(async () => {
  ctx = createTestContext();
  await ctx.setup();
});

afterEach(async () => {
  await ctx.teardown();
});

test('MCP Tools - Phases CRUD', async () => {
  const server = new MockServer();
  const callerProxy = createCallerProxy(caller);
  registerTools(server as any, callerProxy as any);

  // 1. Create
  const createResult = await server.callTool('create_phase', {
    space: ctx.projectPath,
    name: 'Test Phase',
    from: 1000,
    to: 2000
  });
  // Output: "Created phase with ID: <uuid>"
  const phaseId = createResult.content[0].text.split('ID: ')[1];
  assert.ok(phaseId, 'Phase ID not found in output');

  let phases = await caller.phase.list({ space: ctx.projectPath, all: true });
  assert.equal(phases.length, 1);
  assert.equal(phases[0].id, phaseId);

  // 2. Update
  await server.callTool('update_phase', {
    space: ctx.projectPath,
    phaseId: phaseId,
    name: 'Updated Phase',
    to: 3000
  });

  const updatedPhase = await caller.phase.get({ space: ctx.projectPath, phaseId });
  assert.equal(updatedPhase.name, 'Updated Phase');
  assert.equal(updatedPhase.to, 3000);

  // 3. Delete
  await server.callTool('delete_phase', { space: ctx.projectPath, phaseId });
  phases = await caller.phase.list({ space: ctx.projectPath, all: true });
  assert.equal(phases.length, 0);
});

test('MCP Tools - Phase Commitments', async () => {
  const server = new MockServer();
  const callerProxy = createCallerProxy(caller);
  registerTools(server as any, callerProxy as any);

  const phase = await caller.phase.create({
    space: ctx.projectPath,
    phase: { name: 'P1', from: 0, to: 1000 }
  });

  const idea = await caller.idea.createFloatingIdea({
    space: ctx.projectPath,
    idea: { text: 'Idea', status: { state: 'open', comment: '', date: Date.now() } }
  });

  // 1. Commit
  await server.callTool('commit_idea_to_phase', {
    space: ctx.projectPath,
    ideaId: idea.id,
    phaseId: phase.id
  });

  let fetchedPhase = await caller.phase.get({ space: ctx.projectPath, phaseId: phase.id });
  assert.ok(fetchedPhase.commitments.includes(idea.id));

  let fetchedIdea = await caller.idea.get({ space: ctx.projectPath, ideaId: idea.id });
  assert.ok(fetchedIdea.committedIn.includes(phase.id));

  // 2. Remove
  await server.callTool('remove_idea_from_phase', {
    space: ctx.projectPath,
    ideaId: idea.id,
    phaseId: phase.id
  });

  fetchedPhase = await caller.phase.get({ space: ctx.projectPath, phaseId: phase.id });
  assert.ok(!fetchedPhase.commitments.includes(idea.id));
});

test('MCP Tools - create_phase resolves relative placement constraints', async () => {
  const server = new MockServer();
  registerTools(server as any, createCallerProxy(caller) as any);

  await server.callTool('create_phase', {
    space: ctx.projectPath,
    name: 'First'
  });
  await server.callTool('create_phase', {
    space: ctx.projectPath,
    name: 'Last'
  });

  const matchingResult = await server.callTool('create_phase', {
    space: ctx.projectPath,
    name: 'Middle',
    order: 1,
    after: 'First',
    before: 'Last'
  });
  assert.match(matchingResult.content[0].text, /at sibling index 1/);

  let phases = await caller.phase.list({
    space: ctx.projectPath,
    parentPhaseId: null
  });
  assert.deepEqual(phases.map((phase: any) => phase.name), ['First', 'Middle', 'Last']);

  const conflictResult = await server.callTool('create_phase', {
    space: ctx.projectPath,
    name: 'Conflict',
    before: 'First',
    after: 'First'
  });
  assert.equal(conflictResult.isError, true);
  assert.match(conflictResult.content[0].text, /placement constraints disagree/i);

  const missingResult = await server.callTool('create_phase', {
    space: ctx.projectPath,
    name: 'Missing reference',
    before: 'Unknown'
  });
  assert.equal(missingResult.isError, true);
  assert.match(missingResult.content[0].text, /no sibling phase has that exact name/i);
  assert.match(missingResult.content[0].text, /Available siblings:/);

  await server.callTool('create_phase', {
    space: ctx.projectPath,
    name: 'Duplicate'
  });
  await server.callTool('create_phase', {
    space: ctx.projectPath,
    name: 'Duplicate'
  });
  const ambiguousResult = await server.callTool('create_phase', {
    space: ctx.projectPath,
    name: 'Ambiguous reference',
    after: 'Duplicate'
  });
  assert.equal(ambiguousResult.isError, true);
  assert.match(ambiguousResult.content[0].text, /sibling name is ambiguous/i);
  assert.match(ambiguousResult.content[0].text, /Matches:.*Duplicate/s);

  phases = await caller.phase.list({
    space: ctx.projectPath,
    parentPhaseId: null
  });
  assert.equal(phases.some((phase: any) => phase.name === 'Conflict'), false);
  assert.equal(phases.some((phase: any) => phase.name === 'Missing reference'), false);
  assert.equal(phases.some((phase: any) => phase.name === 'Ambiguous reference'), false);
});

test('get_phase_tree preserves order, limits output and accepts displayed IDs', async () => {
  const server = new MockServer();
  const space = ctx.projectPath;
  registerTools(server as any, createCallerProxy(caller) as any, space);
  const tree = async (args = {}) => (await server.callTool('get_phase_tree', args)).content[0].text;
  assert.equal(await tree(), 'No phases.');
  const create = (name: string, parent: string | null = null) =>
    caller.phase.create({ space, phase: { name, parent, order: 0 } });
  const last = await create('Last');
  const root = await create('Year');
  const second = await create('Q2', root.id);
  const first = await create('Q1', root.id);
  const jan = await create('January', first.id);
  const idea = await caller.idea.createFloatingIdea({
    space, idea: { text: 'Plan trip', status: { state: 'open', comment: '', date: Date.now() } }
  });
  await caller.idea.commitToPhase({ space, phaseId: first.id, ideaId: idea.id });
  const compact = await caller.phase.treeIndex({ space });
  assert.equal(compact.nodes.find(node => node.id === first.id)?.count, 1);
  assert.ok(!JSON.stringify(compact).includes(idea.id));
  const lines = [
    root.id.slice(0, 8) + '  Year',
    '  ' + first.id.slice(0, 8) + '  Q1 [1]',
    '    ' + jan.id.slice(0, 8) + '  January',
    '  ' + second.id.slice(0, 8) + '  Q2',
    last.id.slice(0, 8) + '  Last',
  ];
  assert.equal(await tree({ phaseId: null, maxLines: 5 }), lines.join('\n'));
  assert.equal(await tree({ depth: 2 }), [lines[0], lines[1] + ' (+1 phase)', ...lines.slice(3)].join('\n'));
  assert.equal(await tree({ phaseId: first.id.slice(0, 8), includeIdeas: true }),
    [lines[1].trim(), '  - Plan trip', lines[2].slice(2)].join('\n'));
  const limited = (await tree({ maxLines: 2 })).split('\n');
  assert.equal(limited.length, 2);
  assert.match(limited[1], /truncated/);
  assert.match(await tree({ depth: 0 }), /positive integer/);
});

test('phase query finds deep matches with ancestry and respects subtree scope', async () => {
  const server = new MockServer();
  const space = ctx.projectPath;
  registerTools(server as any, createCallerProxy(caller) as any, space);
  let parent: string | null = null;
  const path = [];
  for (const name of ['Year', 'Quarter', 'January', 'Week one']) {
    const phase = await caller.phase.create({ space, phase: { name, parent } });
    path.push('  '.repeat(path.length) + phase.id.slice(0, 8) + '  ' + name);
    parent = phase.id;
  }
  const other = await caller.phase.create({ space, phase: { name: 'Other' } });
  const query = 'WEEK';
  const found = await server.callTool('get_phase_tree', { query });
  assert.equal(found.content[0].text, path.join('\n'));
  const scoped = await server.callTool('get_phase_tree', { query, phaseId: other.id });
  assert.equal(scoped.content[0].text, 'No matching phases.');
});
