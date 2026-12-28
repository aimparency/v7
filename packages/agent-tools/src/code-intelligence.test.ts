import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ideaHistorySearch,
  buildCodeIndex,
  changeImpact,
  codeHeatmap,
  semanticCodeSearch,
  symbolContext
} from './code-intelligence.js';

test('maps terms, symbols, and likely file impact', async () => {
  const projectPath = await mkdtemp(path.join(os.tmpdir(), 'aimparency-code-map-'));
  try {
    await mkdir(path.join(projectPath, '.bowman'));
    await mkdir(path.join(projectPath, '.bowman', 'ideas'));
    await mkdir(path.join(projectPath, '.bowman', 'archived-ideas'));
    await mkdir(path.join(projectPath, 'src'));
    await mkdir(path.join(projectPath, 'tests'));
    await writeFile(path.join(projectPath, 'src', 'signal.ts'), [
      'export function observeSignal() {',
      "  return 'economic signal'",
      '}'
    ].join('\n'));
    await writeFile(path.join(projectPath, 'src', 'consumer.ts'), [
      "import { observeSignal } from './signal'",
      'export const value = observeSignal()'
    ].join('\n'));
    await writeFile(path.join(projectPath, 'tests', 'signal.test.ts'), [
      "import { observeSignal } from '../src/signal'",
      'void observeSignal()'
    ].join('\n'));
    await writeFile(path.join(projectPath, '.bowman', 'ideas', '11111111-1111-4111-8111-111111111111.json'), JSON.stringify({
      id: '11111111-1111-4111-8111-111111111111',
      text: 'Ground priorities in economic evidence',
      description: 'Use authoritative signals instead of simulated credits.',
      status: { state: 'partially', comment: 'Signal ingestion is implemented.' },
      supportingConnections: [{
        ideaId: '22222222-2222-4222-8222-222222222222',
        hypothesis: 'Telemetry shows whether the economic signal is real.',
        reflection: 'Held: the economic signal must remain inspectable.'
      }]
    }));
    await writeFile(path.join(projectPath, '.bowman', 'archived-ideas', '22222222-2222-4222-8222-222222222222.json'), JSON.stringify({
      id: '22222222-2222-4222-8222-222222222222',
      text: 'Old telemetry experiment',
      status: { state: 'archived', comment: 'Economic measurements need an authoritative source.' }
    }));

    const heatmap = await codeHeatmap(projectPath, 'signal');
    assert.ok(heatmap.some((entry) => entry.file === 'src/signal.ts' && entry.lexicalMatches > 0));

    const context = await symbolContext(projectPath, 'observeSignal');
    assert.equal(context.definitions.length, 1);
    assert.ok(context.references.length >= 2);

    const impact = await changeImpact(projectPath, 'src/signal.ts');
    assert.ok(impact.likelyDependents.some((line) => line.includes('consumer.ts')));
    assert.ok(impact.relatedTests.some((line) => line.includes('signal.test.ts')));

    const indexed = await buildCodeIndex(projectPath, { maxFiles: 10, maxChunks: 10 });
    assert.equal(indexed.files, 3);
    assert.equal(indexed.embedded, indexed.chunks);
    const semantic = await semanticCodeSearch(projectPath, 'observe an economic measurement');
    assert.ok(semantic.some((result) => result.file === 'src/signal.ts'));

    const unchanged = await buildCodeIndex(projectPath, { maxFiles: 10, maxChunks: 10 });
    assert.equal(unchanged.embedded, 0);
    assert.equal(unchanged.reused, unchanged.chunks);

    const history = await ideaHistorySearch(projectPath, 'economic signal');
    assert.equal(history[0]?.ideaId, '11111111-1111-4111-8111-111111111111');
    assert.ok(history[0]?.matchedFields.includes('connections'));
    assert.ok(history.some((entry) => entry.status === 'archived'));
  } finally {
    await rm(projectPath, { recursive: true, force: true });
  }
});

test('code search treats a command-line flag as text in every lookup mode', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aim-flags-'));
  try {
    await writeFile(path.join(root, '--example.ts'), 'export const flag = "--example"\n');
    await writeFile(path.join(root, 'consumer.ts'), 'import "./--example"\n');
    const heat = await codeHeatmap(root, '--example');
    assert.equal(heat.length, 2);
    const symbols = await symbolContext(root, '--example');
    assert.equal(symbols.references.length, 2);
    const impact = await changeImpact(root, '--example.ts');
    assert.equal(impact.likelyDependents.length, 1);
    assert.match(impact.likelyDependents[0]!, /^consumer\.ts:/);
    assert.deepEqual(impact.otherReferences, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
