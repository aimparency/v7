import { defineStore } from 'pinia'
import type { inferRouterOutputs } from '@trpc/server'
import type { AppRouter } from 'backend'
import type { Phase as BasePhase, Idea as BaseIdea, Connection } from 'shared'
import { calculateIdeaValues, defaultIdeaCost, fetchSpaceAtHost, fetchIdeasAtHost, INITIAL_STATES, intrinsicShares, spreadInflow, toProjectRoot } from 'shared'
import { trpc } from '../trpc'
import { followIdeaActivity } from '../utils/idea-activity-feed'
import { backendConnection } from '../utils/backend-connection'
import { perfLog } from '../utils/perf-log'
import { useUIStore } from './ui'
import { useMapStore } from './map'
import { useProjectStore } from './project-store'
import { useHistoryStore } from './history'
import { useToastStore } from './toast'
import { useViewerStore } from './viewer'
import { setProjectAccess } from '../utils/read-only'
import { hasAccounts } from '../utils/runtime-config'
import { clearIdeaSpaces, onReadOnlySpaceEdit, setIdeaSpace, setSpaceWritable } from '../utils/idea-spaces'
import { useUIModalStore } from './ui/modal-store'
import { spaceHostUrl, parseSpaceHost } from 'shared'
import { remoteSpace, remoteTrpc } from '../utils/remote-trpc'
import { serverLogin } from '../utils/server-logins'
import { roundOffset } from '../utils/autolayout'
import { withOwnOffers } from '../utils/own-offers'
import { keepIdeaSelection } from './ui/selection-anchor'

type RouterOutputs = inferRouterOutputs<AppRouter>
type ConsistencyIssue = RouterOutputs['spaceHealth']['checkConsistency']['issues'][number]
type UnreadableIdea = RouterOutputs['project']['loadIdeas']['unreadable'][number]
export type ConnectionPositionChange = { parentId: string, childId: string, relativePosition: [number, number] }

// Idea events arriving close together (a layout save rewrites hundreds of
// files) are applied in one pass: every applied change rebuilds the graph.
const remoteIdeaUpdates: (() => void)[] = []
let remoteIdeaFlush: ReturnType<typeof setTimeout> | null = null
export function flushRemoteIdeaUpdates() {
  if (remoteIdeaFlush) clearTimeout(remoteIdeaFlush)
  remoteIdeaFlush = null
  for (const update of remoteIdeaUpdates.splice(0)) update()
}
const applyRemoteIdeaUpdate = (apply: () => void) => {
  remoteIdeaUpdates.push(apply)
  remoteIdeaFlush ??= setTimeout(flushRemoteIdeaUpdates, 16)
}

const isMissingFileError = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  return /ENOENT|no such file or directory|Idea \S+ not found/.test(message)
}

// Neutral grey for black-box linked-repo nodes — they are opaque boundaries,
// not tinted by any internal idea's status. (Tinting by the linked repo's own
// meta color, when checked out, is a later refinement.)
const REPO_NODE_COLOR = '#9e9e9e'

// A linked space opened in place. Its ideas join the store's ideas (ideaSpaces
// says whose they are), and the UI treats them like the open space's own:
// `inPlace.space` is where requests about them go (its slug here, or its
// address on its own server), `inPlace.writable` whether the viewer may change
// them. Only when its server cannot be talked to that way are its ideas just
// loaded from its host, apart (`ideas`, with the values the space gives them).
type LinkedSpaceView =
  | { state: 'loading' }
  | { state: 'shown'; ideas: BaseIdea[]; ownValues: Map<string, number>; color?: string; inPlace?: { space: string; writable: boolean } }
  | { state: 'unavailable' }

// The subscriptions of the editable spaces opened in place, by repoId.
const spaceSubscriptions = new Map<string, { unsubscribe: () => void }>()

// Whether an origin is this very server's.
function isHere(origin: string): boolean {
  return [window.location.origin, useViewerStore().publicUrl].some(url => {
    try { return !!url && new URL(url).origin === origin } catch { return false }
  })
}

// Where requests about a space go, from its host address: this server (by its
// slug), or its own server (by its whole address), with the login this page
// holds there if any.
function spaceAt(host: string): { client: typeof trpc; space: string; address: string } | null {
  const parsed = parseSpaceHost(host)
  if (!parsed) return null
  if (isHere(parsed.origin)) return { client: trpc, space: parsed.slug, address: parsed.slug }
  return { client: remoteTrpc(parsed.origin) as unknown as typeof trpc, space: parsed.slug, address: spaceHostUrl(parsed) }
}

// A server that does not answer soon (down, or not one to talk to this way) is null.
function answered<T>(request: Promise<T>, ms = 8000): Promise<T | null> {
  return Promise.race([request.catch(() => null), new Promise<null>(resolve => setTimeout(() => resolve(null), ms))])
}

// A space offered to an idea and not yet accepted (notes.offers): shown to its
// proposer and to those who write this space, as an unconfirmed supporter.
export type SpaceOffer = inferRouterOutputs<AppRouter>['notes']['offers'][number]

// Ideas of an opened linked space get ids of their own in this space.
export const linkedIdeaNodeId = (repoId: string, ideaId: string) => `${repoId}:${ideaId}`
const UNREADABLE_NODE_COLOR = '#f85149'

// Extend Phase type with UI-only properties
export type Phase = BasePhase & {
  lastSelectedSubPhaseIndex?: number
}

export type PhaseLevelPhaseEntry = {
  type: 'phase'
  key: string
  phase: Phase
  parentPhaseId: string | null
  childIndex: number
}

export type PhaseLevelPlaceholderEntry = {
  type: 'placeholder'
  key: string
  parentPhaseId: string
  childIndex: number
}

export type PhaseLevelSeparatorEntry = {
  type: 'separator'
  key: string
  parentPhaseId: string | null
}

export type PhaseLevelEntry =
  | PhaseLevelPhaseEntry
  | PhaseLevelPlaceholderEntry
  | PhaseLevelSeparatorEntry

// Extend Idea type with UI-only properties
// Where an idea is shown in a list: under a parent idea or committed in a phase.
export type IdeaContext = { parentId: string } | { phaseId: string }

export type Idea = BaseIdea & {
  expanded?: boolean
}

// Type for creating new ideas (omits server-generated fields)
// Connections can be partial since backend provides defaults
export type IdeaCreationParams = Omit<BaseIdea, 'id' | 'incoming' | 'committedIn' | 'calculatedValue' | 'calculatedCost' | 'calculatedDoneCost' | 'calculatedPriority' | 'supportingConnections'> & {
  supportedIdeas?: string[]
  supportingConnections?: Array<{
    ideaId: string
    weight?: number
    relativePosition?: [number, number]
    hypothesis?: string
  }>
}

function getSortedPhasesByParentId(
  state: { phases: Record<string, Phase>, meta: any | null },
  parentId: string | null
): Phase[] {
  const childIds =
    parentId === null
      ? (state.meta?.rootPhaseIds || [])
      : (state.phases[parentId]?.childPhaseIds || [])

  return childIds
    .map((id: string) => state.phases[id])
    .filter((p: Phase | undefined): p is Phase => !!p)
}

function getOrderedSiblingIds(
  state: { phases: Record<string, Phase>, meta: any | null },
  parentId: string | null
): string[] {
  return parentId === null
    ? (state.meta?.rootPhaseIds || [])
    : (state.phases[parentId]?.childPhaseIds || [])
}

type PhaseColumn = {
  phases: Phase[]
  entries: PhaseLevelEntry[]
  selectableEntries: Array<PhaseLevelPhaseEntry | PhaseLevelPlaceholderEntry>
}

// Guards against cyclic parent/child data producing an endless column chain.
const MAX_PHASE_DEPTH = 64

