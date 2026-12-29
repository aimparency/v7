<script setup lang="ts">
import { ref, shallowRef, nextTick, onMounted, onUnmounted, computed, watch } from 'vue'
import { createLabelLayout, labelFontSize } from '../utils/circle-label'
import { useDataStore } from '../stores/data'
import { useUIStore } from '../stores/ui'
import { useGraphUIStore } from '../stores/ui/graph-store'
import type { GraphColorMode } from '../stores/ui/view-helpers'
import { useUIModalStore } from '../stores/ui/modal-store'
import { isModalOpen } from '../stores/ui/modal-helpers'
import { useProjectStore } from '../stores/project-store'
import { useProjectLoadStore } from '../stores/project-load'
import { useToastStore } from '../stores/toast'
import { useMapStore, LOGICAL_HALF_SIDE } from '../stores/map'
import GraphFlowHandle from '../components/GraphFlowHandle.vue'
import OfferCard from '../components/OfferCard.vue'
import GraphSidePanel from '../components/GraphSidePanel.vue'
import PhaseSearchModal from '../components/PhaseSearchModal.vue'
import SpinOffApplyModal from '../components/SpinOffApplyModal.vue'
import FormModalShell from '../components/FormModalShell.vue'
import MergeIdeaSpaceForm from '../components/MergeIdeaSpaceForm.vue'
import type { PhaseSearchSelection } from '../stores/ui/phase-search-types'
import * as vec2 from '../utils/vec2'
import { isIdeaNode, useGraphSimulation, type GraphLink } from '../composables/useGraphSimulation'
import { useGraphInteraction } from '../composables/useGraphInteraction'
import { useLinkedSpaceOutlines } from '../composables/useLinkedSpaceOutlines'
import { useWebGLGraphRenderer } from '../composables/useWebGLGraphRenderer'
import { saveProjectThumbnail } from '../utils/db'
import { connectionArrowWidth, narrowestHitLink } from '../webgl/utils/arrow-geometry'
import type { LayoutSettings } from 'shared'
import { DEFAULT_LAYOUT_SETTINGS, sameLayoutSettings, withLayoutDefaults, type LayoutChange, changedIdeas, changesOfIdeas } from '../utils/autolayout'
import type { LayoutMessage, LayoutMethod, LayoutRequest, LayoutResult } from '../utils/autolayout.worker'
import LayoutPreviewPanel from '../components/LayoutPreviewPanel.vue'
import { hubSpreads } from '../utils/layout-metrics'
import { trpc } from '../trpc'
import { useDropdown } from '../composables/useDropdown'
import { GitBranch, X, Check, ChevronDown } from 'lucide-vue-next'

const dataStore = useDataStore()
const uiStore = useUIStore()
const graphUIStore = useGraphUIStore()
const modalStore = useUIModalStore()
const projectStore = useProjectStore()
const projectLoad = useProjectLoadStore()
const mapStore = useMapStore()

const canvasRef = ref<HTMLCanvasElement>()
const svgOverlayRef = ref<SVGSVGElement>()
const width = ref(0)
const height = ref(0)
const showPhaseFilter = ref(false)
const mergeSpaceOpen = ref(false)
const mergeSpaceBusy = ref(false)

// Composables
const simulation = useGraphSimulation()
const { branches, projection, nodes, links, trigger, randomizeLayout, setLayoutForces } = simulation

// WebGL renderer
const webglRenderer = useWebGLGraphRenderer(canvasRef, nodes, links)

// Strings around the linked spaces opened in place
const { outlines: linkedSpaceOutlines, spaceAt } = useLinkedSpaceOutlines(nodes, trigger)
const dropSpaceId = computed(() => mapStore.connecting && mapStore.connectDrop.kind === 'space' ? mapStore.connectDrop.repoId : undefined)

// Use canvas for interaction (same API as SVG)
const interaction = useGraphInteraction(canvasRef, width, height, simulation, spaceAt)
const { onNodeUp, onNodeClick: selectNode, onBackgroundClick, onMouseDown, onMouseMove, onMouseUp, isZooming } = interaction
function onNodeClick(node: Parameters<typeof selectNode>[0], event?: MouseEvent) {
  if (projection.value && !mapStore.cursorMoved && !event?.shiftKey && !event?.ctrlKey && !event?.metaKey
      && branches.value.children.get(node.id)?.size) {
    graphUIStore.branchOverrides[node.id] = true
  }
  return selectNode(node, event)
}

const { root: depthRoot, menuOpen: depthOpen } = useDropdown()
const depths = ['Full graph', '1 step', '2 steps', '3 steps']
const depthLabel = computed(() => graphUIStore.phaseFilter ? 'Phase filter' : depths[graphUIStore.branchSteps])

function changeGraphDepth(steps: number) {
  graphUIStore.clearPhaseFilter()
  graphUIStore.branchSteps = steps
  resetBranches()
}

function resetBranches() {
  graphUIStore.branchOverrides = {}
  graphUIStore.clearGraphSelection()
  graphUIStore.deselectLink()
}


function onNodeDown(event: MouseEvent | TouchEvent, node: Parameters<typeof interaction.onNodeDown>[1]) {
  if (!weightedPreview.value) interaction.onNodeDown(event, node)
}

