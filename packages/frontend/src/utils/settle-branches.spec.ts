import { expect, test } from 'vitest'
import { settleBranches } from './settle-branches'
import type { T } from './vec2'

const node = (id: string, x: number, y = 0) => ({ id, pos: [x,y] as T, renderPos: [x,y] as T, r: 50 })
const link = (source: ReturnType<typeof node>, target: ReturnType<typeof node>) =>
  ({ source, target, relativePosition: [0,0] as T, forceWeight: 0.75 })
const distance = (a: ReturnType<typeof node>, b: ReturnType<typeof node>) =>
  Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1])

test('seeds descendants parent-first even when no simulation time remains', () => {
  const parent = node('p', 5000), child = node('c', -10000), leaf = node('l', 20000, 20000)
  const steps = settleBranches([leaf, child, parent], [link(leaf, child), link(child, parent)], new Set(['l','c']), 'p', 0)
  expect(steps).toBe(0)
  expect(distance(child, parent)).toBeCloseTo(160)
  expect(distance(leaf, child)).toBeCloseTo(160)
  expect(leaf.renderPos).toEqual(leaf.pos)
})

test('relaxes siblings around fixed visible nodes before rendering', () => {
  const parent = node('p', 100), obstacle = node('o', 260, 20)
  const children = Array.from({ length: 5 }, (_, i) => node(String(i), 10000))
  const steps = settleBranches([parent, obstacle, ...children], children.map(c => link(c, parent)),
    new Set(children.map(c => c.id)), 'p', 1000)
  expect(steps).toBeGreaterThan(0)
  expect(steps).toBeLessThanOrEqual(180)
  expect(parent.pos).toEqual([100,0])
  expect(obstacle.pos).toEqual([260,20])
  for (const child of children) {
    expect(child.renderPos).toEqual(child.pos)
    expect(distance(child, parent)).toBeLessThan(400)
    for (const other of [parent, obstacle, ...children]) {
      if (other !== child) expect(distance(child, other)).toBeGreaterThan(99)
    }
  }
})