// Builds every phase column in a single top-down pass. Column 0 holds the root
// phases; column N concatenates the children of all phases in column N-1, with
// a separator between parent groups and a placeholder for childless parents.
function buildPhaseColumns(state: { phases: Record<string, Phase>, meta: any | null }): PhaseColumn[] {
  const rootPhases = getSortedPhasesByParentId(state, null)
  const columns: PhaseColumn[] = []

  columns.push(toPhaseColumn(
    rootPhases,
    rootPhases.map((phase, index) => ({
      type: 'phase' as const,
      key: `phase:${phase.id}`,
      phase,
      parentPhaseId: null,
      childIndex: index
    }))
  ))

  for (let columnIndex = 1; columnIndex < MAX_PHASE_DEPTH; columnIndex++) {
    const parentColumnPhases = columns[columnIndex - 1]!.phases
    if (parentColumnPhases.length === 0) break

    const phases: Phase[] = []
    const entries: PhaseLevelEntry[] = []

    parentColumnPhases.forEach((parentPhase, parentIndex) => {
      if (parentIndex > 0) {
        entries.push({
          type: 'separator',
          key: `separator:${columnIndex}:${parentPhase.id}`,
          parentPhaseId: parentPhase.id
        })
      }

      const children = getSortedPhasesByParentId(state, parentPhase.id)
      if (children.length === 0) {
        entries.push({
          type: 'placeholder',
          key: `placeholder:${parentPhase.id}`,
          parentPhaseId: parentPhase.id,
          childIndex: 0
        })
        return
      }

      children.forEach((phase, childIndex) => {
        phases.push(phase)
        entries.push({
          type: 'phase',
          key: `phase:${phase.id}`,
          phase,
          parentPhaseId: parentPhase.id,
          childIndex
        })
      })
    })

    columns.push(toPhaseColumn(phases, entries))
  }

  return columns
}

function toPhaseColumn(phases: Phase[], entries: PhaseLevelEntry[]): PhaseColumn {
  return {
    phases,
    entries,
    selectableEntries: entries.filter((entry): entry is PhaseLevelPhaseEntry | PhaseLevelPlaceholderEntry => entry.type !== 'separator')
  }
}

// A floating idea has no phase commitment and no parent.
type ProjectUpdate = { type: string, id: string, projectPath: string, entity?: any, deleted?: boolean, previous?: unknown, origin?: string }
type ProjectAccess = { writable: boolean, reason: string | null, user: string | null, role: 'read' | 'write' | 'manage' | 'owner', serverAdmin: boolean }
const unrestrictedAccess = (): ProjectAccess => ({ writable: true, reason: null, user: null, role: 'owner', serverAdmin: true })
export type ProjectLoadStage = 'opening' | 'reading' | 'applying'
export type ProjectLoadHooks = {
  isCurrent?: () => boolean
  // Awaited, so the loading screen can paint before the next stretch of work.
  onProgress?: (stage: ProjectLoadStage) => void | Promise<void>
}

const isFloatingIdea = (idea: BaseIdea) => !idea.committedIn?.length && !idea.supportedIdeas?.length