// Hit test helper - find node at physical position
function hitTestNode(physX: number, physY: number) {
  const logicalPos = mapStore.physicalToLogicalCoord([physX, physY])
  return nodes.value.find(node => {
    const dx = node.renderPos[0] - logicalPos[0]
    const dy = node.renderPos[1] - logicalPos[1]
    const distSq = dx * dx + dy * dy
    return distSq <= node.r * node.r
  })
}

// Hit test helper - find link at physical position
function hitTestLink(physX: number, physY: number) {
  const [x, y] = mapStore.physicalToLogicalCoord([physX, physY])
  return narrowestHitLink(links.value, { x, y })
}

// Track node hit on mousedown for drag handling
let mouseDownNode: typeof nodes.value[0] | undefined = undefined

function handleCanvasMouseDown(e: MouseEvent) {
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect) return

  const physX = e.clientX - rect.left
  const physY = e.clientY - rect.top
  mouseDownNode = hitTestNode(physX, physY)

  if (mouseDownNode) {
    onNodeDown(e, mouseDownNode)
  }
}

function handleCanvasMouseUp(e: MouseEvent) {
  if (mouseDownNode) {
    const rect = canvasRef.value?.getBoundingClientRect()
    if (rect) {
      const physX = e.clientX - rect.left
      const physY = e.clientY - rect.top
      const releasedNode = hitTestNode(physX, physY)
      if (releasedNode) {
        onNodeUp(releasedNode)
      }
    }
  }
  mouseDownNode = undefined
}

function handleCanvasClick(e: MouseEvent) {
  // Skip hit tests if cursor moved (pan/drag ended) - just handle as background
  if (mapStore.cursorMoved) {
    onBackgroundClick()
    return
  }

  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect) return onBackgroundClick()

  const physX = e.clientX - rect.left
  const physY = e.clientY - rect.top

  // Nodes render on top of arrows, so test nodes first
  const clickedNode = hitTestNode(physX, physY)
  if (clickedNode) {
    if (clickedNode.loadable) {
      graphUIStore.expandLoadableIdea(clickedNode.id, dataStore.ideas)
    } else {
      onNodeClick(clickedNode, e)
    }
    return
  }

  // Test links (arrows) if no node hit
  // Link goes from source (child) to target (parent), but selectLink expects (parentId, childId)
  const clickedLink = hitTestLink(physX, physY)
  if (clickedLink) {
    graphUIStore.selectLink(clickedLink.target.id, clickedLink.source.id)
    graphUIStore.setGraphSelection(null)
    return
  }

  onBackgroundClick()
}

// Lifecycle
let labelCullInterval: ReturnType<typeof setInterval> | undefined

// A screenshot of the graph for the project selection page: soon after opening, then every minute.
let thumbnailTimeout: ReturnType<typeof setTimeout> | undefined
let thumbnailInterval: ReturnType<typeof setInterval> | undefined
async function saveThumbnail() {
    const path = projectStore.projectPath
    const blob = await webglRenderer.captureThumbnail()
    if (blob && path === projectStore.projectPath) await saveProjectThumbnail(path, blob).catch(() => {})
}

// Dev-only e2e hook: nodes are WebGL-drawn, so tests look up a node's client
// position by idea text to drive clicks and drags.
function getNodeClientPosition(ideaText: string) {
    const node = nodes.value.find((candidate) => candidate.text === ideaText)
    const rect = canvasRef.value?.getBoundingClientRect()
    if (!node || !rect) return null
    const [x, y] = mapStore.logicalToPhysicalCoord([node.renderPos[0], node.renderPos[1]])
    return { x: rect.left + x!, y: rect.top + y! }
}

// The loading screen stays until nodes and labels are on screen. Physics isn't
// waited for: it has no end, and the graph is usable while nodes still spread.
let unmounted = false
async function startGraph() {
    const started = simulation.init()
    const report = (done: number, label: string) => projectLoad.reportViewProgress(done, 4, label)
    report(0, 'Reading saved positions')
    await started
    if (unmounted) return
    report(1, 'Starting the renderer')
    await webglRenderer.rendererStarted
    if (unmounted) return
    report(2, 'Drawing the first frame')
    await webglRenderer.nextFrameDrawn()
    if (unmounted) return
    report(3, 'Placing labels')
    updateVisibleLabels()
    await nextTick()
    if (!unmounted) projectLoad.viewIsReady()
}

onMounted(() => {
    mapStore.isTracking = true
    void startGraph()
    interaction.initListeners()
    window.addEventListener('keydown', onKeydown)
    updateVisibleLabels()
    labelCullInterval = setInterval(updateVisibleLabels, 500)
    thumbnailTimeout = setTimeout(saveThumbnail, 3000)
    thumbnailInterval = setInterval(saveThumbnail, 60_000)
    if (import.meta.env.DEV) {
        (window as any).__aimparencyGraph = { getNodeClientPosition }
    }
})

onUnmounted(() => {
    unmounted = true
    if (import.meta.env.DEV) delete (window as any).__aimparencyGraph
    cancelLayoutPreview()
    simulation.cleanup()
    interaction.cleanupListeners()
    window.removeEventListener('keydown', onKeydown)
    if (labelCullInterval !== undefined) clearInterval(labelCullInterval)
    clearTimeout(thumbnailTimeout)
    clearInterval(thumbnailInterval)
})

// Force WebGL update when simulation triggers
watch(trigger, () => {
    webglRenderer.forceUpdate()
})

// Refresh label culling immediately on resize so labels don't wait up to 500ms
watch([width, height], () => updateVisibleLabels())

