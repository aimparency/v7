import { defineStore } from 'pinia'
import type { Hint } from 'shared'
import {
  normalizeProjectPath,
  relocateProjectInHistory,
  removeProjectFromHistoryEntries,
  setProjectFailureState,
  upsertProjectHistory,
  type ProjectHistoryEntry,
  type SpaceIdentity
} from './ui/project-helpers'
import { hasAccounts } from '../utils/runtime-config'
import { navigateSpace, readSpaceRoute, type Navigation } from '../utils/space-router'

// Without login the person at the machine runs agents and loops.
const localTools = () => !hasAccounts()

export const useProjectStore = defineStore('project', {
  state: () => ({
    projectPath: readSpaceRoute().path,
    connectionStatus: 'connecting' as 'connecting' | 'connected' | 'no connection',
    projectHistory: JSON.parse(localStorage.getItem('aimparency-project-history') || '[]') as ProjectHistoryEntry[],
    currentView: 'graph' as 'columns' | 'graph' | 'voice',
    showWatchdog: localTools() && localStorage.getItem('aimparency-show-watchdog') === 'true',
    watchdogMaximized: false,
    // Never both: the watchdog wins when both were left open.
    showLoop: localTools() && localStorage.getItem('aimparency-show-loop') === 'true' && localStorage.getItem('aimparency-show-watchdog') !== 'true',
    loopMaximized: false,
    loopHasHumanRequests: false,
    showLoopActionsOverlay: false,
    // Terminal-only mode: hides ALL chrome (both headers, tabs, footer) and
    // renders just the active terminal full-bleed, with a floating exit button.
    // Persisted so a reload restores the fullscreen session view (see App.vue watch).
    terminalFullscreen: localStorage.getItem('aimparency-terminal-fullscreen') === 'true',
    keyboardHints: [] as Hint[]
  }),

  getters: {
    isInProjectSelection: (state) => !state.projectPath
  },

  actions: {
    // The address bar names the open project: /spaces/<slug> for a space of this
    // server, ?project=<path> for a directory of this machine.
    setProjectPath(path: string, navigation: Navigation = 'replace', repo = '') {
      const cleanPath = normalizeProjectPath(path)
      this.projectPath = cleanPath
      navigateSpace(cleanPath, navigation, repo)
      if (cleanPath) {
        localStorage.setItem('aimparency-project-path', cleanPath)
      } else {
        localStorage.removeItem('aimparency-project-path')
      }
    },

    addProjectToHistory(path: string, identity: SpaceIdentity = {}) {
      this.projectHistory = upsertProjectHistory(this.projectHistory, path, Date.now(), identity)
      localStorage.setItem('aimparency-project-history', JSON.stringify(this.projectHistory))
    },

    relocateProjectInHistory(from: string, to: string, identity: SpaceIdentity = {}) {
      this.projectHistory = relocateProjectInHistory(this.projectHistory, from, to, identity)
      localStorage.setItem('aimparency-project-history', JSON.stringify(this.projectHistory))
    },

    removeProjectFromHistory(path: string) {
      this.projectHistory = removeProjectFromHistoryEntries(this.projectHistory, path)
      localStorage.setItem('aimparency-project-history', JSON.stringify(this.projectHistory))
    },

    markProjectAsFailed(path: string) {
      this.projectHistory = setProjectFailureState(this.projectHistory, path, true)
      localStorage.setItem('aimparency-project-history', JSON.stringify(this.projectHistory))
    },

    clearProjectFailure(path: string) {
      this.projectHistory = setProjectFailureState(this.projectHistory, path, false)
      localStorage.setItem('aimparency-project-history', JSON.stringify(this.projectHistory))
    },

    setConnectionStatus(status: typeof this.connectionStatus) {
      this.connectionStatus = status
    },

    setCurrentView(view: 'columns' | 'graph' | 'voice') {
      this.currentView = view
    },

    setKeyboardHints(hints: Hint[]) {
      this.keyboardHints = hints
    }
  }
})