export const useDataStore = defineStore('data', {
  state: () => ({
    phases: {} as Record<string, Phase>,
    ideas: {} as Record<string, Idea>,
    // Idea files the backend cannot load; shown as warning nodes in the graph.
    unreadableIdeas: [] as UnreadableIdea[],
    error: null as string | null,
    subscription: null as { unsubscribe: () => void } | null,
    
    // Floating ideas
    floatingIdeasIds: [] as string[],

    // Linked spaces opened in place, by repoId.
    linkedSpaceViews: {} as Record<string, LinkedSpaceView>,
    offers: [] as SpaceOffer[],
    // Ideas of spaces opened in place: their space's repoId.
    ideaSpaces: {} as Record<string, string>,
    
    // Calculated values
    calculatedValues: new Map<string, number>(),
    calculatedCosts: new Map<string, number>(),
    calculatedDoneCosts: new Map<string, number>(),
    calculatedPriorities: new Map<string, number>(),
    flowShares: new Map<string, number>(),
    flowValues: new Map<string, number>(),
    attributionShares: new Map<string, number>(),
    totalIntrinsicValue: 0,

    // Persistence Debounce
    saveTimeout: null as any,
    pendingConnectionPositions: new Map<string, ConnectionPositionChange>(), // by `parent>child`
    deletedIdeas: new Set<string>(),
    // Monotonic per-idea request order. A response may only replace local state
    // while it is still the newest request for that idea.
    ideaSyncRevisions: {} as Record<string, number>,
    // Phase reads and mutation responses use the same ordering guard.
    phaseSyncRevisions: {} as Record<string, number>,

    // Value Recalculation Debounce
    recalculateTimeout: null as any,

    // Consistency
    consistencyErrors: [] as string[],
    consistencyIssues: [] as ConsistencyIssue[],

    // Project Meta
    meta: null as BaseIdea['status'] | any | null, // ProjectMeta
    // Whether the open project's space may be changed here, and by whom
    // (project.getAccess; user is the account on a server with accounts)
    access: unrestrictedAccess(),
  }),

  getters: {
    getOrderedSiblingIds: (state) => (parentId: string | null): string[] => {
      return [...getOrderedSiblingIds(state, parentId)]
    },
    getPhaseSiblingIndex: (state) => (parentId: string | null, phaseId: string): number => {
      return getOrderedSiblingIds(state, parentId).indexOf(phaseId)
    },
    getPhasesByParentId: (state) => (parentId: string | null): Phase[] => {
      return getSortedPhasesByParentId(state, parentId)
    },
    // Cached: recomputed only when phases or root order change, not per lookup.
    phaseColumns: (state): PhaseColumn[] => buildPhaseColumns(state),
    getColumnEntries(): (level: number) => PhaseLevelEntry[] {
      return (level) => this.phaseColumns[level]?.entries ?? []
    },
    getSelectableColumnEntries(): (level: number) => Array<PhaseLevelPhaseEntry | PhaseLevelPlaceholderEntry> {
      return (level) => this.phaseColumns[level]?.selectableEntries ?? []
    },
    getActualPhasesForColumn(): (level: number) => Phase[] {
      return (level) => this.phaseColumns[level]?.phases ?? []
    },
    floatingIdeas(state): Idea[] {
      return state.floatingIdeasIds.map(id => state.ideas[id]).filter((a): a is Idea => !!a);
    }, 
    getFloatingIdeaByIndex() { 
      return (index: number) => this.floatingIdeas[index]
    }, 
    getIdeasForPhase: (state) => (phaseId: string): Idea[] => {
      const phase = state.phases[phaseId]
      if (!phase) return []
      return phase.commitments.map(ideaId => state.ideas[ideaId]).filter((a): a is Idea => !!a)
    },

    // Each space opened in place, calculated on its own: what its ideas keep of
    // the value flowing into the space, and their costs.
    inPlaceSpaceValues(state): Map<string, ReturnType<typeof calculateIdeaValues>> {
      const bySpace = new Map<string, Idea[]>()
      for (const idea of Object.values(state.ideas)) {
        const space = state.ideaSpaces[idea.id]
        if (space) bySpace.set(space, [...(bySpace.get(space) ?? []), idea as Idea])
      }
      return new Map([...bySpace].map(([space, ideas]) => [space, calculateIdeaValues(ideas)]))
    },

    getIdeaValue(state) {
      return (ideaId: string): number => {
        const space = state.ideaSpaces[ideaId]
        // An idea of a space opened in place takes its part of the space's inflow.
        const normalized = space
          ? (this.inPlaceSpaceValues.get(space)?.values.get(ideaId) || 0) * (state.calculatedValues.get(space) || 0)
          : state.calculatedValues.get(ideaId) || 0
        return normalized * state.totalIntrinsicValue
      }
    },

    getIdeaCost(state) {
      return (ideaId: string): number => {
        const space = state.ideaSpaces[ideaId]
        return (space ? this.inPlaceSpaceValues.get(space)?.costs : state.calculatedCosts)?.get(ideaId) || 0
      }
    },

    getIdeaPriority: (state) => (ideaId: string): number => {
      return state.calculatedPriorities.get(ideaId) || 0
    },

    getIdeaProgress: (state) => (ideaId: string): number => {
      const total = state.calculatedCosts.get(ideaId) || 0
      if (total === 0) return 0 // should never happen
      const done = state.calculatedDoneCosts.get(ideaId) || 0
      return done / total * 100
    },

    getStatuses: (state) => {
      return state.meta?.statuses || INITIAL_STATES
    },

    // Project cost settings (meta.json): what one unit of cost means, and the
    // cost new ideas start with.
    costUnit: (state): string => (state.meta?.costUnit ?? '').trim(),
    defaultCost: (state): number => defaultIdeaCost(state.meta),

    // The open space's own ideas, without those of spaces opened in place.
    ownIdeas(state): Idea[] {
      return Object.values(state.ideas).filter(idea => !state.ideaSpaces[idea.id]) as Idea[]
    },

    graphData(state) {
      const ideas = Object.values(state.ideas).filter(idea => !state.ideaSpaces[idea.id])
      const depthMap = new Map<string, number>()
      
      // Calculate depths (BFS)
      const queue: { id: string, depth: number }[] = []
      
      // Find roots (no parents)
      ideas.forEach(idea => {
        if (!idea.supportedIdeas || idea.supportedIdeas.length === 0) {
          depthMap.set(idea.id, 0)
          queue.push({ id: idea.id, depth: 0 })
        }
      })
      
      // Traverse down
      let visited = new Set<string>() // Prevent cycles
      while(queue.length > 0) {
        const { id, depth } = queue.shift()!
        if(visited.has(id)) continue
        visited.add(id)
        
        const idea = state.ideas[id]
        if (idea) {
          const incoming = idea.incoming || []
          incoming.forEach(childId => {
            // Assign max depth if multi-parent? For tree view, depth+1 is fine.
            // If already visited, we might update depth if we want longest path?
            // For now simple BFS is okay.
            if (!depthMap.has(childId)) {
              depthMap.set(childId, depth + 1)
              queue.push({ id: childId, depth: depth + 1 })
            }
          })
        }
      }

      const nodes = ideas.map(idea => ({
        id: idea.id,
        text: idea.text,
        status: idea.status.state,
        color: idea.color ?? undefined,
        depth: depthMap.get(idea.id) ?? 0,
        // Properties for force layout (mutable)
        x: 0, 
        y: 0, 
        vx: 0, 
        vy: 0,
        fx: null as number | null, // Fixed position
        fy: null as number | null,
        value: state.calculatedValues.get(idea.id) || 0, // Add value here for graph
        isRepo: false, // real idea node (vs. a black-box linked-repo node, below)
        host: undefined as string | undefined, // a linked space's address on its server (repo nodes, below)
        linked: false, // an idea of a linked space opened in place (read-only, below)
        spawnNear: undefined as string | undefined, // node a new node first appears next to
        unreadable: undefined as string | undefined, // load error of a warning node (below)
        pending: false, // a space offered and not accepted yet (below)
        space: undefined as string | undefined // the space opened in place an idea belongs to (below)
      }))

      const links: { source: string, target: string, type: 'hierarchy', relativePosition: [number, number], weight: number, share: number, flowValue: number, attributionShare: number }[] = []
      const unreadableIds = new Set(state.unreadableIdeas.map(entry => entry.id))

      ideas.forEach(idea => {
        // Draw links from Parent (idea) to Child (supportingConnections)
        if (idea.supportingConnections) {
            idea.supportingConnections.forEach(conn => {
            const childId = conn.ideaId
            // Verify child exists to avoid broken links (unreadable ones get warning nodes below)
            if (state.ideas[childId] || unreadableIds.has(childId)) {
                const share = state.flowShares.get(`${idea.id}->${childId}`) || 0
                const flowValue = state.flowValues.get(`${idea.id}->${childId}`) || 0
                links.push({
                  source: childId,
                  target: idea.id,
                  type: 'hierarchy',
                  relativePosition: [conn.relativePosition[0], conn.relativePosition[1]],
                  weight: conn.weight,
                  share,
                  flowValue,
                  attributionShare: state.attributionShares.get(`${idea.id}->${childId}`) || 0
                })
            }
            })
        }
      })

      // Unreadable idea files stay visible as warning nodes, with the links their
      // raw file still names, so a broken idea is never silently missing.
      state.unreadableIdeas.forEach(entry => {
        nodes.push({
          id: entry.id,
          text: `! ${entry.text ?? entry.id.slice(0, 8)}`,
          status: 'open',
          color: UNREADABLE_NODE_COLOR,
          depth: 0,
          x: 0,
          y: 0,
          vx: 0,
          vy: 0,
          fx: null as number | null,
          fy: null as number | null,
          value: 0,
          isRepo: false,
          host: undefined,
          linked: false,
          spawnNear: undefined,
          unreadable: entry.error,
          pending: false,
          space: undefined
        })
        entry.supportingIdeaIds.forEach(childId => {
          if (!state.ideas[childId] && !unreadableIds.has(childId)) return
          links.push({ source: childId, target: entry.id, type: 'hierarchy', relativePosition: [0, 0], weight: 1, share: 0, flowValue: 0, attributionShare: 0 })
        })
      })

      // Repo-level cross-repo links: render each referenced linked repo as ONE
      // black-box node (never its internal ideas). The repo is the supporter
      // (child) of the local idea, mirroring the supportingConnections direction
      // above (source=child/supporter, target=parent/supported). Value already
      // flows into these repo sink nodes via calculateIdeaValues' repo expansion
      // (the sink node is keyed by the repoId), so we reuse calculatedValues and
      // flowValues/flowShares keyed `${ideaId}->${repoId}` here.
      const linkedRepos = (state.meta?.linkedRepos ?? []) as Array<{ repoId: string; name?: string; host?: string }>
      const linkedRepoById = new Map(linkedRepos.map(repo => [repo.repoId, repo]))
      // Offered spaces join as unconfirmed supporters: drawn like a linked
      // space; value flows to them only for their proposer (withOwnOffers).
      const offeredById = new Map(state.offers.flatMap(offer => offer.offeredSpace ? [[offer.offeredSpace.repoId, offer.offeredSpace] as const] : []))
      for (const [repoId, space] of offeredById) if (!linkedRepoById.has(repoId)) linkedRepoById.set(repoId, space)
      const repoNodeIds = new Set<string>()
      // The ideas of a space opened in place: the store's own, or as loaded
      // apart from its host.
      const ideasInPlace = (repoId: string, view: LinkedSpaceView & { state: 'shown' }) => view.inPlace
        ? Object.values(state.ideas).filter(idea => state.ideaSpaces[idea.id] === repoId)
        : view.ideas
      ideas.forEach(idea => {
        const offered = state.offers
          .filter(offer => offer.ideaId === idea.id && offer.offeredSpace && !idea.supportingRepos?.some(edge => edge.repoId === offer.offeredSpace!.repoId))
          .map(offer => ({ repoId: offer.offeredSpace!.repoId, relativePosition: offer.relativePosition ?? [0, 1.5], weight: 1, pending: true }))
        const edges = [...(idea.supportingRepos ?? []).map(edge => ({ ...edge, pending: false })), ...offered]
        edges.forEach(edge => {
          const repoId = edge.repoId
          // One node per distinct linked repo, however many ideas lean on it;
          // none while it is open in place: its outline and ideas take its place.
          if (!repoNodeIds.has(repoId)) {
            repoNodeIds.add(repoId)
            const linked = linkedRepoById.get(repoId)
            const view = state.linkedSpaceViews[repoId]
            if (view?.state !== 'shown') {
              const name = linked?.name ?? `repo:${repoId.slice(0, 8)}`
              const pending = offeredById.has(repoId) && !linkedRepos.some(repo => repo.repoId === repoId)
              nodes.push({
                id: repoId,
                text: (view?.state === 'unavailable' ? `${name} (not available)` : name) + (pending ? ' · offered' : ''),
                status: 'open',
                // Neutral grey: a black box, not tinted by an internal idea's status.
                color: REPO_NODE_COLOR,
                depth: 0,
                x: 0,
                y: 0,
                vx: 0,
                vy: 0,
                fx: null as number | null,
                fy: null as number | null,
                value: state.calculatedValues.get(repoId) || 0,
                isRepo: true,
                host: linked?.host,
                linked: false,
                spawnNear: undefined,
                unreadable: undefined,
                pending,
                space: undefined
              })
            }
          }
          const share = state.flowShares.get(`${idea.id}->${repoId}`) || 0
          const flowValue = state.flowValues.get(`${idea.id}->${repoId}`) || 0
          const relativePosition: [number, number] = [edge.relativePosition?.[0] ?? 0, edge.relativePosition?.[1] ?? 0]
          const attributionShare = state.attributionShares.get(`${idea.id}->${repoId}`) || 0
          // One connection in the data. While the space is open in place it
          // is drawn from each of its ideas with intrinsic value, each with
          // its part of the flow.
          // An offered space is attached the same way as an accepted one.
          const view = state.linkedSpaceViews[repoId]
          const shown = view?.state === 'shown' ? view : undefined
          const contributors = shown ? intrinsicShares(ideasInPlace(repoId, shown) as Idea[]) : [[repoId, 1] as const]
          for (const [contributor, part] of contributors) {
            links.push({
              source: contributor === repoId ? repoId : shown?.inPlace ? contributor : linkedIdeaNodeId(repoId, contributor),
              target: idea.id,
              type: 'hierarchy',
              relativePosition,
              weight: (edge.weight ?? 1) * part,
              share: share * part,
              flowValue: flowValue * part,
              attributionShare: attributionShare * part
            })
          }
        })
      })

      // Linked spaces opened in place: their ideas take the space's node's
      // place and share out the value flowing into it. They are the store's
      // own, by their ids, connected as they are in their space; loaded apart,
      // they are read-only nodes of their own.
      for (const [repoId, view] of Object.entries(state.linkedSpaceViews)) {
        if (view.state !== 'shown' || !repoNodeIds.has(repoId)) continue
        const editable = !!view.inPlace
        const viewIdeas = ideasInPlace(repoId, view)
        const ownValues = (editable ? this.inPlaceSpaceValues.get(repoId)?.values : view.ownValues) ?? new Map<string, number>()
        const values = spreadInflow(state.calculatedValues.get(repoId) || 0, ownValues)
        const ids = new Set(viewIdeas.map(idea => idea.id))
        const nodeId = (id: string) => editable ? id : linkedIdeaNodeId(repoId, id)
        const host = linkedRepoById.get(repoId)?.host
        for (const idea of viewIdeas) {
          const id = nodeId(idea.id)
          nodes.push({
            id,
            text: idea.text,
            status: idea.status.state,
            color: idea.color ?? undefined,
            depth: 0,
            x: 0,
            y: 0,
            vx: 0,
            vy: 0,
            fx: null as number | null,
            fy: null as number | null,
            value: values.get(idea.id) || 0,
            isRepo: false,
            host: editable ? undefined : host,
            linked: !editable,
            space: repoId,
            spawnNear: repoId,
            unreadable: undefined,
            pending: false
          })
        }
        // Between the space's ideas: their connections, placed and weighted as stored.
        for (const idea of viewIdeas) {
          for (const connection of idea.supportingConnections ?? []) {
            if (!ids.has(connection.ideaId)) continue
            links.push({
              source: nodeId(connection.ideaId),
              target: nodeId(idea.id),
              type: 'hierarchy',
              relativePosition: editable ? [connection.relativePosition[0], connection.relativePosition[1]] : [0, 0],
              weight: editable ? connection.weight : 1,
              share: 0,
              flowValue: 0,
              attributionShare: 0
            })
          }
        }
      }

      return { nodes, links }
    }
  },

  actions: {
    // Opens a linked space in place, or closes it again. The browser loads it
    // from the server hosting it; that server may be down.
    async toggleLinkedSpace(repoId: string) {
      if (this.linkedSpaceViews[repoId]?.state === 'shown') {
        this.closeSpaceInPlace(repoId)
        delete this.linkedSpaceViews[repoId]
        return
      }
      const host = this.hostOfSpace(repoId)
      if (!host || this.linkedSpaceViews[repoId]?.state === 'loading') return
      this.linkedSpaceViews[repoId] = { state: 'loading' }
      try {
        if (await this.openSpaceInPlace(repoId, host)) return
        // Its server cannot be talked to: read once from its host. Its color only tints the outline, so the space opens without it.
        const [ideas, space] = await Promise.all([fetchIdeasAtHost(host), fetchSpaceAtHost(host).catch(() => undefined)])
        this.linkedSpaceViews[repoId] = { state: 'shown', ideas, ownValues: calculateIdeaValues(ideas).values, color: space?.color }
      } catch (error) {
        this.linkedSpaceViews[repoId] = { state: 'unavailable' }
        useToastStore().warning(`Not available: ${error instanceof Error ? error.message : String(error)}`)
      }
    },

    // A space opens like the open space itself: its ideas in the store, its
    // changes followed live, every request about them sent to it, on this
    // server or its own (with the login this page holds there, if any:
    // utils/server-logins.ts). Read-only for the viewer, changing it asks
    // for a login there (askToEditSpace). False when its server does not
    // answer that way: it is read once from its host instead.
    async openSpaceInPlace(repoId: string, host: string): Promise<boolean> {
      const target = spaceAt(host)
      if (!target) return false
      const { client, space, address } = target
      const access = await answered(client.project.getAccess.query({ space }))
      if (!access) return false
      const writable = access.writable
      const [scan, meta] = await Promise.all([client.project.loadIdeas.query({ space }), client.project.getMeta.query({ space })])
      if (meta.repoId && meta.repoId !== repoId) throw new Error(`${host} is another space now.`)
      for (const idea of scan.ideas) {
        this.ideaSpaces[idea.id] = repoId
        setIdeaSpace(idea.id, address)
        this.ideas[idea.id] = idea
      }
      setSpaceWritable(address, writable)
      this.linkedSpaceViews[repoId] = { state: 'shown', ideas: [], ownValues: new Map(), color: meta.color, inPlace: { space: address, writable } }
      spaceSubscriptions.get(repoId)?.unsubscribe()
      spaceSubscriptions.set(repoId, client.project.onUpdate.subscribe({ space }, {
        onData: async (data: ProjectUpdate) => {
          if (data.type !== 'idea' || this.linkedSpaceViews[repoId]?.state !== 'shown') return
          useHistoryStore().recordChange({ ...data, space: address }) // its edits here are undone like the open space's
          if (data.deleted) {
            this.removeIdeaLocally(data.id)
            return
          }
          const idea = (data.entity as BaseIdea | undefined) ?? await client.idea.get.query({ space, ideaId: data.id })
          this.ideaSpaces[idea.id] = repoId
          setIdeaSpace(idea.id, address)
          this.replaceIdea(idea.id, idea)
        },
        onError: (error: unknown) => console.warn(`Live updates of ${host} stopped`, error)
      }))
      return true
    },

    // A login at a space's server came or went: opened in place, the space
    // opens again, editable or read-only as that login may.
    async reopenSpacesAt(origin: string) {
      for (const [repoId, view] of Object.entries(this.linkedSpaceViews)) {
        if (view.state !== 'shown') continue
        const host = this.hostOfSpace(repoId)
        if (!host || parseSpaceHost(host)?.origin !== origin) continue
        this.closeSpaceInPlace(repoId)
        delete this.linkedSpaceViews[repoId]
        await this.toggleLinkedSpace(repoId)
      }
    },

    /** The address of a linked or offered space at its host. */
    hostOfSpace(repoId: string): string | undefined {
      return this.meta?.linkedRepos?.find((link: { repoId: string; host?: string }) => link.repoId === repoId)?.host
        ?? this.offers.find(offer => offer.offeredSpace?.repoId === repoId)?.offeredSpace?.host
    },

    // Closing a space opened in place takes its ideas out of the store.
    closeSpaceInPlace(repoId: string) {
      spaceSubscriptions.get(repoId)?.unsubscribe()
      spaceSubscriptions.delete(repoId)
      for (const [ideaId, space] of Object.entries(this.ideaSpaces)) {
        if (space !== repoId) continue
        delete this.ideas[ideaId]
        delete this.ideaSpaces[ideaId]
        setIdeaSpace(ideaId, null)
      }
    },

    closeSpacesInPlace() {
      for (const repoId of new Set([...spaceSubscriptions.keys(), ...Object.values(this.ideaSpaces)])) this.closeSpaceInPlace(repoId)
      this.ideaSpaces = {}
      clearIdeaSpaces()
    },

    /** Whether the viewer may change this idea: in its own space opened in place, or in the open space. */
    mayEditIdea(ideaId: string): boolean {
      const space = this.ideaSpaces[ideaId]
      if (space === undefined) return this.access.writable
      const view = this.linkedSpaceViews[space]
      return view?.state === 'shown' && view.inPlace?.writable === true
    },

    // Something is about to change in a space opened in place that the viewer
    // may not change. On another server where this page holds no login, one
    // is asked for (ConnectServerModal); otherwise the reason shows.
    askToEditSpace(repoId: string) {
      const host = this.hostOfSpace(repoId)
      const origin = host ? parseSpaceHost(host)?.origin : undefined
      const name = this.meta?.linkedRepos?.find((link: { repoId: string; name?: string }) => link.repoId === repoId)?.name
        ?? this.offers.find(offer => offer.offeredSpace?.repoId === repoId)?.offeredSpace?.name
      const toast = useToastStore()
      if (!host || !origin) return toast.info('This space is open read-only here.')
      if (isHere(origin)) return toast.info(`${name ? `“${name}”` : 'This space'} is open read-only for you: ask its owner for write access.`)
      const login = serverLogin(origin)
      if (login) return toast.info(`${name ? `“${name}”` : 'This space'} is read-only for ${login.account} at ${new URL(origin).host}: ask its owner there for write access.`)
      useUIModalStore().connectServer = { host, spaceName: name }
    },

    async ensureProjectMeta(projectPath: string, options: { force?: boolean } = {}) {
      if (!projectPath) return this.meta
      if (!options.force && this.meta) {
        return this.meta
      }

      const meta = await trpc.project.getMeta.query({ space: projectPath })
      this.meta = meta
      return meta
    },

    // Loads the whole phase tree in one request. The subscription keeps it in
    // sync afterwards.
    async loadAllPhases(projectPath: string) {
      if (!projectPath) return
      // Only phases known before the request can be stale: one that arrived
      // through the subscription meanwhile is newer than the list.
      const knownPhaseIds = Object.keys(this.phases)
      this.applyPhaseList(await trpc.phase.list.query({ space: projectPath }), knownPhaseIds)
    },

    applyPhaseList(phases: BasePhase[], knownPhaseIds: string[]) {
      const serverPhaseIds = new Set(phases.map((phase) => phase.id))
      for (const id of knownPhaseIds) {
        if (!serverPhaseIds.has(id)) delete this.phases[id]
      }
      for (const phase of phases) {
        this.replacePhaseIfCurrent(phase.id, phase, this.beginPhaseSync(phase.id))
      }
    },

    async loadPhaseById(projectPath: string, phaseId: string, options: { force?: boolean } = {}): Promise<Phase | null> {
      if (!projectPath || !phaseId) return null
      if (!options.force && this.phases[phaseId]) {
        return this.phases[phaseId] ?? null
      }

      const revision = this.beginPhaseSync(phaseId)
      try {
        const phase = await trpc.phase.get.query({ space: projectPath, phaseId })
        this.replacePhaseIfCurrent(phase.id, phase, revision)
        return this.phases[phase.id] ?? null
      } catch (error) {
        console.error(`Failed to load phase ${phaseId}:`, error)
        return null
      }
    },

    recalculateValues() {
        if (this.recalculateTimeout) clearTimeout(this.recalculateTimeout)
        
        this.recalculateTimeout = setTimeout(() => this.recalculateValuesNow(), 50)
    },

    recalculateValuesNow() {
        if (this.recalculateTimeout) clearTimeout(this.recalculateTimeout)
        this.recalculateTimeout = null;
        const result = calculateIdeaValues(withOwnOffers(this.ownIdeas, this.offers), this.defaultCost);
        this.calculatedValues = result.values;
        this.calculatedCosts = result.costs;
        this.calculatedDoneCosts = result.doneCosts;
        this.calculatedPriorities = result.priorities;
        this.flowShares = result.flowShares;
        this.flowValues = result.flowValues;
        this.attributionShares = result.attributionShares;
        this.totalIntrinsicValue = result.totalIntrinsic;
    },

    
    async createAndSelectPhase(projectPath: string, phaseData: Omit<Phase, 'id'>, columnIndex: number) {
      if (!projectPath) return;
      
      // The subscription applies the new phase and its owner before the mutation resolves.
      const { id: newPhaseId } = await trpc.phase.create.mutate({ space: projectPath, phase: phaseData });

      const uiStore = useUIStore();
      const newEntries = this.getSelectableColumnEntries(columnIndex);
      const newPhaseIndex = newEntries.findIndex((entry) => entry.type === 'phase' && entry.phase.id === newPhaseId);

      if (newPhaseIndex !== -1) {
          uiStore.selectPhase(columnIndex, newPhaseIndex);
      }

      if (columnIndex >= uiStore.maxColumn) {
          uiStore.ensureMaxColumn(columnIndex + 1);
      }
    },


    // Removed multi-column helper methods - now handled by teleport system

    // Helper to replace phase while preserving UI-only properties
    replacePhase(phaseId: string, newPhase: BasePhase) {
      const oldPhase = this.phases[phaseId]
      const oldSelectedSubPhaseIndex = oldPhase?.lastSelectedSubPhaseIndex

      // Replace with new data
      this.phases[phaseId] = {
        ...(newPhase as Phase),
        childPhaseIds: newPhase.childPhaseIds || []
      }

      if (oldSelectedSubPhaseIndex !== undefined) {
        this.phases[phaseId].lastSelectedSubPhaseIndex = oldSelectedSubPhaseIndex
      }
    },

    // Helper to replace idea while preserving UI-only properties
    replaceIdea(ideaId: string, newIdea: BaseIdea) {
      const oldIdea = this.ideas[ideaId]
      const oldExpanded = oldIdea?.expanded ?? false

      // NORMALIZE: Ensure supportingConnections exists if incoming is present (server backward compatibility)
      if (!newIdea.supportingConnections && newIdea.incoming) {
        newIdea.supportingConnections = newIdea.incoming.map(id => ({ 
            ideaId: id, 
            weight: 1, 
            relativePosition: [0, 0] as [number, number] 
        }))
      }

      // Replace with new data
      this.ideas[ideaId] = Object.assign({ expanded: false }, newIdea) as Idea

      // Restore validated UI state
      this.ideas[ideaId].expanded = oldExpanded

      // Initialize calculated values from backend injection (Optimistic Display)
      if (newIdea.calculatedValue !== undefined) {
        this.calculatedValues.set(ideaId, newIdea.calculatedValue)
      }
      if (newIdea.calculatedCost !== undefined) {
        this.calculatedCosts.set(ideaId, newIdea.calculatedCost)
      }
      if (newIdea.calculatedDoneCost !== undefined) {
        this.calculatedDoneCosts.set(ideaId, newIdea.calculatedDoneCost)
      }
      if (newIdea.calculatedPriority !== undefined) {
        this.calculatedPriorities.set(ideaId, newIdea.calculatedPriority)
      }
    },

    beginIdeaSync(ideaId: string): number {
      const revision = (this.ideaSyncRevisions[ideaId] ?? 0) + 1
      this.ideaSyncRevisions[ideaId] = revision
      return revision
    },

    replaceIdeaIfCurrent(ideaId: string, newIdea: BaseIdea, revision: number): boolean {
      if (this.ideaSyncRevisions[ideaId] !== revision) return false
      this.replaceIdea(ideaId, newIdea)
      return true
    },

    beginPhaseSync(phaseId: string): number {
      const revision = (this.phaseSyncRevisions[phaseId] ?? 0) + 1
      this.phaseSyncRevisions[phaseId] = revision
      return revision
    },

    replacePhaseIfCurrent(phaseId: string, newPhase: BasePhase, revision: number): boolean {
      if (this.phaseSyncRevisions[phaseId] !== revision) return false
      this.replacePhase(phaseId, newPhase)
      return true
    },

    async createFloatingIdea(projectPath: string, idea: IdeaCreationParams, inheritColorFrom?: string): Promise<{id: string}> {
      try {
        const newIdea = await trpc.idea.createFloatingIdea.mutate({
          space: projectPath,
          idea,
          inheritColorFrom
        })

        this.ideas[newIdea.id] = newIdea
        // Created from an idea of a space opened in place: it is that space's.
        const space = inheritColorFrom ? this.ideaSpaces[inheritColorFrom] : undefined
        if (space) {
          this.ideaSpaces[newIdea.id] = space
          setIdeaSpace(newIdea.id, (this.linkedSpaceViews[space] as { inPlace?: { space: string } } | undefined)?.inPlace?.space ?? null)
          return newIdea
        }

        // Add to floating list if it matches criteria (it should)
        // Add to START of list (if sorted by date desc?) or END? 
        // list-ideas default sort is probably filesystem order or date? 
        // Let's prepend for now as "newest".
        if (!this.floatingIdeasIds.includes(newIdea.id)) {
          this.floatingIdeasIds.unshift(newIdea.id);
        }
        
        this.recalculateValues();

        return newIdea // Returns { id: string }
      } catch (error) {
        console.error('Failed to create idea:', error)
        throw error
      }
    },

    async createSubIdea(projectPath: string, parentIdeaId: string, idea: IdeaCreationParams, positionInParent?: number, weight: number = 1): Promise<{id: string}> {
      try {
        const newIdea = await trpc.idea.createSubIdea.mutate({
          space: projectPath,
          parentIdeaId,
          idea,
          positionInParent,
          weight
        })

        // Reload parent idea to get updated connections
        const parentIdea = await trpc.idea.get.query({ space: projectPath, ideaId: parentIdeaId })
        if (parentIdea) {
          this.replaceIdea(parentIdeaId, parentIdea)
        }

        // Reload child idea to get updated supportedIdeas array
        // This ensures it doesn't appear in floating ideas
        const updatedChildIdea = await trpc.idea.get.query({ space: projectPath, ideaId: newIdea.id })
        if (updatedChildIdea) {
          this.replaceIdea(newIdea.id, updatedChildIdea)
        }
        
        this.recalculateValues();

        return newIdea // Returns { id: string }
      } catch (error) {
        console.error('Failed to create sub-idea:', error)
        throw error
      }
    }, 

    async createCommittedIdea(projectPath: string, phaseId: string, idea: IdeaCreationParams, insertionIndex?: number): Promise<{id: string}> {
      try {
        const newIdea = await trpc.idea.createIdeaInPhase.mutate({
          space: projectPath,
          phaseId,
          idea,
          insertionIndex
        })

        this.ideas[newIdea.id] = newIdea
        this.recalculateValues();

        return newIdea
      } catch (error) {
        console.error('Failed to create idea in phase:', error)
        throw error
      }
    },

    async updateIdea(projectPath: string, ideaId: string, updates: Partial<Omit<Idea, 'id'>>): Promise<void> {
      const revision = this.beginIdeaSync(ideaId)
      try {
        const updatedIdea = await trpc.idea.update.mutate({
          space: projectPath,
          ideaId,
          idea: updates
        })

        // Update local state
        if (this.replaceIdeaIfCurrent(ideaId, updatedIdea, revision)) {
          this.recalculateValues();
        }
      } catch (error) {
        console.error('Failed to update idea:', error)
        throw error
      }
    },

    async updateConnectionDetails(
      projectPath: string,
      parentId: string,
      childId: string,
      updates: Pick<Connection, 'weight' | 'hypothesis' | 'reflection'>
    ): Promise<void> {
      const parent = this.ideas[parentId]
      if (!parent) throw new Error(`Parent idea ${parentId} is not loaded`)
      const connectionIndex = parent.supportingConnections.findIndex(connection => connection.ideaId === childId)
      if (connectionIndex < 0) throw new Error(`Connection ${parentId} -> ${childId} does not exist`)

      const originalParent = parent
      const updatedConnections = parent.supportingConnections.map((connection, index) => (
        index === connectionIndex ? { ...connection, ...updates } : connection
      ))
      this.replaceIdea(parentId, { ...parent, supportingConnections: updatedConnections })
      this.recalculateValues()

      try {
        const updatedParent = await trpc.idea.update.mutate({
          space: projectPath,
          ideaId: parentId,
          idea: { supportingConnections: updatedConnections }
        })
        this.replaceIdea(parentId, updatedParent)
        this.recalculateValues()
      } catch (error) {
        this.replaceIdea(parentId, originalParent)
        this.recalculateValues()
        throw error
      }
    },

    async removeConnection(projectPath: string, parentId: string, childId: string): Promise<void> {
      const parent = this.ideas[parentId]
      const child = this.ideas[childId]
      if (!parent || !child) throw new Error(`Connection endpoints ${parentId} -> ${childId} are not loaded`)

      const originalParent = parent
      const originalChild = child
      const updatedConnections = parent.supportingConnections.filter(connection => connection.ideaId !== childId)
      const updatedSupportedIdeas = child.supportedIdeas.filter(id => id !== parentId)
      this.replaceIdea(parentId, { ...parent, supportingConnections: updatedConnections })
      this.replaceIdea(childId, { ...child, supportedIdeas: updatedSupportedIdeas })
      this.recalculateValues()

      try {
        // The change events bring the persisted state of both ideas.
        await trpc.idea.disconnect.mutate({ space: projectPath, parentIdeaId: parentId, childIdeaId: childId })
      } catch (error) {
        this.replaceIdea(parentId, originalParent)
        this.replaceIdea(childId, originalChild)
        this.recalculateValues()
        throw error
      }
    },

    async updateConnectionPosition(projectPath: string, parentId: string, childIdeaId: string, newRelativePosition: [number, number]) {
      const parent = this.ideas[parentId]
      if (!parent) return

      const connections = parent.supportingConnections || []
      const connectionIndex = connections.findIndex(c => c.ideaId === childIdeaId)
      
      if (connectionIndex !== -1) {
        // 1. Update local state immediately
        const updatedConnections = [...connections]
        const oldConn = updatedConnections[connectionIndex]!
        // Keep hypothesis/reflection: only the position changes.
        const relativePosition = roundOffset(newRelativePosition)
        updatedConnections[connectionIndex] = { ...oldConn, relativePosition }
        parent.supportingConnections = updatedConnections

        // 2. Queue for persistence
        this.pendingConnectionPositions.set(`${parentId}>${childIdeaId}`, { parentId, childId: childIdeaId, relativePosition })
        
        // 3. Debounce save
        if (this.saveTimeout) clearTimeout(this.saveTimeout)
        
        this.saveTimeout = setTimeout(() => {
          this.flushUpdates(projectPath)
        }, 500)
      }
    },

    async flushUpdates(projectPath: string) {
      const changes = [...this.pendingConnectionPositions.values()]
      this.pendingConnectionPositions.clear()
      this.saveTimeout = null
      await this.saveConnectionPositions(projectPath, changes)
    },

    // Many offsets at once (autolayout): applied locally in one pass, so the
    // graph rebuilds once, then saved in one request.
    async setConnectionPositions(projectPath: string, changes: ConnectionPositionChange[]) {
      const rounded = changes.map(change => ({ ...change, relativePosition: roundOffset(change.relativePosition) }))
      const byParent = new Map<string, Map<string, [number, number]>>()
      for (const change of rounded) {
        const children = byParent.get(change.parentId) ?? new Map<string, [number, number]>()
        children.set(change.childId, change.relativePosition)
        byParent.set(change.parentId, children)
      }
      for (const [parentId, children] of byParent) {
        const parent = this.ideas[parentId]
        if (!parent) continue
        this.beginIdeaSync(parentId) // an older in-flight response must not undo this
        parent.supportingConnections = parent.supportingConnections.map(connection => {
          const relativePosition = children.get(connection.ideaId)
          return relativePosition ? { ...connection, relativePosition } : connection
        })
      }
      await this.saveConnectionPositions(projectPath, rounded)
    },

    async saveConnectionPositions(projectPath: string, changes: ConnectionPositionChange[]) {
      if (changes.length === 0) return
      // Each space saves its own: the open one, and those opened in place.
      const bySpace = new Map<string, ConnectionPositionChange[]>()
      for (const change of changes) {
        const repoId = this.ideaSpaces[change.parentId]
        const view = repoId ? this.linkedSpaceViews[repoId] : undefined
        // A space the viewer may not change keeps its positions; they move here only.
        if (repoId && !(view?.state === 'shown' && view.inPlace?.writable)) continue
        const space = (view?.state === 'shown' && view.inPlace?.space) || projectPath
        bySpace.set(space, [...(bySpace.get(space) ?? []), change])
      }
      try {
        await Promise.all([...bySpace].map(([address, part]) => {
          const remote = remoteSpace(address)
          return remote
            ? remoteTrpc(remote.origin).idea.setConnectionPositions.mutate({ space: remote.space, changes: part })
            : trpc.idea.setConnectionPositions.mutate({ space: address, changes: part })
        }))
      } catch (e) {
        useToastStore().error('Failed to save positions', e)
      }
    },
    
    async commitIdeaToPhase(projectPath: string, ideaId: string, phaseId: string, insertionIndex?: number) {
      try {
        // Use the new backend endpoint that maintains bidirectional relationship
        await trpc.idea.commitToPhase.mutate({
          space: projectPath,
          ideaId,
          phaseId,
          insertionIndex
        })

        // Update local state - reload the specific phase to get updated commitments
        const phase = await trpc.phase.get.query({ space: projectPath, phaseId })
        if (phase) {
          this.replacePhase(phaseId, phase)
        }

        // Reload the idea to get updated committedIn field
        const idea = await trpc.idea.get.query({ space: projectPath, ideaId })
        if (idea) {
          this.replaceIdea(ideaId, idea)
        }
        
        // Remove from floating ideas if present
        const index = this.floatingIdeasIds.indexOf(ideaId)
        if (index !== -1) {
            this.floatingIdeasIds.splice(index, 1)
        }
        this.recalculateValues();
      } catch (error) {
        console.error('Failed to commit idea to phase:', error)
        throw error
      }
    },
    
    removeIdeaLocally(ideaId: string) {
      delete this.ideas[ideaId]
      delete this.ideaSpaces[ideaId]
      setIdeaSpace(ideaId, null)
      this.floatingIdeasIds = this.floatingIdeasIds.filter((id) => id !== ideaId)
      this.recalculateValues()
    },

    syncFloatingIdea(idea: BaseIdea) {
      const index = this.floatingIdeasIds.indexOf(idea.id)
      if (isFloatingIdea(idea)) {
        if (index === -1) this.floatingIdeasIds.unshift(idea.id)
      } else if (index !== -1) {
        this.floatingIdeasIds.splice(index, 1)
      }
      this.recalculateValues()
    },

    // With cascade, descendants that no other parent or phase anchors go too.
    async deleteIdeas(projectPath: string, ideaIds: string[], { cascade }: { cascade: boolean }): Promise<string[]> {
      const { deletedIds } = await trpc.idea.delete.mutate({ space: projectPath, ideaIds, cascade })
      this.forgetDeletedIdeas(deletedIds)
      return deletedIds
    },

    // What a cascading delete of these ideas would take, without deleting.
    async previewCascadingDelete(projectPath: string, ideaIds: string[]): Promise<string[]> {
      const { deletedIds } = await trpc.idea.delete.mutate({ space: projectPath, ideaIds, cascade: true, dryRun: true })
      return deletedIds
    },

    // Takes the idea out of one parent or phase; it stays, floating if nothing else anchors it.
    async detachIdea(projectPath: string, ideaId: string, from: IdeaContext): Promise<void> {
      await trpc.idea.detach.mutate({ space: projectPath, ideaId, from })
    },

    // The change events remove them too; doing it now keeps the caller's
    // selection logic working on the new state and drops late update events.
    forgetDeletedIdeas(ideaIds: string[]) {
      for (const ideaId of ideaIds) {
        this.deletedIdeas.add(ideaId)
        this.removeIdeaLocally(ideaId)
      }
    },
    
    async removeIdeaFromPhase(projectPath: string, ideaId: string, phaseId: string) {
      try {
        await trpc.idea.removeFromPhase.mutate({
          space: projectPath,
          ideaId,
          phaseId
        })

        // The subscription already applied the updated idea and phase.
        this.recalculateValues();
      } catch (error) {
        console.error('Failed to remove idea from phase:', error)
        throw error
      }
    },

    async loadAllIdeas(projectPath: string) {
      if (!projectPath) return;
      try {
        this.applyIdeaScan(await trpc.project.loadIdeas.query({ space: projectPath }));
      } catch (error) {
        console.error('Failed to load all ideas:', error);
      }
    },

    applyIdeaScan({ ideas, unreadable }: { ideas: BaseIdea[], unreadable: UnreadableIdea[] }) {
      this.unreadableIdeas = unreadable;
      const serverIdeaIds = new Set(ideas.map(a => a.id));
      for (const id in this.ideas) {
        if (!serverIdeaIds.has(id)) delete this.ideas[id];
      }
      for (const idea of ideas) {
        this.replaceIdea(idea.id, idea);
      }
      this.floatingIdeasIds = ideas.filter(isFloatingIdea).map((idea) => idea.id);
      this.recalculateValues();
    },

    // After the backend socket dropped: whatever changed meanwhile never came
    // through the subscription, so reload the project from the server.
    async resyncProject(projectPath: string) {
      const projectStore = useProjectStore();
      if (!projectPath) return;
      try {
        followIdeaActivity(projectPath);
        const knownPhaseIds = Object.keys(this.phases);
        const [meta, access, phases, ideaScan] = await Promise.all([
          trpc.project.getMeta.query({ space: projectPath }),
          trpc.project.getAccess.query({ space: projectPath }),
          trpc.phase.list.query({ space: projectPath }),
          trpc.project.loadIdeas.query({ space: projectPath })
        ]);
        if (projectStore.projectPath !== projectPath) return;
        this.meta = meta;
        this.applyAccess(projectPath, access);
        this.applyPhaseList(phases, knownPhaseIds);
        this.applyIdeaScan(ideaScan);
        projectStore.setConnectionStatus('connected');
      } catch (error) {
        console.error('Failed to resync after reconnecting:', error);
        projectStore.setConnectionStatus('no connection');
      }
    },

    // After logging in or out: what this viewer may do on the open space.
    async refreshAccess(projectPath: string) {
      this.applyAccess(projectPath, await trpc.project.getAccess.query({ space: projectPath }))
      await this.loadOffers(projectPath)
    },

    // The offers the viewer is part of. Their own open in place at once:
    // that is where they build the space they offered.
    async loadOffers(projectPath: string) {
      if (!hasAccounts()) return
      try {
        this.offers = await trpc.notes.offers.query({ space: projectPath })
      } catch (error) {
        console.warn('Could not load the offers', error)
        return
      }
      this.recalculateValues()
      for (const offer of this.offers) {
        const repoId = offer.offeredSpace?.repoId
        if (offer.mine && repoId && !this.linkedSpaceViews[repoId]) void this.toggleLinkedSpace(repoId)
      }
    },

    applyAccess(projectPath: string, access: ProjectAccess) {
      this.access = access;
      setProjectAccess(projectPath, access.reason);
    },

    // Forgets the open project, so nothing of it can show under the next one.
    resetProjectData() {
      this.subscription?.unsubscribe();
      this.subscription = null;
      backendConnection.onDrop = () => {};
      backendConnection.onReconnect = () => {};
      remoteIdeaUpdates.length = 0;
      if (this.recalculateTimeout) clearTimeout(this.recalculateTimeout);
      this.recalculateTimeout = null;

      this.phases = {};
      this.ideas = {};
      this.unreadableIdeas = [];
      this.floatingIdeasIds = [];
      this.calculatedValues = new Map();
      this.linkedSpaceViews = {};
      this.offers = [];
      this.closeSpacesInPlace();
      this.calculatedCosts = new Map();
      this.calculatedDoneCosts = new Map();
      this.calculatedPriorities = new Map();
      this.flowShares = new Map();
      this.flowValues = new Map();
      this.attributionShares = new Map();
      this.totalIntrinsicValue = 0;
      this.deletedIdeas = new Set();
      this.ideaSyncRevisions = {};
      this.phaseSyncRevisions = {};
      this.consistencyErrors = [];
      this.consistencyIssues = [];
      this.meta = null;
      this.access = unrestrictedAccess();
    },

    // Fetches the whole project, then applies it in one go: until then the store
    // doesn't change, so a slow or abandoned load leaves nothing half-applied.
    // Rejects when the project can't be read. Returns false if `isCurrent` says
    // another load took over.
    async loadProject(projectPath: string, { isCurrent = () => true, onProgress }: ProjectLoadHooks = {}): Promise<boolean> {
      perfLog('data.loadProject:start', { projectPath });
      const projectStore = useProjectStore();
      projectStore.setConnectionStatus('connecting');

      // Before the requests: what changes while they run is replayed on top of their answers.
      const releaseUpdates = this.subscribeToUpdates(projectPath, { hold: true });
      followIdeaActivity(projectPath);

      const reporting = <T>(stage: 'meta' | 'access' | 'ideas' | 'phases', request: Promise<T>) => request.then((value) => {
        perfLog('data.loadProject:' + stage);
        if ((stage === 'meta' || stage === 'access') && isCurrent()) onProgress?.('opening');
        return value;
      });
      const [meta, access] = await Promise.all([
        reporting('meta', trpc.project.getMeta.query({ space: projectPath })),
        reporting('access', trpc.project.getAccess.query({ space: projectPath }))
      ]);
      if (!isCurrent()) return false;

      // The whole project is small enough to load at once (~100ms for 750
      // ideas); the subscription keeps it live afterwards.
      await onProgress?.('reading');
      const [phases, ideaScan] = await Promise.all([
        reporting('phases', trpc.phase.list.query({ space: projectPath })),
        reporting('ideas', trpc.project.loadIdeas.query({ space: projectPath }))
      ]);
      if (!isCurrent()) return false;

      await onProgress?.('applying');
      if (!isCurrent()) return false;
      perfLog('data.loadProject:apply');
      this.meta = meta;
      this.applyAccess(projectPath, access);
      void this.loadOffers(projectPath);
      this.applyPhaseList(phases, Object.keys(this.phases));
      this.applyIdeaScan(ideaScan);
      perfLog('data.loadProject:applied');
      await releaseUpdates();
      if (!isCurrent()) return false;
      flushRemoteIdeaUpdates();
      perfLog('data.loadProject:calculate');
      this.recalculateValuesNow();

      backendConnection.onDrop = () => projectStore.setConnectionStatus('connecting');
      backendConnection.onReconnect = () => void this.resyncProject(projectStore.projectPath);
      projectStore.setConnectionStatus('connected');
      perfLog('data.loadProject:done', {
        projectPath,
        rootPhases: this.meta?.rootPhaseIds?.length ?? 0,
        floatingIdeas: this.floatingIdeasIds.length
      });
      return true;
    },

    async updateProjectMeta(projectPath: string, meta: any) {
      try {
        const nextMeta = {
          ...(this.meta || {}),
          ...meta
        }
        const updated = await trpc.project.updateMeta.mutate({
          space: projectPath,
          meta: nextMeta
        });
        this.meta = updated;
      } catch (error) {
        console.error('Failed to update project meta:', error);
        throw error
      }
    },

    // Live updates of the project. With `hold` they wait until the returned
    // function is called: a loading project's answers are applied first, then
    // what happened since, in order, so the latest event wins.
    subscribeToUpdates(projectPath: string, { hold = false } = {}): () => Promise<void> {
      this.subscription?.unsubscribe();

      let held: ProjectUpdate[] | null = hold ? [] : null;
      this.subscription = trpc.project.onUpdate.subscribe({ space: projectPath }, {
        onData: async (data: ProjectUpdate) => {
          if (toProjectRoot(data.projectPath) !== toProjectRoot(projectPath)) return;
          if (held) held.push(data);
          else await this.applyProjectUpdate(projectPath, data);
        },
        onError: (err: any) => useToastStore().error('Live updates stopped; reload to resync', err)
      });
      return async () => {
        const updates = held ?? [];
        held = null;
        for (const update of updates) await this.applyProjectUpdate(projectPath, update);
      };
    },

    async applyProjectUpdate(projectPath: string, data: ProjectUpdate) {
        // Before applying: the history needs the event, not the store state.
        useHistoryStore().recordChange(data);

        // A change that takes the selected idea out of its list selects its neighbour.
        const applyEntity = (apply: () => void) => keepIdeaSelection(useUIStore(), apply)

        if (data.type === 'project') {
          this.meta = data.entity ?? await trpc.project.getMeta.query({ space: projectPath })
        } else if (data.type === 'idea') {
          if (data.deleted) {
            applyRemoteIdeaUpdate(() => applyEntity(() => this.removeIdeaLocally(data.id)))
          } else if (!this.deletedIdeas.has(data.id)) {
            const revision = this.beginIdeaSync(data.id)
            const idea = data.entity as BaseIdea ?? await trpc.idea.get.query({ space: projectPath, ideaId: data.id })
            applyRemoteIdeaUpdate(() => applyEntity(() => {
              if (this.replaceIdeaIfCurrent(idea.id, idea, revision)) this.syncFloatingIdea(idea)
            }))
          }
        } else if (data.type === 'phase') {
          if (data.deleted) {
            delete this.phases[data.id]
          } else if (data.entity) {
            applyEntity(() => this.replacePhaseIfCurrent(data.id, data.entity as BasePhase, this.beginPhaseSync(data.id)))
          } else {
            await this.loadPhaseById(projectPath, data.id, { force: true })
          }
        }
    },

    async deletePhase(phaseId: string) {
      const projectStore = useProjectStore();

      try {
        // One mutation: the backend moves child phases into the deleted phase's
        // slot, so the column isn't re-rendered through intermediate states.
        await trpc.phase.delete.mutate({
          space: projectStore.projectPath,
          phaseId: phaseId
        });
      } catch (error) {
        console.error('Failed to delete phase:', error);
      }
    },

    async loadIdeas(projectPath: string, ideaIds: string[]) {
      if (!projectPath || ideaIds.length === 0) return;
      const projectStore = useProjectStore()

      try {
        const ideas = await trpc.idea.getMany.query({
          space: projectPath,
          ideaIds
        });
        if (projectStore.projectPath !== projectPath) return;

        for (const idea of ideas) {
          this.replaceIdea(idea.id, idea);
        }
        this.recalculateValues();
      } catch (error) {
        if (projectStore.projectPath !== projectPath || isMissingFileError(error)) return;

        console.error('Failed to load specific ideas:', error);
      }
    },

    async reorderPhaseIdea(projectPath: string, phaseId: string, ideaId: string, newIndex: number) {
      try {
        await trpc.idea.commitToPhase.mutate({
          space: projectPath,
          ideaId,
          phaseId,
          insertionIndex: newIndex
        });
        
        const phase = await trpc.phase.get.query({ space: projectPath, phaseId });
        if (phase) this.replacePhase(phaseId, phase);
      } catch (error) {
        console.error('Failed to reorder phase idea:', error);
      }
    },

    async reorderSubIdea(projectPath: string, parentIdeaId: string, childIdeaId: string, newIndex: number) {
      try {
        const childIdea = this.ideas[childIdeaId];
        const childSupportedIdeasIndex = childIdea?.supportedIdeas.indexOf(parentIdeaId) ?? 0;

        await trpc.idea.connectIdeas.mutate({
          space: projectPath,
          parentIdeaId,
          childIdeaId: childIdeaId,
          parentIncomingIndex: newIndex,
          childSupportedIdeasIndex: childSupportedIdeasIndex !== -1 ? childSupportedIdeasIndex : undefined
        });

        const parentIdea = await trpc.idea.get.query({ space: projectPath, ideaId: parentIdeaId });
        if (parentIdea) this.replaceIdea(parentIdeaId, parentIdea);
        this.recalculateValues();
      } catch (error) {
        console.error('Failed to reorder sub-idea:', error);
      }
    },

    async reorderPhase(projectPath: string, phaseId: string, newIndex: number) {
      try {
        const phase = this.phases[phaseId]
        if (!phase) return

        await trpc.phase.reorder.mutate({
          space: projectPath,
          phaseId,
          newIndex
        })
      } catch (error) {
        console.error('Failed to reorder phase:', error)
      }
    },

    async movePhase(projectPath: string, phaseId: string, parentId: string | null, newIndex: number) {
      try {
        const phase = this.phases[phaseId]
        if (!phase) return

        const oldParentId = phase.parent ?? null
        if (oldParentId === parentId) {
          await this.reorderPhase(projectPath, phaseId, newIndex)
          return
        }

        const revision = this.beginPhaseSync(phaseId)
        const updatedPhase = await trpc.phase.update.mutate({
          space: projectPath,
          phaseId,
          phase: { parent: parentId },
          insertionIndex: newIndex
        })
        if (updatedPhase) {
          this.replacePhaseIfCurrent(phaseId, updatedPhase, revision)
        }
      } catch (error) {
        console.error('Failed to move phase:', error)
      }
    },

    async checkConsistency(projectPath: string) {
        if (!projectPath) return;
        const startedAt = performance.now();
        perfLog('data.checkConsistency:start', { projectPath });
        try {
            const result = await trpc.spaceHealth.checkConsistency.query({ space: projectPath });
            this.consistencyErrors = result.errors;
            this.consistencyIssues = result.issues ?? result.errors.map((message) => ({
                code: 'legacy',
                message,
                suggestedAction: 'Auto-fix'
            } as ConsistencyIssue));
            perfLog('data.checkConsistency:done', { projectPath, errorCount: result.errors.length, issueCount: this.consistencyIssues.length, durationMs: Math.round((performance.now() - startedAt) * 10) / 10 });
        } catch (e) {
            console.error('Failed to check consistency', e);
        }
    },

    async fixConsistency(projectPath: string) {
        if (!projectPath) return;
        try {
            const result = await trpc.spaceHealth.fixConsistency.mutate({ space: projectPath });
            // Reload everything after fix
            await this.resyncProject(projectPath);
            this.consistencyErrors = [];
            this.consistencyIssues = [];
            return result.fixes;
        } catch (e) {
            console.error('Failed to fix consistency', e);
            throw e;
        }
    }
  }
})

// A change to an idea of a space the viewer may not change was refused on its
// way out (utils/idea-spaces.ts): ask for a login there, or say why.
onReadOnlySpaceEdit((address) => {
  const store = useDataStore()
  const repoId = Object.entries(store.linkedSpaceViews).find(([, view]) => view.state === 'shown' && view.inPlace?.space === address)?.[0]
  if (repoId) store.askToEditSpace(repoId)
})