const onKeydown = (e: KeyboardEvent) => {
    // Ignore if user is typing in an input or textarea, or a modal is open
    const target = e.target as HTMLElement
    const isInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
    if (isInput || isModalOpen()) return

    if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey) {
        const nextMode: Record<Exclude<GraphColorMode, 'spin-off'>, GraphColorMode> = {
            'status': 'priority',
            'priority': 'custom',
            'custom': 'activity',
            'activity': 'status'
        }
        // In spin-off preview, the cycle key exits the preview rather than
        // landing on an undefined mode.
        if (graphUIStore.graphColorMode === 'spin-off') {
            graphUIStore.clearSpinOffPreview()
        } else {
            graphUIStore.setGraphColorMode(nextMode[graphUIStore.graphColorMode])
        }
    }

    if (e.key === 'f' && !e.ctrlKey && !e.metaKey) {
        showPhaseFilter.value = !showPhaseFilter.value
    }

    if (e.key === 'Escape' && !showPhaseFilter.value) {
        graphUIStore.clearPhaseFilter()
    }
}

function handlePhaseSelect(selection: PhaseSearchSelection) {
    if (selection.type === 'phase') {
        const phase = selection.data
        graphUIStore.setPhaseFilter(phase.id, phase.name, phase.commitments, dataStore.ideas)
    }
    showPhaseFilter.value = false
}

// Rendering Computeds
const visualScale = computed(() => {
    return mapStore.scale * mapStore.halfSide / LOGICAL_HALF_SIDE
})

const transform = computed(() => {
    trigger.value // dependency
    const cx = mapStore.clientOffset[0] + mapStore.halfSide
    const cy = mapStore.clientOffset[1] + mapStore.halfSide
    const s = visualScale.value
    return `translate(${cx}, ${cy}) scale(${s}) translate(${mapStore.offset[0]}, ${mapStore.offset[1]})`
})

// Set of node ids whose labels are currently in view and large enough to
// render. Recomputed on a 500ms cadence (see updateVisibleLabels) so the
// per-node viewport test does not run every frame. Positions stay live —
// only membership is throttled.
const visibleLabelIds = ref<Set<string>>(new Set())

// Ideas whose files fail to load: drawn as red "!" nodes, listed here with why.
const unreadableIdeasSummary = computed(() =>
  dataStore.unreadableIdeas.map((entry) => `${entry.file}: ${entry.error}`).join('\n')
)

// Beside each offered space, open or closed: who offers it, and accepting or declining it.
const offerCards = computed(() => {
    if (dataStore.offers.length === 0) return []
    return linkedSpaceOutlines.value.flatMap(({ repoId, pending, outline }) => {
        if (!pending) return []
        const offers = dataStore.offers.filter(offer => offer.offeredSpace?.repoId === repoId)
        return offers.length ? [{ repoId, x: outline.cx, y: outline.cy, r: Math.max(...outline.radii), offers }] : []
    })
})

const labelLayout = createLabelLayout()
const renderNodes = computed(() => {
    trigger.value;
    const currentIdeaId = graphUIStore.graphSelectedIdeaId
    const activeIdea = uiStore.getCurrentIdea()
    const visible = visibleLabelIds.value
    const result = []
    for (const n of nodes.value) {
        if (!visible.has(n.id)) continue
        result.push({
            ...n,
            x: n.renderPos[0],
            y: n.renderPos[1],
            r: n.r,
            label: labelLayout(n.text),
            hidden: projection.value?.hidden.get(n.id),
            selected: n.id === currentIdeaId,
            active: n.id === activeIdea?.id,
            scale: visualScale.value
        })
    }
    return result
})

// Cull idea labels to those inside the viewport and large enough to show text
// (matches the `node.r * node.scale > 20` template guard). Off-screen nodes
// would otherwise each emit an empty SVG label group with event handlers,
// which is the dominant cost for large graphs. Throttled to 500ms.
function updateVisibleLabels() {
    const w = width.value
    const h = height.value
    const s = visualScale.value
    if (w <= 0 || h <= 0 || !(s > 0)) return
    const c0 = mapStore.physicalToLogicalCoord([0, 0])
    const c1 = mapStore.physicalToLogicalCoord([w, h])
    const minX = Math.min(c0[0], c1[0])
    const maxX = Math.max(c0[0], c1[0])
    const minY = Math.min(c0[1], c1[1])
    const maxY = Math.max(c0[1], c1[1])
    const next = new Set<string>()
    for (const n of nodes.value) {
        if (n.r * s <= 20) continue
        const x = n.renderPos[0]
        const y = n.renderPos[1]
        const r = n.r
        if (x + r < minX || x - r > maxX || y + r < minY || y - r > maxY) continue
        next.add(n.id)
    }
    visibleLabelIds.value = next
}

const selectedLinkData = computed(() => {
  trigger.value
  if (!graphUIStore.selectedLink) return null
  const link = links.value.find(l => 
    l.source.id === graphUIStore.selectedLink!.childId && 
    l.target.id === graphUIStore.selectedLink!.parentId
  )
  if (!link) return null
  return {
    ...link,
    relativePosition: [link.relativePosition[0], link.relativePosition[1]] as vec2.T
  }
})

const selectedLinkVisuals = computed(() => {
  trigger.value
  const link = selectedLinkData.value
  if (!link) return null
  return {
    sourcePos: [link.source.renderPos[0], link.source.renderPos[1]] as vec2.T,
    targetPos: [link.target.renderPos[0], link.target.renderPos[1]] as vec2.T,
    sourceR: link.source.r || 25,
    targetR: link.target.r || 25
  }
})

