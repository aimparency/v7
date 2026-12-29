import { settleBranches, OUTER_MARGIN_FACTOR, FLOW_FORCE, GLOBAL_FORCE } from '../utils/settle-branches'
import { indexBranches, visibleBranches } from "../utils/progressive-graph"
import { computed, ref, shallowRef, watch } from 'vue'
import { useDataStore } from '../stores/data'
import { useGraphUIStore } from '../stores/ui/graph-store'
import { useProjectStore } from '../stores/project-store'
import { useMapStore, LOGICAL_HALF_SIDE } from '../stores/map'
import * as vec2 from '../utils/vec2'
import { loadAllPositions, savePositions, loadCamera, saveCamera } from '../utils/db'
import { nodeRadius, normalizedFlowForceWeights, positionCentroid, surfaceMovementShares } from '../utils/graph-forces'
import { priorityColor, priorityLogMagnitude } from '../utils/priority-color'
import { minimumGapPush, similarityPairs, type SemanticPair } from '../utils/autolayout'
import { centreOf, loadSubspaceLayout, placeAround, saveSubspaceLayout } from '../utils/subspace-layout'

// Constants
// The minimum distance's push per separation weight while the Layout panel is
// open: at the default weight (4), about as strong as a connection's pull.
const MINIMUM_GAP_FORCE = 0.1

type Box = [number, number, number, number]

export interface GraphNode {
  id: string
  // MapNode props
  pos: vec2.T
  renderPos: vec2.T
  r: number
  // Graph props
  text: string
  status: string
  value: number
  shift: vec2.T
  freezeFactor: number
  color?: string
  customColor?: string | null
  freezeCounter?: number
  loadable?: boolean
  isRepo?: boolean // black-box linked-repo node (read-only, not a real idea)
  host?: string // a linked space's address on its server
  linked?: boolean // an idea of a linked space opened in place: read-only here
  pending?: boolean // a space offered and not accepted yet
  space?: string // the space opened in place this node's idea belongs to (its repoId)
  unreadable?: string // load error of an idea file the backend cannot read (read-only warning node)
}

// A real, editable idea: not a linked-repo box or an unreadable-idea warning.
export const isIdeaNode = (node: Pick<GraphNode, 'isRepo' | 'unreadable' | 'linked'>) => !node.isRepo && !node.unreadable && !node.linked

export interface GraphLink {
  source: GraphNode
  target: GraphNode
  relativePosition: vec2.T
  weight: number
  share: number
  flowValue: number
  attributionShare: number // share of the source's value that comes from the target
  forceWeight: number
}

// Helper: Sweep and Prune (1-axis sort)
function sweepAndPrune(boxes: Box[], indices: Uint32Array, n: number) {
  const view = indices.subarray(0, n)

  // Sort indices based on minX (box[0]) - fast if nearly sorted
  view.sort((a, b) => {
      const boxA = boxes[a]
      const boxB = boxes[b]
      if (!boxA || !boxB) return 0
      return boxA[0] - boxB[0]
  })

  const results: [number, number][] = []

  for (let i = 0; i < n; i++) {
    const iA = view[i]!
    const boxA = boxes[iA] 
    if (!boxA) continue

    for (let j = i + 1; j < n; j++) {
      const iB = view[j]!
      const boxB = boxes[iB]
      if (!boxB) continue

      // Break if no overlap on X axis possible
      if (boxB[0] > boxA[2]) break

      // Check Y overlap
      if (boxA[3] >= boxB[1] && boxA[1] <= boxB[3]) {
        results.push([iA, iB] as [number, number])
      }
    }
  }
  return results
}

