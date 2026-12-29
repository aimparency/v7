import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createTestingPinia } from '@pinia/testing'
import ProjectSettingsModal from '../ProjectSettingsModal.vue'
import { useDataStore } from '../../stores/data'
import { useProjectStore } from '../../stores/project-store'
import { useUIModalStore } from '../../stores/ui/modal-store'

const mergeSpaceMock = vi.hoisted(() => vi.fn())
const { listMock, registerMock, unregisterMock, discoverMock, policy } = vi.hoisted(() => ({
  listMock: vi.fn(),
  registerMock: vi.fn().mockResolvedValue({}),
  unregisterMock: vi.fn().mockResolvedValue({ removed: true }),
  discoverMock: vi.fn(),
  policy: {
    autonomyMode: 'supervised',
    preferredAgentType: null,
    sessionLeaseMinutes: 60,
    autoConnectToExistingSession: true,
    restoreSupervisorStateOnSessionRestart: true,
    requireCommitBeforeCompact: true,
    askForHumanOn: ['network']
  }
}))

vi.mock('../../trpc', () => ({
  trpc: {
    project: {
      getMeta: { query: vi.fn().mockResolvedValue(null) },
      discoverLocalProjects: { query: discoverMock }
    },
    space: { mergeIdeaSpace: { mutate: mergeSpaceMock } },
    watchdog: {
      getRuntimeState: { query: vi.fn().mockResolvedValue({ updatedAt: 0, agents: {} }) },
      getAutonomyPolicy: { query: vi.fn().mockResolvedValue(policy) },
      updateAutonomyPolicy: { mutate: vi.fn().mockResolvedValue({}) }
    },
    linkedRepo: {
      list: { query: listMock },
      register: { mutate: registerMock },
      unregister: { mutate: unregisterMock }
    }
  }
}))

const SELF_BOWMAN = '/test/project/.bowman'
const SIBLING = { path: '/test/sibling', bowmanPath: '/test/sibling/.bowman', sourceRoot: '/test' }
const SELF = { path: '/test/project', bowmanPath: SELF_BOWMAN, sourceRoot: '/test' }

function mountModal(statuses: unknown[] = []) {
  const meta = { name: 'P', color: '#007acc', statuses }
  const pinia = createTestingPinia({
    createSpy: vi.fn,
    initialState: {
      'ui-modal': { showSettingsModal: true },
      'ui-project': { projectPath: SELF_BOWMAN },
      data: { meta }
    }
  })
  const wrapper = mount(ProjectSettingsModal, { global: { plugins: [pinia] } })
  const dataStore = useDataStore(pinia)
  const projectStore = useProjectStore(pinia)
  dataStore.meta = meta as any
  projectStore.projectPath = SELF_BOWMAN
  return { wrapper, dataStore }
}

