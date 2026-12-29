import { beforeEach, describe, it, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createTestingPinia } from '@pinia/testing'
import { nextTick } from 'vue'
import App from '../App.vue'
import { useProjectStore } from '../stores/project-store'
import { useUIModalStore } from '../stores/ui/modal-store'

const { mockTrpc } = vi.hoisted(() => ({
  mockTrpc: {
    project: {
      buildSearchIndex: { mutate: vi.fn() },
      discoverLocalProjects: { query: vi.fn().mockResolvedValue({ rootsScanned: [], projects: [] }) },
      inspectPath: { query: vi.fn().mockResolvedValue({ bowmanExists: false }) },
      getMeta: { query: vi.fn().mockResolvedValue({ name: 'Test', color: '#007acc', rootPhaseIds: [] }) },
      onUpdate: { subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })) }
    },
    idea: {
      list: { query: vi.fn().mockResolvedValue([]) }
    }
  }
}))

const { mockRuntimeConfig } = vi.hoisted(() => ({
  mockRuntimeConfig: {
    voiceEnabled: false
  }
}))

vi.mock('../trpc', () => ({
  trpc: mockTrpc
}))

vi.mock('../utils/runtime-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/runtime-config')>()
  return {
    ...actual,
    getRuntimeConfig: () => mockRuntimeConfig
  }
})

const { loadPanel, focusWorker } = vi.hoisted(() => ({ loadPanel: vi.fn(), focusWorker: vi.fn() }))
vi.mock('../components/WatchdogPanel.vue', () => {
  loadPanel()
  return { __esModule: true, default: { name: 'WatchdogPanel', template: '<div />', methods: { focusWorker } } }
})