const recenterGraph = () => mapStore.centerOnGraph(nodes.value, 1000, {
  percentile: 0.9,
  zoomOut: 1.2,
})

// Both solvers get the opening graph. Weighted placement shows its computed
// coordinates once. Moving the slider updates offsets and lets the simulation
// settle from the positions already on screen.
type LayoutPreview = {
  request: Omit<LayoutRequest, 'settings'>
  openingPositions: Map<string, readonly [number, number]>
  saved: Required<LayoutSettings> // as last applied, from meta.json, defaults filled in
  changes: LayoutChange[]
  linkByKey: Map<string, GraphLink>
  stored: Map<GraphLink, GraphLink['relativePosition']>
}
const layoutPreview = shallowRef<LayoutPreview | null>(null)
const layoutMethod = ref<LayoutMethod>('weighted')
const weightedPreview = computed(() => layoutPreview.value !== null && layoutMethod.value === 'weighted')
const layoutSettings = ref<Required<LayoutSettings>>({ ...DEFAULT_LAYOUT_SETTINGS })
const layoutSolving = ref(false)
// The most relevant changes do most of the relaxing; the long tail is not worth its diff.
const LAYOUT_PREVIEW_SHARE = 0.2
// A shown connection stays in the share until another outranks it by this
// factor, so small setting changes don't swap connections in and out.
const LAYOUT_HYSTERESIS = 1.25
// A share, so the fader keeps its place when the solver finds more or fewer changes.
// It counts ideas, not connections: a connection's offset lives in its parent
// idea's file, so the number of ideas is the number of files a layout changes.
const layoutShare = ref(LAYOUT_PREVIEW_SHARE)
const layoutIdeaCount = computed(() => changedIdeas(layoutPreview.value?.changes ?? []).length)
const layoutPreviewCount = computed({
  get: () => Math.round(layoutIdeaCount.value * layoutShare.value),
  set: count => {
    if (weightedPreview.value && count !== layoutPreviewCount.value) simulation.setLayoutPositionPreview('settling')
    layoutShare.value = count / Math.max(layoutIdeaCount.value, 1)
  }
})
const linkKey = (parentId: string, childId: string) => `${parentId}>${childId}`
let layoutWorker: Worker | null = null

async function startLayoutPreview() {
  if (layoutPreview.value || layoutSolving.value) return
  layoutSolving.value = true
  const space = projectStore.projectPath
  try {
    const { links: semanticPairs } = await trpc.space.getSemanticNeighbours.query({ space })
    if (unmounted || projectStore.projectPath !== space) {
      layoutSolving.value = false
      return
    }
    const saved = withLayoutDefaults(dataStore.meta?.layout)
    layoutSettings.value = { ...saved }
    const request: LayoutPreview['request'] = {
      nodes: nodes.value.map(node => ({ id: node.id, position: [node.pos[0], node.pos[1]], radius: node.r, movable: true })),
      links: links.value.map(link => ({
        parentId: link.target.id,
        childId: link.source.id,
        relativePosition: [link.relativePosition[0], link.relativePosition[1]],
        editable: isIdeaNode(link.source) && isIdeaNode(link.target),
        width: connectionArrowWidth(link)
      })),
      attributionShares: links.value.map(link => link.attributionShare),
      semanticPairs
    }
    layoutPreview.value = {
      request,
      openingPositions: new Map(request.nodes.map(node => [node.id, node.position])),
      saved,
      changes: [],
      linkByKey: new Map(links.value.map(link => [linkKey(link.target.id, link.source.id), link])),
      stored: new Map(links.value.map(link => [link, link.relativePosition]))
    }
    layoutShare.value = layoutMethod.value === 'weighted' ? 1 : LAYOUT_PREVIEW_SHARE
    runLayoutSolver()
  } catch (error) {
    useToastStore().error('Layout failed', error)
    cancelLayoutPreview()
  }
}

function runLayoutSolver() {
  const preview = layoutPreview.value
  if (!preview) return
  const method = layoutMethod.value
  const settings = { ...layoutSettings.value }
  const { semanticPairs } = preview.request
  setLayoutForces(method === 'current' ? { ...settings, semanticPairs } : null)
  simulation.setLayoutPositionPreview(method === 'weighted' ? 'frozen' : 'normal')
  layoutSolving.value = true
  layoutWorker?.terminate()
  try {
    const worker = new Worker(new URL('../utils/autolayout.worker.ts', import.meta.url), { type: 'module' })
    layoutWorker = worker
    worker.onmessage = ({ data }: MessageEvent<LayoutResult>) => {
      if (layoutWorker === worker) showLayoutResult(data)
    }
    worker.onerror = event => {
      if (layoutWorker !== worker) return
      useToastStore().error('Layout failed', new Error(event.message))
      cancelLayoutPreview()
    }
    worker.postMessage({ start: { ...preview.request, settings }, method } satisfies LayoutMessage)
  } catch (error) {
    useToastStore().error('Layout failed', error)
    cancelLayoutPreview()
  }
}

function changeLayoutMethod(method: LayoutMethod) {
  const preview = layoutPreview.value
  if (!preview || method === layoutMethod.value) return
  restoreLayoutOffsets(preview)
  if (weightedPreview.value) simulation.setLayoutPositions(preview.openingPositions)
  layoutMethod.value = method
  layoutShare.value = method === 'weighted' ? 1 : LAYOUT_PREVIEW_SHARE
  layoutPreview.value = { ...preview, changes: [] }
  runLayoutSolver()
}

