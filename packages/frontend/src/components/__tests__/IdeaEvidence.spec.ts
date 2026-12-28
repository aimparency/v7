import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import IdeaEvidence from '../IdeaEvidence.vue'
import { ciEvidence } from '../../utils/ci-evidence'

const sha = 'a'.repeat(40)
const comment = 'CI: https://github.com/owner/project/actions/runs/123 ' + sha
const run = { id: 123, repository: { full_name: 'owner/project' }, head_sha: sha, status: 'completed', conclusion: 'success' }
afterEach(() => { vi.unstubAllGlobals() })

it('ignores ambiguous, incomplete and non-GitHub claims', () => {
  for (const invalid of [comment + '\n' + comment, comment.slice(0, -1), comment.replace('github.com', 'other.com'), 'Passed tests']) {
    expect(ciEvidence(invalid)).toBeNull()
  }
})

it.each([
  [{}, 'verified-good'],
  [{ conclusion: 'failure' }, 'verified-bad'],
  [{ conclusion: 'cancelled' }, 'unverifiable'],
  [{ status: 'in_progress' }, 'unverifiable'],
  [{ head_sha: 'b'.repeat(40) }, 'unverifiable'],
  [{ repository: { full_name: 'other/project' } }, 'unverifiable'],
  [{ id: 124 }, 'unverifiable']
] as const)('checks only on request and binds the verdict to the evidence %o', async (changes, verdict) => {
  const request = vi.fn().mockResolvedValue(Response.json({ ...run, ...changes }))
  vi.stubGlobal('fetch', request)
  const wrapper = mount(IdeaEvidence, { props: { comment } })
  expect(request).not.toHaveBeenCalled()
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(request).toHaveBeenCalledWith('https://api.github.com/repos/owner/project/actions/runs/123',
    expect.objectContaining({ credentials: 'omit', redirect: 'error' }))
  expect(wrapper.text()).toContain(verdict)
  await wrapper.setProps({ comment: comment.replace('123', '456') })
  expect(wrapper.text()).not.toContain(verdict)
})

it('allows retry after an unavailable check', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(Response.json(run)))
  const wrapper = mount(IdeaEvidence, { props: { comment } })
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('unverifiable')
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('verified-good')
})
