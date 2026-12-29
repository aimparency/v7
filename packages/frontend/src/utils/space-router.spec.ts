import { afterEach, describe, expect, it } from 'vitest'
import { navigateSpace, readSpaceRoute } from './space-router'

describe('space routes', () => {
  afterEach(() => window.history.replaceState({}, '', '/'))

  it('keeps unrelated parameters across list, server space and local project links', () => {
    window.history.replaceState({}, '', '/?path=/legacy&perf=1')
    expect(readSpaceRoute().path).toBe('/legacy')
    navigateSpace('', 'push')
    expect(location.pathname + location.search).toBe('/spaces?perf=1')
    navigateSpace('design', 'push')
    expect(location.pathname).toBe('/spaces/design')
    expect(readSpaceRoute().path).toBe('design')
    navigateSpace('/work/a & b', 'push')
    expect(readSpaceRoute().path).toBe('/work/a & b')
    expect(location.pathname).toBe('/')
    const length = history.length
    navigateSpace('/work/a & b', 'push')
    expect(history.length).toBe(length)
  })

  it('prefers the source repository and leaves the address untouched on popstate', () => {
    const repo = 'https://example.org/demo.git'
    navigateSpace('/clone', 'replace', repo)
    expect(readSpaceRoute()).toEqual({ repo, path: '' })
    navigateSpace('/clone', 'pop')
    expect(readSpaceRoute().repo).toBe(repo)
    navigateSpace('', 'push')
    expect(readSpaceRoute()).toEqual({ repo: '', path: '' })
  })
})