export function useGraphSimulation() {
  const dataStore = useDataStore()
  const projectStore = useProjectStore()
  const graphUIStore = useGraphUIStore()
  const mapStore = useMapStore()

  // State
  const nodes = shallowRef<GraphNode[]>([])
  const links = shallowRef<GraphLink[]>([])
  const nodeMap = new Map<string, GraphNode>()
  
  // Layout State
  const loadedPositions = new Map<string, { x: number, y: number }>()
  const freezings = new Map<string, number>()
  const graphExtent = ref(2000) // side of a square holding every idea with room to spare
  const cameraTarget = vec2.create()
  let lastSelectedIdeaId: string | null = null
  let wasTracking = false
  
  // Simulation Control
  let animFrameId: number | null = null
  let saveIntervalId: number | null = null
  const trigger = ref(0) // For driving computed props
  const tickCallbacks: (() => void)[] = []

  const onTick = (cb: () => void) => {
    tickCallbacks.push(cb)
  }

  let layoutPositionPreview: 'normal' | 'frozen' | 'settling' = 'normal'
  const setLayoutPositionPreview = (mode: typeof layoutPositionPreview) => {
    layoutPositionPreview = mode
  }
  const setLayoutPositions = (positions: ReadonlyMap<string, readonly [number, number]>) => {
    for (const node of nodes.value) {
      const position = positions.get(node.id)
      if (!position) continue
      node.pos = [...position]
      node.renderPos = [...position]
      node.shift = [0, 0]
    }
    trigger.value++
  }

  // While the Layout panel is open, as in the layout solver: every two ideas
  // closer than its minimum distance (`space`, in radius sums) push apart
  // (`separation` is its weight), and every idea is pulled toward its most
  // similar ideas (same pairs and shares, `semantic` is its weight). Each
  // pair moves split by surface like a connection, so neither can translate
  // the graph as a whole; a similar pair pulls with the mean of its shares.
  let minimumGap: { space: number; separation: number } | null = null
  let similarity: { from: GraphNode; into: GraphNode; length: number; weight: number }[] = []
  const setLayoutForces = (forces: { semanticPairs: readonly SemanticPair[]; semantic: number; space: number; separation: number } | null) => {
    minimumGap = forces && forces.separation > 0 ? { space: forces.space, separation: forces.separation } : null
    if (!forces || forces.semantic <= 0) {
      similarity = []
      return
    }
    const current = nodes.value
    const indexOf = new Map(current.map((node, index) => [node.id, index]))
    const connected = new Set(links.value.flatMap(link => [`${link.source.id}>${link.target.id}`, `${link.target.id}>${link.source.id}`]))
    similarity = similarityPairs(indexOf, forces.semanticPairs, (a, b) => connected.has(`${current[a]!.id}>${current[b]!.id}`))
      .map(({ a, b, stretch, shareA, shareB }) => ({ from: current[a]!, into: current[b]!, length: forces.space * stretch, weight: forces.semantic * (shareA + shareB) / 2 }))
  }

  const branches = computed(() => indexBranches(dataStore.graphData.nodes, dataStore.graphData.links))
  const projection = computed(() => graphUIStore.branchSteps && !graphUIStore.phaseFilter && graphUIStore.graphColorMode !== 'spin-off'
    ? visibleBranches(branches.value, graphUIStore.branchSteps, graphUIStore.branchOverrides, graphUIStore.graphSelectedIdeaId)
    : null)

  // --- Data Sync ---
  const updateGraphData = () => {
    const { nodes: allRawNodes, links: allRawLinks } = dataStore.graphData
    const filter = graphUIStore.phaseFilter

    // Apply phase filter: only include visible + loadable idea IDs
    let rawNodes = allRawNodes
    let rawLinks = allRawLinks
    let visibleSet: Set<string> | null = null
    let loadableSet: Set<string> | null = null

    if (filter) {
      visibleSet = new Set(filter.visibleIds)
      loadableSet = new Set(filter.loadableIds)
      const allowedIds = new Set([...filter.visibleIds, ...filter.loadableIds])
      // Repo, unreadable and opened linked-space nodes belong to no phase, so
      // they'd be filtered out by id. Keep their links to visible ideas, and
      // let them ride along; a linked space's ideas hang on its node.
      const unphasedIds = new Set(allRawNodes.filter(n => n.isRepo || n.unreadable || n.linked || n.space).map(n => n.id))
      const linkedSpaceIds = new Set(allRawNodes.filter(n => n.linked || n.space).map(n => n.id))
      const kept = (id: string) => allowedIds.has(id) || unphasedIds.has(id)
      rawLinks = allRawLinks.filter(l =>
        kept(l.source) && kept(l.target) && (allowedIds.has(l.source) || allowedIds.has(l.target) || linkedSpaceIds.has(l.source))
      )
      const linkedIds = new Set(rawLinks.flatMap(l => [l.source, l.target]))
      rawNodes = allRawNodes.filter(n => allowedIds.has(n.id) || (unphasedIds.has(n.id) && linkedIds.has(n.id)))
    }

    if (projection.value) {
      const { visible } = projection.value
      const keep = (id: string) => !branches.value.children.has(id) || visible.has(id)
      rawNodes = rawNodes.filter(n => keep(n.id))
      rawLinks = rawLinks.filter(l => keep(l.source) && keep(l.target))
    }

    // Calculate Average Value for sizing
    let totalValue = 0
    for (const n of rawNodes) totalValue += (n.value || 0)
    const avgValue = rawNodes.length > 0 ? totalValue / rawNodes.length : 0
    
    // Calculate Priority Range if needed
    let priorityMagnitude = 1
    if (graphUIStore.graphColorMode === 'priority') {
      priorityMagnitude = priorityLogMagnitude(
        rawNodes.map(node => dataStore.getIdeaPriority(node.id))
      )
    }
    
    const SPACING_FACTOR = 64
    const newNodes: GraphNode[] = []
    const added = new Set<string>()
    const expanding = nodes.value.length > 0 && !!projection.value
    // A space that closes: its node appears at its ideas' centre of mass (they
    // are still in nodeMap during this pass), and their layout is kept. One
    // that opens: its ideas appear in their kept layout, their centre of mass
    // where its node was.
    const membersOf = (spaceId: string) => [...nodeMap.values()].filter(node => node.space === spaceId)
    const closingCentre = (spaceId: string): vec2.T | undefined => {
      const members = membersOf(spaceId)
      if (members.length === 0) return undefined
      saveSubspaceLayout(projectStore.projectPath, spaceId, members)
      return centreOf(members.map(member => member.renderPos))
    }
    const opening = new Map<string, Map<string, vec2.T>>()
    const openingPosition = (spaceId: string, id: string): vec2.T | undefined => {
      if (!opening.has(spaceId)) {
        const node = nodeMap.get(spaceId)
        const ids = node ? rawNodes.filter(raw => raw.space === spaceId && !nodeMap.has(raw.id)).map(raw => raw.id) : []
        opening.set(spaceId, node ? placeAround(node.renderPos, ids, loadSubspaceLayout(projectStore.projectPath, spaceId)) : new Map())
      }
      return opening.get(spaceId)!.get(id)
    }

    rawNodes.forEach(raw => {
      let existing = nodeMap.get(raw.id)
      const val = raw.value || 0
      const radius = nodeRadius(val, avgValue)
      
      let color: string | undefined = undefined
      if (graphUIStore.graphColorMode === 'priority') {
        const p = dataStore.getIdeaPriority(raw.id)
        color = priorityColor(p, priorityMagnitude)
      }

      const isLoadable = loadableSet ? loadableSet.has(raw.id) : false

      if (!existing) {
        if (expanding && projection.value?.visible.has(raw.id)) added.add(raw.id)
        const loaded = loadedPositions.get(raw.id)
        const anchor = raw.spawnNear ?? (projection.value ? branches.value.parent.get(raw.id) : undefined)
        const near = anchor ? nodeMap.get(anchor)?.pos : undefined
        const pos: vec2.T = (raw.space ? openingPosition(raw.space, raw.id) : raw.isRepo ? closingCentre(raw.id) : undefined)
          ?? (loaded ? [loaded.x, loaded.y] : [(near?.[0] ?? 0) + Math.random() * 100 - 50, (near?.[1] ?? 0) + Math.random() * 100 - 50])
        existing = {
          id: raw.id,
          text: raw.text,
          status: raw.status,
          r: radius,
          value: val,
          pos,
          renderPos: vec2.clone(pos),
          shift: [0, 0],
          freezeFactor: 0,
          freezeCounter: 0,
          color,
          customColor: raw.color ?? null,
          loadable: isLoadable,
          isRepo: raw.isRepo ?? false,
          host: raw.host,
          linked: raw.linked,
          pending: raw.pending,
          space: raw.space,
          unreadable: raw.unreadable
        }
        nodeMap.set(raw.id, existing)
      } else {
        existing.text = raw.text
        existing.status = raw.status
        existing.value = val
        existing.r = radius
        existing.color = color
        existing.customColor = raw.color ?? null
        existing.loadable = isLoadable
        existing.isRepo = raw.isRepo ?? false
        existing.host = raw.host
        existing.linked = raw.linked
        existing.pending = raw.pending
        existing.space = raw.space
        existing.unreadable = raw.unreadable
        if (!existing.renderPos) existing.renderPos = vec2.clone(existing.pos)
      }
      newNodes.push(existing)
    })

    if (nodeMap.size > newNodes.length) {
      const newIds = new Set(newNodes.map(n => n.id))
      for (const id of nodeMap.keys()) {
        if (!newIds.has(id)) {
          const [x, y] = nodeMap.get(id)!.pos
          loadedPositions.set(id, { x, y })
          nodeMap.delete(id)
        }
      }
    }
    
    
    const newLinks: GraphLink[] = []
    rawLinks.forEach(l => {
      const source = nodeMap.get(l.source)
      const target = nodeMap.get(l.target)
      if (source && target) {
        newLinks.push({
          source,
          target,
          relativePosition: l.relativePosition || [0, 0],
          weight: l.weight || 1,
          share: l.share || 0,
          flowValue: l.flowValue || 0,
          attributionShare: l.attributionShare || 0,
          forceWeight: 0.5
        })
      }
    })
    const flowForceWeights = normalizedFlowForceWeights(newLinks.map(link => ({
      sourceId: link.source.id,
      targetId: link.target.id,
      flowValue: link.flowValue,
    })))
    newLinks.forEach((link, index) => {
      link.forceWeight = flowForceWeights[index]!
    })
    if (added.size) settleBranches(newNodes, newLinks, added, graphUIStore.graphSelectedIdeaId)
    nodes.value = newNodes
    links.value = newLinks
    
    if (newNodes.length > 0) {
        let totalArea = 0
        for (const n of newNodes) totalArea += Math.PI * (n.r * n.r)
        const expandedArea = totalArea * SPACING_FACTOR
        graphExtent.value = Math.sqrt(expandedArea)
    }
  }

  // --- Physics Helpers ---
  const reusable = {
    r: [] as number[],
    pos: [] as vec2.T[],
    boxes: [] as Box[],
    indices: new Uint32Array(0),
    lastCount: 0
  }
  const hShift = vec2.create()

  const calcShiftAndApply = (
    marginFactor: number, 
    d: number, 
    ab: vec2.T, 
    rA: number, 
    rB: number, 
    rSum: number,
    shiftA: vec2.T, 
    shiftB: vec2.T
  ) => {
    const correction = marginFactor - d / rSum
    const movement = surfaceMovementShares(rA, rB)

    // `ab * correction` is the total pair separation. Split movement by
    // inverse surface/mass so rA²·ΔA + rB²·ΔB = 0: internal collisions cannot
    // translate the graph as a whole.
    vec2.scale(hShift, ab, -correction * movement.from)
    vec2.add(shiftA, shiftA, hShift)
    vec2.scale(hShift, ab, correction * movement.into)
    vec2.add(shiftB, shiftB, hShift)
  }

  // --- Main Simulation Loop ---
      const layout = () => {
      let hasVisualChange = false
  
      // Run registered callbacks (e.g. interaction updates)
      tickCallbacks.forEach(cb => cb())

    if (mapStore.anim.update) {
      mapStore.anim.update()
    }
    
    // Camera Pan/Zoom Logic (simplified port from View)
    // We'll keep the interaction-dependent relative update logic here? 
    // Or assume it's handled by interaction composable updating mapStore?
    // The "updateRelativeDeltaWhileLayouting" function depends on mapStore.layoutCandidate
    // We should export a way to do that or keep it here if we pass layoutCandidate in.
    // Ideally, the physics loop just respects the positions.
    // But updateRelativeDeltaWhileLayouting modifies relativePosition based on drag.
    // Let's include that function here as it touches Data (Link relative pos).
    
    const lc = mapStore.layoutCandidate
    if (mapStore.layouting && lc) {
        // We need layoutingHandlePos from interaction... 
        // This is a coupling point. 
        // For now, let's assume the View or Interaction updates the link.relativePosition
        // OR we duplicate the logic here if we can access the handle pos.
        // Actually, updateRelativeDeltaWhileLayouting was in View.
        // Let's defer this specific interaction logic to be called from View or Interaction,
        // or passed in.
    }

    // Camera Auto-Pan (Smooth)
    const currentIdeaId = graphUIStore.graphSelectedIdeaId
    
    // Detect target change or tracking start to prevent jumps. While a camera
    // flight runs, keep following it so tracking resumes from where it landed.
    if (currentIdeaId !== lastSelectedIdeaId || (mapStore.isTracking && !wasTracking) || mapStore.anim.update) {
        cameraTarget[0] = mapStore.offset[0]
        cameraTarget[1] = mapStore.offset[1]
    }
    lastSelectedIdeaId = currentIdeaId
    wasTracking = mapStore.isTracking

    if (!mapStore.panBeginning && !mapStore.dragBeginning && !mapStore.anim.update && mapStore.isTracking) {
        // Recovery from NaN
        if (isNaN(mapStore.offset[0]) || isNaN(mapStore.offset[1])) {
            console.warn('Recovering from NaN offset')
            mapStore.offset[0] = 0
            mapStore.offset[1] = 0
            cameraTarget[0] = 0
            cameraTarget[1] = 0
        }
        if (isNaN(mapStore.scale) || !isFinite(mapStore.scale)) {
            mapStore.scale = 1
        }

        if (currentIdeaId) {
            const node = nodeMap.get(currentIdeaId)
            if (node) {
                const focus = mapStore.nodeFocusFrame(node)
                const ultimateTargetX = focus.offset[0]
                const ultimateTargetY = focus.offset[1]
                
                // Distance to ultimate target for zoom logic
                const totalDx = ultimateTargetX - mapStore.offset[0]
                const totalDy = ultimateTargetY - mapStore.offset[1]
                const totalDist = Math.sqrt(totalDx*totalDx + totalDy*totalDy)

                // 1. Update cameraTarget (smoothing layer)
                cameraTarget[0] += (ultimateTargetX - cameraTarget[0]) * 0.1
                cameraTarget[1] += (ultimateTargetY - cameraTarget[1]) * 0.1
                
                // 2. Update real offset (ease-in effect)
                const dx = cameraTarget[0] - mapStore.offset[0]
                const dy = cameraTarget[1] - mapStore.offset[1]

                if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) {
                    mapStore.offset[0] += dx * 0.1
                    mapStore.offset[1] += dy * 0.1
                }

                // 3. Dynamic zoom based on total distance
                // Rests at the focus zoom; zooms out while the idea is far away.
                let targetScale = 1 / (1 / focus.scale + totalDist * 0.75 / LOGICAL_HALF_SIDE)

                if (isNaN(targetScale) || !isFinite(targetScale)) {
                    targetScale = 1
                }

                const dScale = targetScale - mapStore.scale
                // Stop if relative difference is less than 1% (hysteresis/deadzone)
                // BUT only if we are close to the target (dist < radius).
                // If we are far, we want to track precise zoom-out based on distance.
                const deadzone = mapStore.scale * 0.01
                if (totalDist > node.r || Math.abs(dScale) > deadzone) {
                    mapStore.scale += dScale * 0.05
                }
            }
        }
    }

    const currentNodes = nodes.value
    const currentLinks = links.value
    const count = currentNodes.length

    if (count > 0 && layoutPositionPreview !== 'frozen') {
        // Prepare Arrays
        const r = reusable.r
        const positions = reusable.pos
        const boxes = reusable.boxes
        
        if (r.length < count) {
            r.length = count
            positions.length = count
            boxes.length = count
        }

        // Manage indices buffer
        if (reusable.indices.length < count) {
            const newSize = Math.max(count, Math.ceil(reusable.indices.length * 1.5))
            reusable.indices = new Uint32Array(newSize)
            reusable.lastCount = 0 // Force reset
        }
        
        // If node count changed, reset indices to identity to ensure validity.
        // We rely on sorting in sweepAndPrune to restore order.
        if (reusable.lastCount !== count) {
            for(let i=0; i<count; i++) reusable.indices[i] = i
            reusable.lastCount = count
        }

        for (let i = 0; i < count; i++) {
            const n = currentNodes[i]!
            r[i] = n.r
            positions[i] = n.pos
            vec2.scale(n.shift, n.shift, 0)
            const br = n.r * Math.max(OUTER_MARGIN_FACTOR, minimumGap?.space ?? 0)
            boxes[i] = [n.pos[0] - br, n.pos[1] - br, n.pos[0] + br, n.pos[1] + br]
        }

        // Debug Setup - Track force contributions for selected node
        const debugId = graphUIStore.graphSelectedIdeaId
        const debugNode = debugId ? nodeMap.get(debugId) : null
        const shouldLog = debugNode && (trigger.value % 60 === 0)

        // Track force contributions: how much each force type contributes to the selected node's movement
        const forceContributions = {
          flow: vec2.create() as vec2.T,
          collision: vec2.create() as vec2.T,
          global: vec2.create() as vec2.T
        }

        // Flow Forces
        const delta = vec2.create()
        const targetPos = vec2.create()
        const targetShift = vec2.create()

        for (const link of currentLinks) {
            const from = link.source
            const into = link.target
            const rSum = from.r + into.r
            const movement = surfaceMovementShares(from.r, into.r)
            
            vec2.scale(delta, link.relativePosition, rSum)

            // Connection strength is normalized at both incident ideas and
            // combined symmetrically, so thick flows matter more without
            // breaking the equal-and-opposite pair-force invariant.
            const flowWeight = link.forceWeight

            // Parent
            vec2.sub(targetPos, from.pos, delta)
            vec2.sub(targetShift, targetPos, into.pos)
            vec2.scale(targetShift, targetShift, movement.into * flowWeight)
            vec2.add(into.shift, into.shift, targetShift)

            // Child
            vec2.add(targetPos, into.pos, delta)
            vec2.sub(targetShift, targetPos, from.pos)
            vec2.scale(targetShift, targetShift, movement.from * flowWeight)
            vec2.add(from.shift, from.shift, targetShift)
        }

        for (const { from, into, length, weight } of similarity) {
            vec2.sub(delta, into.pos, from.pos)
            const distance = vec2.len(delta)
            const reach = length * (from.r + into.r)
            if (distance <= reach) continue
            const movement = surfaceMovementShares(from.r, into.r)
            vec2.scale(targetShift, delta, (1 - reach / distance) * weight * movement.from)
            vec2.add(from.shift, from.shift, targetShift)
            vec2.scale(targetShift, delta, -(1 - reach / distance) * weight * movement.into)
            vec2.add(into.shift, into.shift, targetShift)
        }

        // Capture flow force contribution (shift accumulated so far is from flow and similarity forces only)
        if (shouldLog && debugNode) {
            forceContributions.flow[0] = debugNode.shift[0]
            forceContributions.flow[1] = debugNode.shift[1]
        }

        for (let i = 0; i < count; i++) {
            const n = currentNodes[i]!
            vec2.scale(n.shift, n.shift, FLOW_FORCE)
        }

        // Collisions
        const intersections = sweepAndPrune(boxes, reusable.indices, count)
        const ab = vec2.create()
        
        for (const [iA, iB] of intersections) {
            if (iA === undefined || iB === undefined || iA >= count || iB >= count) continue
            const nA = currentNodes[iA]
            const nB = currentNodes[iB]
            if (!nA || !nB) continue
            
            vec2.sub(ab, nB.pos, nA.pos)
            const rSum = nA.r + nB.r
            let d = vec2.len(ab)
            
            if (d === 0) {
                const x = Math.random() * 2 - 1
                const y = Math.sqrt(1 - x * x) * (Math.random() > 0.5 ? 1 : -1)
                ab[0] = x * rSum; ab[1] = y * rSum
            }
            
            if (d < rSum) {
                calcShiftAndApply(1, d, ab, nA.r, nB.r, rSum, nA.shift, nB.shift)
            }
            if (d < rSum * OUTER_MARGIN_FACTOR) {
                calcShiftAndApply(OUTER_MARGIN_FACTOR, d, ab, nA.r, nB.r, rSum, nA.shift, nB.shift)
            }
            if (minimumGap) {
                const length = vec2.len(ab)
                const push = minimumGapPush(d, rSum, minimumGap.space) * minimumGap.separation * MINIMUM_GAP_FORCE * rSum / length
                if (push > 0) {
                    const movement = surfaceMovementShares(nA.r, nB.r)
                    vec2.scale(hShift, ab, -push * movement.from)
                    vec2.add(nA.shift, nA.shift, hShift)
                    vec2.scale(hShift, ab, push * movement.into)
                    vec2.add(nB.shift, nB.shift, hShift)
                }
            }
        }

        // Capture shift before scaling to get collision contribution
        let shiftBeforeGlobal: vec2.T | null = null
        if (shouldLog && debugNode) {
            shiftBeforeGlobal = vec2.clone(debugNode.shift)
            // Collision contribution = total shift minus flow
            vec2.sub(forceContributions.collision, debugNode.shift, forceContributions.flow)
        }

        // Global Force & Apply
        const now = Date.now()
        const FREEZE_DURATION = 10000
        
        // Calculate rendering scale factor 's'
        const currentScale = mapStore.scale || 1
        const s = (currentScale * mapStore.halfSide) / (LOGICAL_HALF_SIDE || 1000) || 1

        // Apply the common simulation scale and the only intentional external
        // force before limiting movement. Limit every node by one shared
        // factor: clamping endpoints independently would destroy the balanced
        // pair invariant and introduce translation on large corrections.
        let largestShiftComponent = 0
        for (let i = 0; i < count; i++) {
            const n = currentNodes[i]!

            vec2.scale(n.shift, n.shift, GLOBAL_FORCE)

            largestShiftComponent = Math.max(
                largestShiftComponent,
                Math.abs(n.shift[0]),
                Math.abs(n.shift[1])
            )
        }
        const maxMove = (graphExtent.value || 2000) * 0.1
        const sharedMovementScale = largestShiftComponent > maxMove
            ? maxMove / largestShiftComponent
            : 1

        // Pair forces cancel out, but freezing and dragging don't: without a
        // correction the whole graph slowly drifts away. Remove the mean shift
        // of the freely moving ideas so the layout stays where it is.
        const isPinned = (n: GraphNode) =>
            (n.id === mapStore.dragCandidate?.id && mapStore.dragBeginning) ||
            (mapStore.layouting && mapStore.layoutCandidate?.frozenIdeaId === n.id)
        const drift: vec2.T = [0, 0]
        let freeCount = 0
        for (let i = 0; i < count; i++) {
            const n = currentNodes[i]!
            if (sharedMovementScale < 1) {
                vec2.scale(n.shift, n.shift, sharedMovementScale)
            }
            const releaseTime = freezings.get(n.id)
            if (releaseTime !== undefined) {
                const elapsed = now - releaseTime
                if (elapsed < FREEZE_DURATION) {
                    vec2.scale(n.shift, n.shift, elapsed / FREEZE_DURATION)
                } else {
                    freezings.delete(n.id)
                }
            }
            if (!isPinned(n)) {
                vec2.add(drift, drift, n.shift)
                freeCount++
            }
        }
        if (freeCount > 0) vec2.scale(drift, drift, 1 / freeCount)

        for (let i = 0; i < count; i++) {
            const n = currentNodes[i]!

            // Debug logging for selected node
            if (shouldLog && n.id === debugId && shiftBeforeGlobal) {
                // Global contribution = shift after global - shift before global (scaled)
                const scaledBeforeGlobal = vec2.create()
                vec2.scale(scaledBeforeGlobal, shiftBeforeGlobal, GLOBAL_FORCE * sharedMovementScale)
                vec2.sub(forceContributions.global, n.shift, scaledBeforeGlobal)

                console.group(`[GraphForce] ${n.text} (every 60 frames)`)
                console.table({
                    Flow: { x: forceContributions.flow[0].toFixed(2), y: forceContributions.flow[1].toFixed(2) },
                    Collision: { x: forceContributions.collision[0].toFixed(2), y: forceContributions.collision[1].toFixed(2) },
                    Global: { x: forceContributions.global[0].toFixed(2), y: forceContributions.global[1].toFixed(2) },
                    TotalShift: { x: n.shift[0].toFixed(2), y: n.shift[1].toFixed(2) },
                    Position: { x: n.pos[0].toFixed(2), y: n.pos[1].toFixed(2) }
                })
                console.groupEnd()
            }
            
            // Check dragging
            if (n.id === mapStore.dragCandidate?.id && mapStore.dragBeginning) {
                // Sync renderPos to pos during drag
                n.renderPos[0] = n.pos[0]
                n.renderPos[1] = n.pos[1]
                hasVisualChange = true
                n.freezeCounter = 0
            } else if (mapStore.layouting && mapStore.layoutCandidate?.frozenIdeaId === n.id) {
                // While dragging a connection handle, keep the opposite endpoint stable.
                n.shift[0] = 0
                n.shift[1] = 0
                n.renderPos[0] = n.pos[0]
                n.renderPos[1] = n.pos[1]
            } else {
                // Removed skip logic to ensure realtime updates and prevent jumps.
                // Internal vs render position split handles performance optimization.

                // Physics Update: Always apply shift to resolve tensions
                vec2.sub(n.shift, n.shift, drift)
                vec2.add(n.pos, n.pos, n.shift)

                // Visual Update Logic: Manhattan distance > 0.5px screen space
                const dx = Math.abs(n.pos[0] - n.renderPos[0])
                const dy = Math.abs(n.pos[1] - n.renderPos[1])
                
                if ((dx + dy) * s > 0.5) {
                    n.renderPos[0] = n.pos[0]
                    n.renderPos[1] = n.pos[1]
                    hasVisualChange = true
                }
            }
        }
    }
    
    if (hasVisualChange || mapStore.anim.update || mapStore.layouting || mapStore.dragBeginning) {
        trigger.value++
    }
    animFrameId = requestAnimationFrame(layout)
  }

  const randomizeLayout = () => {
    const range = (graphExtent.value || 2000) * Math.SQRT1_2 // half the area: compact, the simulation spreads it
    nodes.value.forEach(n => {
      n.pos[0] = (Math.random() - 0.5) * range
      n.pos[1] = (Math.random() - 0.5) * range
      vec2.scale(n.shift, n.shift, 0)
    })
    freezings.clear()
  }

  // --- Lifecycle ---
  // The project this view was opened on: when it unmounts because the project
  // is being closed, the store's path is already empty.
  const projectPath = projectStore.projectPath
  // Graph data waits for the saved positions, or nodes would start at random ones.
  let positionsApplied = false
  let disposed = false
  const refreshGraphData = () => { if (positionsApplied) updateGraphData() }
  watch(() => dataStore.graphData, refreshGraphData, { deep: true })
  watch(() => graphUIStore.graphColorMode, refreshGraphData)
  watch(() => graphUIStore.phaseFilter, refreshGraphData)
  watch(projection, refreshGraphData)

  const saveOpenSpaceLayouts = () => {
    const bySpace = new Map<string, GraphNode[]>()
    for (const node of nodes.value) if (node.space) bySpace.set(node.space, [...bySpace.get(node.space) ?? [], node])
    for (const [spaceId, members] of bySpace) saveSubspaceLayout(projectPath, spaceId, members)
  }

  const init = async () => {
    mapStore.setNodeGetter((id) => nodeMap.get(id))

    // Load positions
    let restoredCamera = false
    try {
      const positions = await loadAllPositions()
      if (disposed) return
      // The graph's mass point sits at (0, 0): the physics keeps it where it
      // is (see the drift correction), so put it there once on load.
      const centroid = positionCentroid(positions, dataStore.ownIdeas.map(idea => idea.id))
      for (const [id, pos] of positions) {
        if (dataStore.ideas[id]) positions.set(id, { x: pos.x - centroid.x, y: pos.y - centroid.y })
      }
      positions.forEach((v, k) => loadedPositions.set(k, v))
      for (const [id, pos] of positions) {
        const node = nodeMap.get(id)
        if (node) node.pos = [pos.x, pos.y]
      }
      
      const camera = await loadCamera(projectPath)
      if (disposed) return
      restoredCamera = !!camera
      if (camera) {
        // Moved with the ideas, so the view shows what it showed before.
        mapStore.offset = vec2.fromValues(camera.x + centroid.x, camera.y + centroid.y)
        mapStore.scale = camera.scale
        cameraTarget[0] = mapStore.offset[0]
        cameraTarget[1] = mapStore.offset[1]
      }
    } catch (e) {
      console.error("Failed to load positions", e)
    }

    positionsApplied = true
    updateGraphData()
    trigger.value++ // Force initial render to pick up calculated sizes/positions
    // Without a saved pan and zoom for this project, start with the whole graph
    // in view. Nodes without saved positions are a small blob about to spread:
    // fitting that would zoom in so far that they all leave the view.
    if (!restoredCamera && nodes.value.some((node) => loadedPositions.has(node.id))) {
      mapStore.centerOnGraph(nodes.value, 1, { percentile: 0.9, zoomOut: 1.2 })
    }
    layout()
    
    saveIntervalId = setInterval(async () => {
        if (nodes.value.length > 0 && layoutPositionPreview === 'normal') {
            const toSave = nodes.value.map(n => ({ id: n.id, x: n.pos[0], y: n.pos[1] }))
            saveOpenSpaceLayouts()
            await savePositions(toSave)
            await saveCamera(projectPath, { x: mapStore.offset[0], y: mapStore.offset[1] }, mapStore.scale)
        }
    }, 2000) as any
  }

  const cleanup = () => {
    disposed = true
    if (animFrameId) cancelAnimationFrame(animFrameId)
    if (saveIntervalId) clearInterval(saveIntervalId)
    // Save state on exit to ensure persistence
    if (nodes.value.length > 0) {
        const toSave = nodes.value.map(n => ({ id: n.id, x: n.pos[0], y: n.pos[1] }))
        saveOpenSpaceLayouts()
        savePositions(toSave)
        saveCamera(projectPath, { x: mapStore.offset[0], y: mapStore.offset[1] }, mapStore.scale)
    }
  }

  return {
    nodes,
    links,
    nodeMap,
    trigger,
    randomizeLayout,
    setLayoutForces,
    branches, projection,
    setLayoutPositions,
    setLayoutPositionPreview,
    init,
    cleanup,
    freezings, // Exported for interaction usage (e.g. setting freeze on drag end)
    onTick
  }
}
