import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useGraphUIStore } from '../stores/ui/graph-store'
import { indexBranches, visibleBranches } from './progressive-graph'

const index = indexBranches(
  [...'abcdefgh'].map(id => ({ id })),
  ['ab','bc','cd','de','fb','gh','hg'].map(pair => ({ target: pair[0]!, source: pair[1]! }))
)

describe('progressive graph', () => {
  it('reveals the configured steps from roots and each clicked branch', () => {
    const initial = visibleBranches(index, 1, {}, null)
    expect(initial.visible).toEqual(new Set('afghb'))
    expect(initial.hidden.get('b')).toBe(1)
    expect(visibleBranches(index, 2, { b: true }, 'b').visible).toEqual(new Set('afghbcd'))
  })
  it('keeps shared children, drops unreachable expanded branches and reveals external selections', () => {
    expect(visibleBranches(index, 1, { a: false }, null).visible.has('b')).toBe(true)
    const closed = { a: false, f: false, b: true }
    expect(visibleBranches(index, 1, closed, null).visible).toEqual(new Set('afgh'))
    expect(visibleBranches(index, 1, closed, 'e').visible.has('e')).toBe(true)
  })
  it('keeps linked space nodes outside the local depth calculation', () => {
    const graph = indexBranches([{ id: 'a' }, { id: 'b', space: 'other' }], [{ source: 'a', target: 'b' }])
    expect(graph.roots).toEqual(['a'])
  })
  it('restores a space independently and defaults older spaces to full view', () => {
    setActivePinia(createPinia())
    const store = useGraphUIStore()
    store.branchSteps = 2
    store.branchOverrides.b = true
    const saved = store.getPersistedGraphViewState()
    store.resetForNewProject()
    expect(store.branchSteps).toBe(0)
    expect(store.branchOverrides).toEqual({})
    store.applyPersistedGraphViewState(saved)
    expect(store.branchSteps).toBe(2)
    expect(store.branchOverrides.b).toBe(true)
  })
})
