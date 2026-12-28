import { shortIds } from "./id-prefixes.js";
import { singleLine } from "./tree.js";
import { calculateIdeaValues, defaultIdeaCost, resolveWorkPhase, selectWorkCandidates, whatIf, type Phase, type WhatIfChange } from "shared";
import { linkedSpaceCandidates } from "./linked-ranking.js";
import { SPACE_TOOL_PROPERTY } from "../constants.js";
import { countIdeaReferences } from "../reconcile.js";
import type { ToolDefinition } from "./types.js";
import { formatIdea } from "./format.js";
import { getRepoCommitMessages } from "./git.js";
import { ideaContext } from "./ideas.js";

export const navigationTools: ToolDefinition[] = [
  {
    name: "get_prioritized_ideas",
    description: "Start and resume the infinite loop here. Operate through the space first: pick a high-value actionable idea, update ideas/connections/phases as understanding changes, verify real outcomes, record the result on the idea, then return and reprioritize toward the mission. Do not substitute planning Markdown for space state. Ranks phase-committed open ideas; if the phase contains only open containers, ranks connected uncommitted open leaves instead (an equal path — work reaches you through parents as well as phases). Includes topIdeaContext (what get_idea_context returns) for the top-ranked idea. Shows only the top limit (default 10): ideas below the cut are still open work. If no actionable leaf exists anywhere, returns an explicit exploration contract: step back, inspect hygiene and connection reflections, decompose a mission, or create a bounded hypothesis and experiment in space state.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_TOOL_PROPERTY,
        phaseId: { type: "string" },
        limit: { type: "number" },
        descend: { type: "boolean", description: "Also rank the open leaf ideas of the spaces that contribute to this one (linked repos checked out here), on this space's value scale: fromLinkedSpaces, and mergedTop with both. Default false" },
      },
      required: ["space"],
    },
    handler: async (args, trpcClient) => {
      // Fetch all phases once; we need them for both explicit lookup and time-based resolution.
      // parentPhaseId omitted → backend returns all phases
      const allPhases = await trpcClient.phase.list.query({
        space: args.space as string,
      });
      const phaseById = new Map(allPhases.map((p) => [p.id, p]));
      // Reported once here instead of in every tool description: what cost estimates mean in this project.
      const projectMeta = await trpcClient.project.getMeta.query({ space: args.space as string }).catch(() => null);

      const targetPhase = resolveWorkPhase(allPhases, args.phaseId as string | undefined);
      if (!targetPhase) {
        return { content: [{ type: "text", text: "No active phase found. Use list_phases to find a phase and pass phaseId." }] };
      }

      // Run the full-space economic model so value flows top-down from
      // high-value goals (e.g. ASI) into the sub-ideas that support them and
      // cost aggregates bottom-up. Ranking a single idea by its own
      // intrinsicValue/cost ignores the space and is near-useless when most
      // intrinsic value sits at the top.
      const allIdeas = await trpcClient.idea.list.query({
        space: args.space as string,
      });
      const { priorities, values, costs, totalIntrinsic } = calculateIdeaValues(allIdeas, defaultIdeaCost(projectMeta));
      const {
        scope: selectionScope,
        candidates: rankedOpenIdeas,
        committed: allCommitted,
        openInPhase,
        openLeavesInPhase,
        uncommittedLeaves,
      } = selectWorkCandidates(allIdeas, targetPhase);
      const emptyActionableFrontier = selectionScope === 'mission-containers-exploration';

      // Diagnostics: how many committed ideas are missing economic data
      // An idea with effectively-zero flowed value is disconnected from any intrinsic
      // value source in the space — its priority is meaningless regardless of cost.
      const missingValue = allCommitted.filter(
        (a) => (values.get(a.id) ?? 0) < 1e-10
      ).length;

      const fmt = (n: number) => (Number.isFinite(n) ? n.toFixed(4) : (n > 0 ? "Infinity" : "-Infinity"));

      // Phase-level economic summary
      const phaseFlowedValue = allCommitted.reduce(
        (sum, a) => sum + (values.get(a.id) ?? 0) * totalIntrinsic, 0
      );
      const phaseTotalCost = allCommitted.reduce(
        (sum, a) => sum + (costs.get(a.id) ?? 0), 0
      );
      const phaseValueFraction = totalIntrinsic > 0
        ? phaseFlowedValue / totalIntrinsic
        : 0;

      // Realized-cost signal: real commits referencing each open idea = actual
      // output. Grounds attention in reality (which ranked ideas have actually
      // produced work) without mutating the human-set value model.
      const commitMessages = getRepoCommitMessages(args.space as string);
      const realized = countIdeaReferences(commitMessages, rankedOpenIdeas.map((a) => a.id));
      const realizedSignalAvailable = commitMessages.length > 0;
      // High-priority ideas with zero realized output are the ones the loop
      // keeps ranking yet never actually advances — surface them.
      const noRealizedOutput = realizedSignalAvailable
        ? rankedOpenIdeas.filter((a) => !(realized.get(a.id) ?? 0)).length
        : 0;

      const prioritized = rankedOpenIdeas
        .map((a) => ({
          ...a,
          _priority: priorities.get(a.id) ?? 0,
          _flowedValue: (values.get(a.id) ?? 0) * totalIntrinsic,
          _aggregatedCost: costs.get(a.id) ?? 0,
          _realizedCommits: realized.get(a.id) ?? 0,
        }))
        .sort((a, b) => b._priority - a._priority)
        .slice(0, (args.limit as number) || 10);

      // The loop's next step is orienting on the top idea: save it the get_idea_context call.
      const topIdeaContext = prioritized[0]
        ? await ideaContext(trpcClient, args.space as string, prioritized[0].id, allIdeas).catch(() => undefined)
        : undefined

      // One level down into contributing spaces, on this space's scale (linked-ranking.ts).
      const costUnit = projectMeta?.costUnit || "abstract units";
      const linked = args.descend
        ? await linkedSpaceCandidates(trpcClient, args.space as string, allIdeas, values, totalIntrinsic, costUnit)
        : undefined;
      const limit = (args.limit as number) || 10;
      const linkedSection = linked ? {
        fromLinkedSpaces: linked.candidates.slice(0, limit).map((c) => ({ ...c, priority: fmt(c.priority), flowedValue: fmt(c.flowedValue), aggregatedCost: fmt(c.aggregatedCost) })),
        linkedSpaceNotes: linked.notes.length ? linked.notes : undefined,
        mergedTop: [
          ...prioritized.map((a) => ({ id: a.id, text: a.text, priority: a._priority, space: "this space" })),
          ...linked.candidates.map((c) => ({ id: c.id, text: c.text, priority: c.priority, space: c.space.name })),
        ].sort((a, b) => b.priority - a.priority).slice(0, limit).map((entry) => ({ ...entry, priority: fmt(entry.priority) })),
      } : {};

      // Build phase path for context
      const phasePath: string[] = [];
      for (let cur: Phase | undefined = targetPhase; cur; cur = cur.parent ? phaseById.get(cur.parent) : undefined) {
        phasePath.unshift(cur.name);
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              phasePath,
              phase: targetPhase.name,
              selectionScope,
              model: "flow-based (top-down estimated value, bottom-up estimated cost, discounted value/cost profitability ratio)",
              economics: {
                costUnit: projectMeta?.costUnit || "abstract units",
                defaultCost: defaultIdeaCost(projectMeta),
                phaseFlowedValue: fmt(phaseFlowedValue),
                phaseTotalCost: fmt(phaseTotalCost),
                phaseValueFraction: (phaseValueFraction * 100).toFixed(1) + "%",
                totalSpaceIntrinsicValue: totalIntrinsic,
              },
              diagnostics: {
                committedIdeas: allCommitted.length,
                openIdeas: openInPhase.length,
                openLeafIdeas: openLeavesInPhase.length,
                shown: `${prioritized.length} of ${rankedOpenIdeas.length} ranked ideas; the rest are below the cut, not absent. Before concluding nothing is actionable, list_ideas status open/partially and consider every one, however low it ranks.`,
                uncommittedLeafIdeas: uncommittedLeaves.length,
                disconnectedFromValue: missingValue,
                realizedSignal: realizedSignalAvailable ? "git-commit-references" : "unavailable (not a git repo / no commits)",
                openIdeasWithNoRealizedOutput: realizedSignalAvailable ? noRealizedOutput : undefined,
                note: uncommittedLeaves.length > 0
                  ? `No open leaf idea is committed to this phase; ranked ${uncommittedLeaves.length} connected uncommitted open leaf idea(s) instead. They are reachable through their parents — rank and work them as they are; committing them to a phase is optional.`
                  : emptyActionableFrontier
                  ? "No open actionable leaf exists in the phase or connected uncommitted space. Mission containers are context for exploration, not executable work."
                  : missingValue > 0
                  ? `${missingValue} idea(s) have zero flowed value — they are disconnected from any intrinsic value source in the space. Their priorities are unreliable.`
                  : "All committed ideas have economic data.",
              },
              exploration: emptyActionableFrontier ? {
                required: true,
                objective: "Create or uncover the next valuable actionable leaf in Aimparency space state before implementing.",
                moves: [
                  "List every open and partially done idea (list_ideas status open/partially, uncommitted ones too) and check each, however low it ranks or wherever it sits: the ranking covers only the phase, and an idea may be actionable without being top-ranked.",
                  "Inspect space_hygiene and recent connection reflections (which hypotheses held, which failed) for structural or learned opportunities.",
                  "Step back from the most recent scope and decompose a high-value abstract non-done mission into a bounded leaf.",
                  "Dream up a falsifiable hypothesis with a safe reversible experiment, explicit verification, and stop condition.",
                  "Search before create_idea; connect genuinely new work to the mission and commit it to the active phase.",
                  "Do not manufacture low-value activity or substitute Markdown planning for space state."
                ]
              } : undefined,
              ideas: prioritized.map((a) => ({
                id: a.id,
                text: a.text,
                description: a.description,
                priority: fmt(a._priority),
                flowedValue: fmt(a._flowedValue),
                aggregatedCost: fmt(a._aggregatedCost),
                realizedCommits: a._realizedCommits,
                intrinsicValue: a.intrinsicValue,
                rawCost: a.cost,
                status: a.status?.state,
              })),
              ...linkedSection,
              topIdeaContext,
            }, null, 2),
          },
        ],
      };
    },
  },
  {
    name: "get_active_path",
    description: "Get the active phase path from stored cursor state (root → deepest selected phase)",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_TOOL_PROPERTY,
      },
      required: ["space"],
    },
    handler: async (args, trpcClient) => {
      const result = await trpcClient.phase.getActivePath.query({
        space: args.space as string,
      });
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            path: result.path.map((p) => ({ id: p.id, name: p.name, parent: p.parent })),
            activeLevel: result.activeLevel,
            activePhase: result.activePhase ? { id: result.activePhase.id, name: result.activePhase.name } : null,
          }),
        }],
      };
    },
  },
  {
    name: "list_ideas",
    description: "Filter ideas. Floating means no parent or phase. Uncommitted means no phase, normal for children. Commit only planned work. Compact returns ID, state and title per line.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_TOOL_PROPERTY,
        status: { type: ["string", "array"], items: { type: "string" } },
        phaseId: { type: "string" },
        compact: { type: "boolean" },
        floating: { type: "boolean" },
        uncommitted: { type: "boolean" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
      required: ["space"],
    },
    handler: async (args, trpcClient) => {
      const ideas = await trpcClient.idea.list.query({
        space: args.space as string,
        status: args.status as string | string[] | undefined,
        phaseId: args.phaseId as string | undefined,
        floating: args.floating as boolean | undefined,
        uncommitted: args.uncommitted as boolean | undefined,
        limit: args.limit as number | undefined,
        offset: args.offset as number | undefined,
      });
      if (args.compact === true) {
        const short = await shortIds(trpcClient, args.space as string, ideas.map(i => i.id));
        const lines = ideas.map(i => `${short(i.id)}  ${i.status.state}  ${singleLine(i.text)}`);
        return { content: [{ type: "text", text: lines.join("\n") || "No ideas." }] };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(ideas.map(formatIdea)) }],
      };
    },
  },
  {
    name: "list_phase_ideas_recursive",
    description: "Open ideas under a phase as a nested tree (keeps parent path to open descendants). Pass status to override.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_TOOL_PROPERTY,
        phaseId: { type: "string" },
        status: { type: ["string", "array"], items: { type: "string" } }
      },
      required: ["space", "phaseId"],
    },
    handler: async (args, trpcClient) => {
        // 1. Get all ideas (cache them)
        const allIdeas = await trpcClient.idea.list.query({
            space: args.space as string,
        });
        const ideaMap = new Map(allIdeas.map((a) => [a.id, a]));

        // 2. Fetch the target phase directly
        const phase = await trpcClient.phase.get.query({
            space: args.space as string,
            phaseId: args.phaseId as string,
        });

        const roots = phase.commitments;
        
        // 3. Traverse
        const visited = new Set<string>();
        type TreeNode = { id: string; text: string; description?: string; status: string; children: TreeNode[] };
        const result: TreeNode[] = [];
        const allowedStatuses = args.status 
            ? (Array.isArray(args.status) ? args.status : [args.status])
            : ['open'];

        function buildTree(ideaId: string): TreeNode | null {
            if (visited.has(ideaId)) return null; // Cycle detection
            visited.add(ideaId);

            const idea = ideaMap.get(ideaId);
            if (!idea) return null;

            const children = idea.supportingConnections
                .map((conn) => buildTree(conn.ideaId))
                .filter((c): c is TreeNode => c !== null);

            const node = {
                id: idea.id,
                text: idea.text,
                description: idea.description,
                status: idea.status.state,
                children: children
            };

            const isOpen = (allowedStatuses as string[]).includes(idea.status.state);
            const hasOpenChildren = children.length > 0;

            // Keep if open OR has open children (so we can see the path to the open child)
            if (isOpen || hasOpenChildren) {
                return node;
            }
            return null;
        }

        for (const rootId of roots) {
            const tree = buildTree(rootId);
            if (tree) result.push(tree);
        }

        return {
            content: [{
                type: "text",
                text: JSON.stringify(result)
            }]
        };
    },
  },
  {
    name: "what_if",
    description: "Before deciding: how value and priority would shift if an idea left the space (remove: as if deleted, with its connections) or a connection carried another weight (weight). Read-only; nothing is written. Returns the ideas whose value or priority moves, largest relative move first (values in the space's units), and the top 5 open ideas before and after.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_TOOL_PROPERTY,
        change: { type: "string", enum: ["remove", "weight"] },
        ideaId: { type: "string", description: "remove: the idea that leaves" },
        parentId: { type: "string", description: "weight: the parent of the connection" },
        childId: { type: "string", description: "weight: the child of the connection" },
        weight: { type: "number", exclusiveMinimum: 0, description: "weight: the connection's new raw weight" },
        limit: { type: "number", description: "Most shifts to list (default 15)" }
      },
      required: ["space", "change"],
    },
    handler: async (args, trpcClient) => {
      const space = args.space as string;
      const change: WhatIfChange = args.change === "remove"
        ? { kind: "remove", ideaIds: [String(args.ideaId ?? "")] }
        : { kind: "weight", parentId: String(args.parentId ?? ""), childId: String(args.childId ?? ""), weight: Number(args.weight) };
      const [ideas, meta] = await Promise.all([
        trpcClient.idea.list.query({ space }),
        trpcClient.project.getMeta.query({ space }).catch(() => null)
      ]);
      if (change.kind === "remove" && !ideas.some((idea) => idea.id === change.ideaIds[0])) throw new Error(`No idea ${change.ideaIds[0]}.`);
      if (change.kind === "weight" && !(change.weight > 0)) throw new Error("weight must be positive.");
      const result = whatIf(ideas, change, defaultIdeaCost(meta));
      const text = new Map(ideas.map((idea) => [idea.id, idea.text]));
      const round = (value: number) => Number(value.toPrecision(4));
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            change,
            shifted: result.shifts.length,
            shifts: result.shifts.slice(0, (args.limit as number | undefined) ?? 15).map((shift) => ({
              id: shift.id, text: shift.text,
              value: `${round(shift.valueBefore)} -> ${round(shift.valueAfter)}`,
              priority: `${round(shift.priorityBefore)} -> ${round(shift.priorityAfter)}`
            })),
            topBefore: result.topBefore.map((id) => ({ id, text: text.get(id) })),
            topAfter: result.topAfter.map((id) => ({ id, text: text.get(id) }))
          })
        }],
      };
    },
  },
];