function showLayoutResult({ changes, done, positions }: LayoutResult) {
  const preview = layoutPreview.value
  if (!preview) return
  if (positions) {
    simulation.setLayoutPositions(positions)
    layoutPreview.value = { ...preview, changes }
    layoutSolving.value = false
    return
  }
  const shown = new Set(appliedLayoutChanges.value.map(change => linkKey(change.parentId, change.childId)))
  const rank = (change: LayoutChange) => change.relevance * (shown.has(linkKey(change.parentId, change.childId)) ? LAYOUT_HYSTERESIS : 1)
  layoutPreview.value = { ...preview, changes: [...changes].sort((left, right) => rank(right) - rank(left)) }
  if (done && layoutSolving.value) logShownHubs()
  layoutSolving.value = !done
}

// The biggest hubs as the graph shows them, when the solver calms down:
// compare with the worker's headless table.
function logShownHubs() {
  const byId = new Map(nodes.value.map(node => [node.id, node]))
  const connections = layoutPreview.value?.request.links ?? []
  console.info('[autolayout] shown')
  console.table(Object.fromEntries(hubSpreads(connections, id => byId.get(id)?.pos).map(hub => [hub.id.slice(0, 8), {
    text: byId.get(hub.id)?.text.slice(0, 30), connections: hub.connections, 'largest gap': hub.largestGap, imbalance: hub.imbalance
  }])))
}

// After a lot of tuning the solved layout can drift far: start again from
// where the ideas were when the panel opened, keeping the settings. The
// graph keeps its ideas where they are; the offsets it shows follow the new
// solution.
function resetLayoutPositions() {
  const preview = layoutPreview.value
  if (!preview || !layoutWorker) return
  layoutSolving.value = true
  layoutWorker.postMessage({ start: { ...preview.request, settings: { ...layoutSettings.value } }, method: 'current' } satisfies LayoutMessage)
}

watch(layoutSettings, settings => {
  if (!layoutWorker || !layoutPreview.value || weightedPreview.value) return
  setLayoutForces({ semanticPairs: layoutPreview.value.request.semanticPairs, semantic: settings.semantic, space: settings.space, separation: settings.separation })
  layoutSolving.value = true
  layoutWorker.postMessage({ settings: { ...settings } } satisfies LayoutMessage)
}, { deep: true })

const appliedLayoutChanges = computed(() => changesOfIdeas(layoutPreview.value?.changes ?? [], layoutPreviewCount.value))

function restoreLayoutOffsets(preview: LayoutPreview) {
  for (const [link, relativePosition] of preview.stored) link.relativePosition = relativePosition
}

watch(appliedLayoutChanges, applied => {
  const preview = layoutPreview.value
  if (!preview) return
  restoreLayoutOffsets(preview)
  for (const change of applied) {
    const link = preview.linkByKey.get(linkKey(change.parentId, change.childId))
    if (link) link.relativePosition = [...change.relativePosition]
  }
})

function closeLayoutPreview() {
  layoutWorker?.terminate()
  layoutWorker = null
  layoutSolving.value = false
  layoutPreview.value = null
  setLayoutForces(null)
  simulation.setLayoutPositionPreview('normal')
}

// New graph data rebuilds the links, which drops the preview.
watch(links, () => {
  if (!layoutPreview.value) return
  cancelLayoutPreview()
  useToastStore().info('The graph changed, so the layout preview was closed.')
})

function cancelLayoutPreview() {
  const preview = layoutPreview.value
  if (preview) {
    restoreLayoutOffsets(preview)
    if (weightedPreview.value) simulation.setLayoutPositions(preview.openingPositions)
  }
  closeLayoutPreview()
}

// Ideas keep their position; the simulation's periodic save stores it in
// this browser. The settings go to meta.json when they changed.
async function applyLayoutPreview() {
  const preview = layoutPreview.value
  if (!preview || (weightedPreview.value && layoutSolving.value)) return
  const weighted = weightedPreview.value
  const applied = appliedLayoutChanges.value
  const settings = { ...layoutSettings.value }
  closeLayoutPreview()
  if (applied.length > 0) await dataStore.setConnectionPositions(projectStore.projectPath, applied)
  if (!weighted && !sameLayoutSettings(settings, preview.saved)) {
    dataStore.meta = await trpc.project.setLayoutSettings.mutate({ space: projectStore.projectPath, layout: settings })
  }
  const ideas = changedIdeas(applied).length
  useToastStore().info(`Layout changed ${ideas} ideas (${applied.length} connections).`)
}

// Toggle the spin-off preview: enter it using the currently selected idea as the
// single root, or exit if already previewing.
function toggleSpinOffPreview() {
  if (graphUIStore.graphColorMode === 'spin-off') {
    graphUIStore.clearSpinOffPreview()
  } else {
    // Seed with the current selection if any; otherwise start empty and let the
    // user pick roots by clicking ideas.
    const seed = graphUIStore.graphSelectedIdeaId ? [graphUIStore.graphSelectedIdeaId] : []
    graphUIStore.previewSpinOff(seed)
  }
}
</script>

