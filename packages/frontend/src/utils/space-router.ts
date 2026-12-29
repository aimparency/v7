import { isSpaceSlug } from 'shared'

export type Navigation = 'push' | 'replace' | 'pop'

/** Both / and /spaces open the list. A Git URL takes precedence over its local clone. */
export function readSpaceRoute(url = new URL(window.location.href)) {
  const slug = /^\/spaces\/([^/]+)\/?$/.exec(url.pathname)?.[1] ?? ''
  const repo = url.searchParams.get('repo') || ''
  const path = isSpaceSlug(slug) ? slug : url.searchParams.get('project') || url.searchParams.get('path') || ''
  return { repo, path: repo ? '' : path }
}

export function navigateSpace(path: string, navigation: Navigation, repo = '') {
  if (navigation === 'pop') return
  const url = new URL(window.location.href)
  const hosted = isSpaceSlug(path)
  url.pathname = !path ? '/spaces' : hosted ? `/spaces/${path}` : '/'
  url.searchParams.delete('path')
  if (path && !hosted) url.searchParams.set('project', path)
  else url.searchParams.delete('project')
  if (repo) url.searchParams.set('repo', repo)
  else url.searchParams.delete('repo')
  if (url.href === window.location.href) return
  if (navigation === 'push') window.history.pushState({}, '', url)
  else window.history.replaceState(window.history.state, '', url)
}