describe('ProjectSettingsModal linked repos', () => {
  beforeEach(() => {
    registerMock.mockClear()
    unregisterMock.mockClear()
    listMock.mockReset()
    discoverMock.mockReset()
  })

  it('lists registered repos and offers only unlinked discovered projects', async () => {
    listMock.mockResolvedValue([
      { repoId: 'r-sib', name: 'Sibling', localPath: SIBLING.bowmanPath, access: 'read', resolved: true }
    ])
    discoverMock.mockResolvedValue({ projects: [SELF, SIBLING], rootsScanned: ['/test'] })

    const { wrapper } = mountModal()
    await flushPromises()

    // The already-linked repo is listed by name.
    expect(wrapper.text()).toContain('Sibling')

    // Self and the already-linked sibling are both excluded → only the
    // placeholder option remains in the select.
    const optionValues = wrapper.find('.add-repo-row select').findAll('option').map((o) => o.element.value)
    expect(optionValues).toEqual([''])
  })

  it('shows how alive a checked-out space is, and when its folder moved', async () => {
    listMock.mockResolvedValue([
      { repoId: 'r-1', name: 'Kitchen', resolved: true, activity: { ideas: 9, open: 4 } },
      { repoId: 'r-2', name: 'Garden', resolved: true, missing: true },
      { repoId: 'r-3', name: 'Elsewhere', resolved: false }
    ])
    discoverMock.mockResolvedValue({ rootsScanned: [], projects: [] })
    const { wrapper } = mountModal()
    await flushPromises()
    const chips = wrapper.findAll('.linked-repo-chip').map(chip => chip.text())
    expect(chips).toEqual(['checked out · 4 open', 'folder moved', 'not here'])
    expect(wrapper.findAll('.linked-repo-chip')[1]!.classes()).toContain('unresolved')
  })

  it('registers a selected discovered project on Link', async () => {
    listMock.mockResolvedValue([]) // nothing linked yet
    discoverMock.mockResolvedValue({ projects: [SELF, SIBLING], rootsScanned: ['/test'] })

    const { wrapper } = mountModal()
    await flushPromises()

    // The sibling is offered (self excluded).
    const row = wrapper.findAll('.add-repo-row').find((r) => r.find('select').exists())!
    const select = row.find('select')
    expect(select.findAll('option').map((o) => o.element.value)).toContain(SIBLING.path)

    await select.setValue(SIBLING.path)
    await row.find('.add-repo-btn').trigger('click')
    await flushPromises()

    expect(registerMock).toHaveBeenCalledWith({ space: SELF_BOWMAN, targetPath: SIBLING.path })
  })

  it('loads initial instructions from meta and persists edits on Save', async () => {
    listMock.mockResolvedValue([])
    discoverMock.mockResolvedValue({ projects: [], rootsScanned: [] })

    const pinia = createTestingPinia({
      createSpy: vi.fn,
      initialState: {
        'ui-modal': { showSettingsModal: true },
        'ui-project': { projectPath: SELF_BOWMAN },
        data: { meta: { name: 'P', color: '#007acc', statuses: [], initialInstructions: 'work directly on main', supervisorGuidancePrefix: 'Improve this supervisor.' } }
      }
    })
    const wrapper = mount(ProjectSettingsModal, { global: { plugins: [pinia] } })
    const dataStore = useDataStore(pinia)
    const projectStore = useProjectStore(pinia)
    dataStore.meta = { name: 'P', color: '#007acc', statuses: [], initialInstructions: 'work directly on main', supervisorGuidancePrefix: 'Improve this supervisor.' } as any
    projectStore.projectPath = SELF_BOWMAN
    await flushPromises()

    const textarea = wrapper.find('textarea.instructions-input')
    expect(textarea.exists()).toBe(true)
    expect((textarea.element as HTMLTextAreaElement).value).toBe('work directly on main')
    const prefixTextarea = wrapper.find('textarea.supervisor-guidance-input')
    expect((prefixTextarea.element as HTMLTextAreaElement).value).toBe('Improve this supervisor.')

    await textarea.setValue('work directly on main, no PRs')
    await prefixTextarea.setValue('You can improve this system.')
    await wrapper.find('.btn-primary').trigger('click')
    await flushPromises()

    expect(dataStore.updateProjectMeta).toHaveBeenCalledWith(
      SELF_BOWMAN,
      expect.objectContaining({
        initialInstructions: 'work directly on main, no PRs',
        supervisorGuidancePrefix: 'You can improve this system.'
      })
    )
  })

  it('saves with Enter in any field, like Edit Idea, and closes', async () => {
    listMock.mockResolvedValue([])
    discoverMock.mockResolvedValue({ projects: [], rootsScanned: [] })
    const { wrapper, dataStore } = mountModal()
    await flushPromises()

    const subtitle = wrapper.find('input[placeholder="In one line, what this space is about"]')
    await subtitle.setValue('A garden of ideas')
    await subtitle.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(dataStore.updateProjectMeta).toHaveBeenCalledWith(SELF_BOWMAN, expect.objectContaining({ subtitle: 'A garden of ideas' }))
    expect(useUIModalStore().closeSettingsModal).toHaveBeenCalled()
  })

  it('keeps Enter for a field\'s own action instead of saving', async () => {
    listMock.mockResolvedValue([])
    discoverMock.mockResolvedValue({ projects: [], rootsScanned: [] })
    const { wrapper, dataStore } = mountModal()
    await flushPromises()

    await wrapper.find('input[placeholder="owner/repo or github.com URL"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(dataStore.updateProjectMeta).not.toHaveBeenCalled()
  })

  it('saves each status\'s prompts-reflection flag as an explicit boolean', async () => {
    listMock.mockResolvedValue([])
    discoverMock.mockResolvedValue({ projects: [], rootsScanned: [] })
    const statuses = [
      { key: 'implemented', color: '#00ff00', ongoing: false, promptsReflection: true },
      { key: 'open', color: '#ffffff', ongoing: true }
    ]
    const { wrapper, dataStore } = mountModal(statuses)
    await flushPromises()

    const [implemented, open] = wrapper.findAll('.status-flag input')
    expect((implemented!.element as HTMLInputElement).checked).toBe(true)
    await implemented!.setValue(false)
    await open!.setValue(true)
    await wrapper.find('.btn-primary').trigger('click')
    await flushPromises()

    expect(dataStore.updateProjectMeta).toHaveBeenCalledWith(SELF_BOWMAN, expect.objectContaining({
      statuses: [
        expect.objectContaining({ key: 'implemented', promptsReflection: false }),
        expect.objectContaining({ key: 'open', promptsReflection: true })
      ]
    }))
  })

  it('unregisters a repo after a confirm click', async () => {
    listMock.mockResolvedValue([
      { repoId: 'r-sib', name: 'Sibling', localPath: SIBLING.bowmanPath, access: 'read', resolved: true }
    ])
    discoverMock.mockResolvedValue({ projects: [SELF, SIBLING], rootsScanned: ['/test'] })

    const { wrapper } = mountModal()
    await flushPromises()

    const removeBtn = wrapper.find('.linked-repo-row .delete-btn')
    await removeBtn.trigger('click') // first click arms the confirm
    expect(unregisterMock).not.toHaveBeenCalled()

    await removeBtn.trigger('click') // second click confirms
    await flushPromises()

    expect(unregisterMock).toHaveBeenCalledWith({ space: SELF_BOWMAN, repoId: 'r-sib' })
  })

  it('previews the source, clears a stale preview, then confirms and retains imported statuses on Save', async () => {
    listMock.mockResolvedValue([])
    discoverMock.mockResolvedValue({ projects: [SELF, SIBLING], rootsScanned: ['/test'] })
    const status = { key: 'queued', color: '#123456' }
    const summary = { source: 'Sibling', destination: 'P', ideas: 2, archived: 1, phases: 3, statuses: [status] }
    mergeSpaceMock.mockResolvedValueOnce({ ...summary, state: 'preview', confirmationToken: 'stale' })
      .mockResolvedValueOnce({ ...summary, state: 'preview', confirmationToken: 'fresh' })
      .mockResolvedValueOnce({ ...summary, state: 'merged' })
    const { wrapper, dataStore } = mountModal()
    await flushPromises()
    const button = (label: string) => wrapper.findAll('button').find(candidate => candidate.text() === label)
    await button('Merge idea space')!.trigger('click')
    const source = wrapper.get('input[list]')
    await source.setValue('/test/other')
    await button('Preview merge')!.trigger('click')
    await flushPromises()
    expect(button('Confirm merge')).toBeDefined()

    await source.setValue(SIBLING.path)
    expect(button('Confirm merge')).toBeUndefined()
    await source.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(dataStore.updateProjectMeta).not.toHaveBeenCalled()
    expect(wrapper.text()).toMatch(/Copy 2 active ideas, 1 archived idea,\s+and 3 phases/)
    await button('Confirm merge')!.trigger('click')
    await flushPromises()
    expect(mergeSpaceMock).toHaveBeenLastCalledWith({
      space: SELF_BOWMAN, sourceSpace: SIBLING.path, confirmationToken: 'fresh'
    })
    expect(wrapper.text()).toContain('Merged Sibling into P.')
    await wrapper.get('.btn-primary').trigger('click')
    await flushPromises()
    expect(dataStore.updateProjectMeta).toHaveBeenCalledWith(SELF_BOWMAN, expect.objectContaining({
      statuses: [expect.objectContaining(status)]
    }))
  })
})