describe('App', () => {
  beforeEach(() => {
    mockRuntimeConfig.voiceEnabled = false
  })

  it('loads the watchdog panel on demand and focuses the worker after it mounts', async () => {
    const wrapper = mount(App, {
      global: {
        plugins: [createTestingPinia({ createSpy: vi.fn })],
        stubs: { ProjectSelectionView: true, ColumnsView: true, GraphViewWrapper: true }
      }
    })
    try {
      const project = useProjectStore()
      project.projectPath = '/workspaces/terminal'
      await flushPromises()
      expect(loadPanel).not.toHaveBeenCalled()
      project.showWatchdog = true
      await nextTick()
      await vi.waitFor(() => expect(focusWorker).toHaveBeenCalledTimes(1))
      expect(loadPanel).toHaveBeenCalledTimes(1)
      project.showWatchdog = false
      await nextTick()
    } finally {
      wrapper.unmount()
      localStorage.removeItem('aimparency-show-watchdog')
    }
  })

  it('hides voice controls by default', async () => {
    const wrapper = mount(App, {
      global: {
        plugins: [createTestingPinia({
          createSpy: vi.fn,
        })],
        stubs: {
          WatchdogPanel: true,
          ColumnsView: true,
          GraphViewWrapper: true,
          VoiceView: true,
          PhaseCreationModal: true,
          IdeaCreationModal: true,
          IdeaEditModal: true,
          IdeaSearchModal: true,
          PhaseSearchModal: true,
          ConsistencyModal: true,
          ProjectSettingsModal: true,
          ProjectSelectionView: true
        }
      }
    })

    const projectStore = useProjectStore()
    projectStore.projectPath = '/workspaces/aimparency-demo'
    await nextTick()

    expect(wrapper.text()).not.toContain('Voice')
    expect(wrapper.text()).not.toContain('voice mode')
  })

  it('shows voice controls when runtime config enables them', async () => {
    mockRuntimeConfig.voiceEnabled = true

    const wrapper = mount(App, {
      global: {
        plugins: [createTestingPinia({
          createSpy: vi.fn,
        })],
        stubs: {
          WatchdogPanel: true,
          ColumnsView: true,
          GraphViewWrapper: true,
          VoiceView: true,
          PhaseCreationModal: true,
          IdeaCreationModal: true,
          IdeaEditModal: true,
          IdeaSearchModal: true,
          PhaseSearchModal: true,
          ConsistencyModal: true,
          ProjectSettingsModal: true,
          ProjectSelectionView: true
        }
      }
    })

    const projectStore = useProjectStore()
    projectStore.projectPath = '/workspaces/aimparency-demo'
    await nextTick()

    expect(wrapper.text()).toContain('Voice')
  })

  it('mounts renders properly', () => {
    const wrapper = mount(App, {
      global: {
        plugins: [createTestingPinia({
          createSpy: vi.fn,
        })],
        stubs: {
          // Stub complex components if needed to speed up test
          WatchdogPanel: true,
          Column: true,
          GraphView: true,
          VoiceAgent: true
        }
      }
    })
    // Expect project name or something from the UI
    expect(wrapper.exists()).toBe(true)
  })

  it('shows the project and its root once in the header', async () => {
    const wrapper = mount(App, {
      global: {
        plugins: [createTestingPinia({
          createSpy: vi.fn,
        })],
        stubs: {
          WatchdogPanel: true,
          ColumnsView: true,
          GraphViewWrapper: true,
          VoiceView: true,
          PhaseCreationModal: true,
          IdeaCreationModal: true,
          IdeaEditModal: true,
          IdeaSearchModal: true,
          PhaseSearchModal: true,
          ConsistencyModal: true,
          ProjectSettingsModal: true,
          ProjectSelectionView: true
        }
      }
    })

    const projectStore = useProjectStore()
    projectStore.projectPath = '/workspaces/aimparency-demo'
    await nextTick()

    expect(wrapper.find('.project-chip-value').text()).toBe('aimparency-demo')
    expect(wrapper.findAll('.project-path').map(path => path.text())).toEqual(['/workspaces/aimparency-demo'])
  })

  it('passes discovered projects into the selection screen', async () => {
    mockTrpc.project.discoverLocalProjects.query.mockResolvedValueOnce({
      rootsScanned: ['/workspaces'],
      projects: [
        {
          path: '/workspaces/demo',
          bowmanPath: '/workspaces/demo/.bowman',
          sourceRoot: '/workspaces'
        }
      ]
    })

    const wrapper = mount(App, {
      global: {
        plugins: [createTestingPinia({
          createSpy: vi.fn,
        })],
        stubs: {
          WatchdogPanel: true,
          ColumnsView: true,
          GraphViewWrapper: true,
          VoiceView: true,
          PhaseCreationModal: true,
          IdeaCreationModal: true,
          IdeaEditModal: true,
          IdeaSearchModal: true,
          PhaseSearchModal: true,
          ConsistencyModal: true,
          ProjectSettingsModal: true,
          ProjectSelectionView: {
            props: ['discoveredProjects', 'scannedRoots'],
            template: '<div>{{ discoveredProjects[0]?.path }}|{{ scannedRoots[0] }}</div>'
          }
        }
      }
    })

    await nextTick()
    await nextTick()

    expect(wrapper.text()).toContain('/workspaces/demo')
    expect(wrapper.text()).toContain('/workspaces')
  })

  it('keeps idea search mounted after a keepOpen selection', async () => {
    const callback = vi.fn()
    const wrapper = mount(App, {
      global: {
        plugins: [createTestingPinia({
          createSpy: vi.fn,
          stubActions: false
        })],
        stubs: {
          WatchdogPanel: true,
          ColumnsView: true,
          GraphViewWrapper: true,
          VoiceView: true,
          PhaseCreationModal: true,
          IdeaCreationModal: true,
          IdeaEditModal: true,
          IdeaSearchModal: {
            emits: ['select', 'close'],
            template: '<button class="emit-idea" @click="$emit(\'select\', { type: \'idea\', data: { id: \'a1\', text: \'Parent idea\', status: { state: \'open\' } }, keepOpen: true })">select idea</button>'
          },
          PhaseSearchModal: true,
          ConsistencyModal: true,
          ProjectSettingsModal: true,
          ProjectSelectionView: true
        }
      }
    })

    const modalStore = useUIModalStore()
    modalStore.showIdeaSearch = true
    modalStore.ideaSearchMode = 'pick'
    modalStore.ideaSearchCallback = callback
    await nextTick()

    await wrapper.find('.emit-idea').trigger('click')

    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ type: 'idea', keepOpen: true }))
    expect(modalStore.showIdeaSearch).toBe(true)
  })

  it('keeps phase search mounted after a keepOpen selection', async () => {
    const callback = vi.fn()
    const wrapper = mount(App, {
      global: {
        plugins: [createTestingPinia({
          createSpy: vi.fn,
          stubActions: false
        })],
        stubs: {
          WatchdogPanel: true,
          ColumnsView: true,
          GraphViewWrapper: true,
          VoiceView: true,
          PhaseCreationModal: true,
          IdeaCreationModal: true,
          IdeaEditModal: true,
          IdeaSearchModal: true,
          PhaseSearchModal: {
            emits: ['select', 'close'],
            template: '<button class="emit-phase" @click="$emit(\'select\', { type: \'phase\', data: { id: \'phase-1\', name: \'Release Prep\', parent: null }, keepOpen: true })">select phase</button>'
          },
          ConsistencyModal: true,
          ProjectSettingsModal: true,
          ProjectSelectionView: true
        }
      }
    })

    const modalStore = useUIModalStore()
    modalStore.showPhaseSearchPrompt = true
    modalStore.phaseSearchPromptCallback = callback
    await nextTick()

    await wrapper.find('.emit-phase').trigger('click')

    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ type: 'phase', keepOpen: true }))
    expect(modalStore.showPhaseSearchPrompt).toBe(true)
  })

  it('opens project selection with p; digits no longer open recent projects', async () => {
    const wrapper = mount(App, {
      global: {
        plugins: [createTestingPinia({
          createSpy: vi.fn,
          stubActions: false
        })],
        stubs: {
          WatchdogPanel: true,
          ColumnsView: true,
          GraphViewWrapper: true,
          VoiceView: true,
          PhaseCreationModal: true,
          IdeaCreationModal: true,
          IdeaEditModal: true,
          IdeaSearchModal: true,
          PhaseSearchModal: true,
          ConsistencyModal: true,
          ProjectSettingsModal: true,
          ProjectSelectionView: {
            props: ['projectHistory'],
            template: '<div class="project-selection-stub">{{ projectHistory.map((p) => p.path).join("|") }}</div>'
          }
        }
      }
    })

    const projectStore = useProjectStore()
    projectStore.projectPath = '/workspaces/current'
    projectStore.projectHistory = [
      { path: '/workspaces/one', lastOpened: 2, failedToLoad: false },
      { path: '/workspaces/two', lastOpened: 1, failedToLoad: false }
    ]
    await nextTick()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }))
    await nextTick()

    expect(projectStore.projectPath).toBe('')
    expect(wrapper.text()).toContain('/workspaces/one')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }))
    await nextTick()

    expect(projectStore.projectPath).toBe('')
  })

  it('returns to the open project when Escape cancels project selection', async () => {
    const wrapper = mount(App, {
      global: {
        plugins: [createTestingPinia({
          createSpy: vi.fn,
          stubActions: false
        })],
        stubs: {
          WatchdogPanel: true,
          ColumnsView: true,
          GraphViewWrapper: true,
          VoiceView: true,
          PhaseCreationModal: true,
          IdeaCreationModal: true,
          IdeaEditModal: true,
          IdeaSearchModal: true,
          PhaseSearchModal: true,
          ConsistencyModal: true,
          ProjectSettingsModal: true,
          ProjectSelectionView: {
            template: '<input class="project-input" />'
          }
        }
      }
    })

    const projectStore = useProjectStore()
    projectStore.projectPath = '/workspaces/current'
    await nextTick()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }))
    await nextTick()

    expect(projectStore.projectPath).toBe('')
    expect(wrapper.find('.project-input').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()

    expect(projectStore.projectPath).toBe('/workspaces/current')
  })
})