<template>
  <div class="graph-view">
    <!-- WebGL Canvas for nodes and edges -->
    <canvas
        ref="canvasRef"
        class="graph-canvas"
        @mousedown.capture="handleCanvasMouseDown"
        @mouseup.capture="handleCanvasMouseUp"
        @click="handleCanvasClick"
        :class="{ 'is-zooming': isZooming }"
    ></canvas>

    <!-- SVG Overlay for labels and interactive elements -->
    <svg
        ref="svgOverlayRef"
        class="graph-overlay"
        :class="{ 'hide-labels': !graphUIStore.graphShowLabels }"
        @mousedown="onMouseDown"
        @mousemove="onMouseMove"
        @mouseup="onMouseUp"
    >
      <g :transform="transform">
        <template v-for="outline in linkedSpaceOutlines" :key="outline.repoId">
          <path
            class="linked-space-outline"
            :class="{ 'drop-target': dropSpaceId === outline.repoId, collapsed: outline.collapsed }"
            :d="outline.path"
            :stroke="outline.color"
            :fill="outline.color"
            :stroke-width="(dropSpaceId === outline.repoId ? 5 : 2.5) / visualScale"
            :stroke-dasharray="outline.pending ? `${2 / visualScale} ${9 / visualScale}` : undefined"
            stroke-linecap="round"
          />
          <!-- An open space closes again by its string: a wide band to click -->
          <path
            v-if="!outline.collapsed"
            class="linked-space-outline-hit"
            :d="outline.path"
            :stroke-width="16 / visualScale"
            @mousedown.stop
            @click.stop="dataStore.toggleLinkedSpace(outline.repoId)"
          >
            <title>Close this space</title>
          </path>
        </template>
        <!-- Labels rendered as SVG text on top of WebGL -->
        <g class="labels" v-if="graphUIStore.graphShowLabels">
          <g
            v-for="node in renderNodes"
            :key="node.id"
            :transform="`translate(${node.x},${node.y})`"
            class="node-label-group"
            :class="{ selected: node.selected }"
            @mousedown="onNodeDown($event, node as any)"
            @touchstart="onNodeDown($event, node as any)"
            @mouseup="onNodeUp(node as any)"
            @touchend="onNodeUp(node as any)"
            @click.stop="onNodeClick(node as any)"
          >
            <g :transform="`scale(${node.r})`" v-if="node.r * node.scale > 20">
              <text
                dominant-baseline="central"
                text-anchor="middle"
                fill="#fff"
                :font-size="labelFontSize"
                font-family="monospace"
                :transform="`scale(${node.label.scale})`"
                class="node-label"
              >
                <tspan
                  v-for="(line, i) in node.label.rows"
                  :key="i"
                  x="0"
                  :y="line.y * labelFontSize"
                >{{ line.text }}</tspan>
              </text>
              <text v-if="node.hidden" x="0.74" y="-0.68" font-size="0.38" fill="white"
                stroke="#132438" stroke-width="0.08" paint-order="stroke">+{{ node.hidden }}</text>
            </g>
          </g>
        </g>
        <foreignObject
          v-for="card in offerCards"
          :key="`offer-${card.repoId}`"
          class="offer-card-anchor"
          x="0" y="0" width="320" height="400"
          :transform="`translate(${card.x},${card.y}) scale(${1 / visualScale}) translate(${card.r * visualScale + 10},-20)`"
        >
          <OfferCard :offers="card.offers" />
        </foreignObject>
        <GraphFlowHandle
          v-if="!weightedPreview && selectedLinkData && selectedLinkVisuals"
          :link="selectedLinkData"
          :source-pos="selectedLinkVisuals.sourcePos"
          :target-pos="selectedLinkVisuals.targetPos"
          :source-r="selectedLinkVisuals.sourceR"
          :target-r="selectedLinkVisuals.targetR"
        />
      </g>
    </svg>
    <PhaseSearchModal
      v-if="showPhaseFilter"
      title="Filter by Phase"
      placeholder="Search phases..."
      @select="handlePhaseSelect"
      @close="showPhaseFilter = false"
    />

    <SpinOffApplyModal />
    <FormModalShell
      v-if="mergeSpaceOpen"
      show
      title="Merge idea space"
      role="dialog"
      aria-label="Merge idea space"
      width="min(92vw, 36rem)"
      :close-on-escape="!mergeSpaceBusy"
      @request-close="!mergeSpaceBusy && (mergeSpaceOpen = false)"
    >
      <MergeIdeaSpaceForm v-model:busy="mergeSpaceBusy" :destination="projectStore.projectPath" />
    </FormModalShell>

    <LayoutPreviewPanel
      v-if="layoutPreview"
      v-model:count="layoutPreviewCount"
      v-model:settings="layoutSettings"
      :method="layoutMethod"
      :changes="layoutPreview.changes"
      :saved="layoutPreview.saved"
      :solving="layoutSolving"
      @update:method="changeLayoutMethod"
      @apply="applyLayoutPreview"
      @cancel="cancelLayoutPreview"
      @reset-positions="resetLayoutPositions"
    />
    <GraphSidePanel v-else-if="graphUIStore.graphColorMode !== 'spin-off'" />
    <div class="top-controls">
      <div ref="depthRoot" class="branch-controls menu-anchor">
        <button class="control-btn" aria-label="Graph depth" aria-haspopup="menu" :aria-expanded="depthOpen"
          :disabled="graphUIStore.graphColorMode === 'spin-off'"
          :title="graphUIStore.graphColorMode === 'spin-off' ? 'Exit spin-off to change depth' : depthLabel"
          @click="depthOpen = !depthOpen">
          Depth · {{ depthLabel }} <ChevronDown :size="14" />
        </button>
        <div v-if="depthOpen" class="menu" role="menu" aria-label="Depth options" @click="depthOpen = false">
          <button v-for="(label, steps) in depths" :key="steps" class="menu-item" role="menuitemradio"
            :aria-checked="depthLabel === label" @click="changeGraphDepth(steps)">
            <Check :size="14" :style="{ visibility: depthLabel === label ? 'visible' : 'hidden' }" /> {{ label }}
          </button>
          <template v-if="projection">
            <div class="menu-separator"></div>
            <div class="menu-label">{{ projection.visible.size }} / {{ branches.children.size }} visible</div>
            <button v-if="graphUIStore.graphSelectedIdeaId && projection.open.has(graphUIStore.graphSelectedIdeaId)
              && branches.children.get(graphUIStore.graphSelectedIdeaId)?.size"
              class="menu-item" role="menuitem"
              @click="graphUIStore.branchOverrides[graphUIStore.graphSelectedIdeaId!] = false">Collapse</button>
            <button class="menu-item" role="menuitem" @click="resetBranches" title="Return to the initial graph depth">Reset</button>
          </template>
        </div>
      </div>

      <span
        v-if="dataStore.unreadableIdeas.length"
        class="unreadable-warning"
        :title="unreadableIdeasSummary"
      >! {{ dataStore.unreadableIdeas.length }} unreadable</span>
      <button class="control-btn" @click="dataStore.loadAllIdeas(projectStore.projectPath)" title="Reload Data">
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M23 4v6h-6"></path>
          <path d="M1 20v-6h6"></path>
          <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
        </svg>
      </button>
      <button class="control-btn" :disabled="weightedPreview" @click="randomizeLayout" title="Randomize Layout">
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="16 3 21 3 21 8"></polyline>
          <line x1="4" y1="20" x2="21" y2="3"></line>
          <polyline points="21 16 21 21 16 21"></polyline>
          <line x1="15" y1="15" x2="21" y2="21"></line>
          <line x1="4" y1="4" x2="9" y2="9"></line>
        </svg>
      </button>
      <button
        class="control-btn"
        :class="{ active: layoutPreview }"
        :disabled="layoutSolving && !layoutPreview"
        @click="layoutPreview ? cancelLayoutPreview() : startLayoutPreview()"
        :title="layoutPreview ? 'Cancel the layout preview' : 'Preview a graph layout and choose how many ideas to update'"
      >
        Layout
      </button>

      <button
        class="control-btn"
        @click="recenterGraph"
        title="Recenter camera and fit the nearest 90% of ideas with 1.2× breathing room"
        aria-label="Recenter graph"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="3"></circle>
          <path d="M12 2v4"></path>
          <path d="M12 18v4"></path>
          <path d="M2 12h4"></path>
          <path d="M18 12h4"></path>
        </svg>
      </button>

      <button 
        class="control-btn" 
        :class="{ active: graphUIStore.graphShowLabels }"
        @click="graphUIStore.toggleGraphShowLabels()"
        title="Toggle Labels"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
           <path d="M4 7V4h16v3"></path>
           <path d="M9 20h6"></path>
           <path d="M12 4v16"></path>
        </svg>
      </button>
      
      <!-- During spin-off mode the color-mode switch is replaced by the legend
           (they share .segmented-control styling). -->
      <div v-if="graphUIStore.graphColorMode !== 'spin-off'" class="segmented-control">
        <button
            class="segment-btn"
            :class="{ active: graphUIStore.graphColorMode === 'status' }"
            @click="graphUIStore.setGraphColorMode('status')"
        >Status</button>
        <button
            class="segment-btn"
            :class="{ active: graphUIStore.graphColorMode === 'priority' }"
            @click="graphUIStore.setGraphColorMode('priority')"
        >Prio</button>
        <button
            class="segment-btn"
            :class="{ active: graphUIStore.graphColorMode === 'custom' }"
            @click="graphUIStore.setGraphColorMode('custom')"
        >Custom</button>
        <button
            class="segment-btn"
            :class="{ active: graphUIStore.graphColorMode === 'activity' }"
            title="Recent access, fading: blue read or found by an agent, amber changed by an agent, green status set by an agent, pink edited by hand"
            @click="graphUIStore.setGraphColorMode('activity')"
        >Activity</button>
      </div>

      <div v-else class="segmented-control spinoff-legend">
        <span class="so-dot so-green"></span>kept
        <span class="so-dot so-orange"></span>both
        <span class="so-dot so-red"></span>spun&nbsp;off
      </div>

      <button
          v-if="graphUIStore.graphColorMode !== 'spin-off'"
          class="control-btn"
          @click="toggleSpinOffPreview"
          title="Spin-off preview: click ideas to toggle them as roots (green = kept, orange = both, red = spun off)"
      ><GitBranch /> Spin-off</button>

      <!-- In spin-off mode the button splits into apply + cancel (X exits the preview). -->
      <div v-else class="spinoff-split">
        <button
            class="spinoff-split-apply"
            :disabled="graphUIStore.spinOffPreviewRootIds.length === 0"
            @click="modalStore.openSpinOffApplyModal()"
            title="Apply the spin-off: write the selected branch into a new space"
        ><GitBranch /> Apply</button>
        <button
            class="spinoff-split-cancel"
            @click="graphUIStore.clearSpinOffPreview()"
            title="Exit spin-off preview"
        ><X /></button>
      </div>

      <button
        v-if="dataStore.access.writable && graphUIStore.graphColorMode !== 'spin-off'"
        type="button"
        class="control-btn merge-space-btn"
        aria-haspopup="dialog"
        @click="mergeSpaceOpen = true"
      >Merge idea space</button>

      <div v-if="graphUIStore.phaseFilter" class="phase-badge">
        <span>{{ graphUIStore.phaseFilter.phaseName }}</span>
        <button class="phase-badge-clear" @click="graphUIStore.clearPhaseFilter()" title="Clear phase filter"><X /></button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.graph-view {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
  width: 100%;
  height: 100%;
  background: #131313; /* GRAPH_BACKGROUND in webgl/background.ts */
  overflow: hidden;
  position: relative;
}

