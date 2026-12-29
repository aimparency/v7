import assert from 'node:assert/strict'
import { test } from 'node:test'
import { measureLayout } from '../../packages/frontend/src/utils/layout-metrics.ts'
import { changesOfIdeas, roundOffset } from '../../packages/frontend/src/utils/autolayout.ts'
import type { Snapshot } from './snapshot.ts'
import { placeWeightedIdeas, weightedLayoutPreview } from '../../packages/frontend/src/utils/weighted-placement.ts'

const nodes: Snapshot['nodes'] = ['root', 'a', 'b', 'shared'].map((id, index) => ({
  id, position: [index * 100, -index * 50], radius: [18, 12, 12, 5][index]!, movable: true
}))
const links: Snapshot['links'] = [['root', 'a'], ['root', 'b'], ['a', 'shared'], ['b', 'shared']].map(([parentId, childId]) => ({
  parentId: parentId!, childId: childId!, relativePosition: [1, 0], width: 1, strength: 0.5, editable: true
}))
const graph = { nodes, links, semanticPairs: [], attributionShares: [1, 1, 0.95, 0.05] }

test('a shared idea stays closer to the parent that contributes more value', () => {
  for (const [strong, weak, shares] of [
    ['a', 'b', [1, 1, 0.95, 0.05]],
    ['b', 'a', [1, 1, 0.05, 0.95]]
  ] as const) {
    const positions = placeWeightedIdeas({ ...graph, attributionShares: [...shares] })
    const [x, y] = positions.get('shared')!
    const distance = (id: string) => {
      const [px, py] = positions.get(id)!
      return Math.hypot(x - px, y - py)
    }
    assert.ok(distance(strong) < distance(weak))
  }
})

test('a cycle and an isolated idea get independent, non-overlapping positions', () => {
  const cyclic = {
    ...graph,
    nodes: [...nodes, { id: 'isolate', position: [0, 0], radius: 5, movable: true } as const],
    links: [...links, { ...links[0]!, parentId: 'shared', childId: 'root' }],
    attributionShares: [...graph.attributionShares, 1]
  }
  const positions = placeWeightedIdeas(cyclic)
  const differentOffsets = {
    ...cyclic,
    nodes: cyclic.nodes.map(node => ({ ...node, position: [0, 0] as const })),
    links: cyclic.links.map(link => ({ ...link, relativePosition: [-3, 10] as const }))
  }
  assert.equal(positions.size, cyclic.nodes.length)
  assert.deepEqual(placeWeightedIdeas(differentOffsets), positions)
  assert.equal(measureLayout(cyclic.nodes, cyclic.links, positions).overlaps, 0)
})

test('the preview prioritizes the idea whose connections gain the most and saves only selected idea offsets', () => {
  const fixture = {
    nodes: [
      { id: 'a', position: [0, 0], radius: 10, movable: true },
      { id: 'b', position: [2000, 0], radius: 10, movable: true },
      { id: 'c', position: [0, 4000], radius: 10, movable: true },
      { id: 'd', position: [60, 4000], radius: 10, movable: true },
      { id: 'readonly', position: [90, 4000], radius: 10, movable: true }
    ] satisfies Snapshot['nodes'],
    links: [
      { parentId: 'c', childId: 'd', relativePosition: [3, 0], editable: true, width: 1 },
      { parentId: 'a', childId: 'b', relativePosition: [100, 0], editable: true, width: 1 },
      { parentId: 'a', childId: 'readonly', relativePosition: [4.5, 200], editable: false, width: 1 },
      { parentId: 'a', childId: 'c', relativePosition: [0, 200], editable: true, width: 1 }
    ] satisfies Snapshot['links'],
    attributionShares: [1, 1, 1, 1],
    semanticPairs: []
  }
  const { positions, changes } = weightedLayoutPreview(fixture)
  assert.deepEqual(changesOfIdeas(changes, 0), [])
  const first = changesOfIdeas(changes, 1)
  assert.deepEqual(first.map(change => change.childId).sort(), ['b', 'c'])
  for (const { parentId, childId, relativePosition } of first) {
    const [x, y] = positions.get(parentId)!
    const [a, b] = positions.get(childId)!
    assert.deepEqual(relativePosition, roundOffset([(a - x) / 20, (b - y) / 20]))
  }
})