.graph-canvas {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
}

.graph-overlay {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.graph-overlay .labels {
  pointer-events: auto;
}

.offer-card-anchor {
  overflow: visible;
  pointer-events: none;
}

.linked-space-outline {
  fill-opacity: 0.05;
  stroke-opacity: 0.7;
  pointer-events: none;
  &.collapsed {
    fill-opacity: 0.16;
  }
  &.drop-target {
    stroke-opacity: 1;
  }
}

.linked-space-outline-hit {
  fill: none;
  stroke: transparent;
  pointer-events: stroke;
  cursor: pointer;
}

.node-label-group {
  cursor: pointer;
}

.node-label {
  pointer-events: none;
  user-select: none;
}

/* Optimize rendering while zooming */
.is-zooming .labels,
.hide-labels .labels {
    display: none;
}

.unreadable-warning {
  color: #f85149;
  font-weight: bold;
  cursor: help;
}

.branch-controls {
  display: flex;
  flex-wrap: wrap;
  max-width: 100%;
  box-sizing: border-box;
  .control-btn { height: 34px; flex-wrap: nowrap; gap: 6px; white-space: nowrap; }
  .menu { left: 0; right: auto; }
}

.top-controls {
  grid-row: 1;
  grid-column: 1;
  margin: 10px 10px 0;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  z-index: 100;
  align-items: center;
  pointer-events: none;
}

.top-controls > * {
  pointer-events: auto;
}

.merge-space-btn { white-space: nowrap; }

.control-btn {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 4px;
  color: #fff;
  padding: 6px;
  opacity: 0.6;
  cursor: pointer;
  transition: all 0.2s;
  display: flex;
  align-items: center;
  justify-content: center;
}

.control-btn:hover {
  opacity: 1;
  background: rgba(255, 255, 255, 0.15);
  border-color: rgba(255, 255, 255, 0.3);
}

.control-btn.active {
    opacity: 1;
    background: rgba(74, 222, 128, 0.2);
    border-color: rgba(74, 222, 128, 0.5);
    color: #4ade80;
    box-shadow: 0 0 8px rgba(74, 222, 128, 0.2);
}

.segmented-control {
    display: flex;
    background: rgba(0, 0, 0, 0.3);
    border-radius: 4px;
    padding: 2px;
    border: 1px solid rgba(255, 255, 255, 0.1);
}

.segment-btn {
    background: transparent;
    border: none;
    color: #888;
    padding: 4px 8px;
    border-radius: 3px;
    font-size: 0.8rem;
    cursor: pointer;
    transition: all 0.2s;
}

.segment-btn:hover {
    color: #ccc;
}

.segment-btn.active {
    background: rgba(255, 255, 255, 0.1);
    color: #fff;
    font-weight: 500;
}

.phase-badge {
    display: flex;
    align-items: center;
    gap: 4px;
    background: rgba(74, 222, 128, 0.15);
    border: 1px solid rgba(74, 222, 128, 0.4);
    border-radius: 4px;
    padding: 4px 8px;
    color: #4ade80;
    font-size: 0.8rem;

    .phase-badge-clear {
        background: none;
        border: none;
        color: #4ade80;
        cursor: pointer;
        padding: 0 2px;
        font-size: 1rem;
        line-height: 1;
        opacity: 0.7;
        &:hover { opacity: 1; }
    }
}

/* Spin-off preview legend reuses .segmented-control's box; just lays out the dots. */
.spinoff-legend {
    align-items: center;
    gap: 4px;
    padding: 4px 8px;
    color: #ddd;
    font-size: 0.8rem;
}

/* Apply + × cancel live in one box matching the spin-off mode button chrome. */
.spinoff-split {
    display: flex;
    align-items: stretch;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 4px;
    overflow: hidden;
}
.spinoff-split button {
    background: transparent;
    border: none;
    color: #fff;
    padding: 6px 10px;
    font-size: 0.8rem;
    cursor: pointer;
    transition: all 0.2s;
}
.spinoff-split button:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.15);
}
.spinoff-split .spinoff-split-apply:disabled {
    color: #666;
    cursor: not-allowed;
}
.spinoff-split .spinoff-split-cancel {
    border-left: 1px solid rgba(255, 255, 255, 0.1);
    color: #f85149;
    font-size: 1rem;
    line-height: 1;
}
.spinoff-split .spinoff-split-cancel:hover {
    background: rgba(248, 81, 73, 0.2);
}

.so-dot {
    display: inline-block;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    margin-right: 2px;
}
.so-green { background: #3fb950; }
.so-orange { background: #f0883e; }
.so-red { background: #f85149; }
</style>
