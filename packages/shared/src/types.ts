import { z } from 'zod';

export const IdeaStatusSchema = z.object({
  state: z.string(),
  comment: z.string(),
  date: z.number(), // Timestamp of the last actual state transition
  reviewedAt: z.number().optional() // Explicit confirmation that this status/intention still holds
});

export type IdeaStatusState = string;

export const ConnectionSchema = z.object({
  ideaId: z.string().uuid(),
  relativePosition: z.tuple([z.number(), z.number()]).default([0, 0]),
  weight: z.number().default(1),
  hypothesis: z.string().optional(), // A falsifiable claim: the effect the child should have on the parent (absent for mere grouping)
  reflection: z.string().optional() // How that turned out, once the child is settled
});

export type Connection = z.infer<typeof ConnectionSchema>;

// A repo-level cross-repo link: a local idea is supported by ANOTHER repo AS A
// WHOLE (black box), identified by repoId — NO ideaId, because repo-only links
// never target a specific external idea (see the inter-repository-links design).
// The other repo keeps no back-reference; value flows out into the repo node,
// which the value engine treats as a leaf sink. Kept in its own array
// (supportingRepos) rather than overloaded onto ConnectionSchema so idea edges
// keep their required ideaId and the consistency checker skips repo edges for
// free (it only walks supportingConnections/supportedIdeas).
export const RepoConnectionSchema = z.object({
  repoId: z.string().uuid(),
  relativePosition: z.tuple([z.number(), z.number()]).default([0, 0]),
  weight: z.number().default(1),
  hypothesis: z.string().optional(),
  reflection: z.string().optional()
});

export type RepoConnection = z.infer<typeof RepoConnectionSchema>;

export const IdeaSchema = z.object({
  id: z.string().uuid(),
  text: z.string(),
  description: z.string().optional(),
  archived: z.boolean().default(false),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), // Custom node color (hex); null/absent clears it. Overrides status/priority color when set
  tags: z.array(z.string()).default([]),
  supportingConnections: z.array(ConnectionSchema).default([]),
  supportingRepos: z.array(RepoConnectionSchema).optional(), // repo-level cross-repo links (this idea is supported by a whole external repo)
  incoming: z.array(z.string().uuid()).optional(), // Deprecated: use supportingConnections
  supportedIdeas: z.array(z.string().uuid()),
  committedIn: z.array(z.string().uuid()),
  status: IdeaStatusSchema,
  intrinsicValue: z.number().finite().nonnegative().default(0), // Standalone estimated value
  valueRationale: z.string().optional(), // Human-authored explanation for the intrinsic value estimate
  cost: z.number().finite().positive().optional(), // Estimated direct present cost; absent = not estimated yet, valued at the project's defaultCost
  realizedCostUsd: z.number().finite().nonnegative().optional(), // What harness cycles that worked on the idea actually cost, summed in US dollars at the time (data model 8)
  selfWeight: z.number().default(0), // Share of the value reaching the idea that it realizes through its own work
  // Economic refinement: temporal and uncertainty modeling
  duration: z.number().finite().nonnegative().default(1), // Estimated days from now until value is realized
  costVariance: z.number().default(0), // Uncertainty in cost estimate (std deviation)
  valueVariance: z.number().default(0), // Uncertainty in value estimate (std deviation)
  calculatedValue: z.number().optional(),
  calculatedCost: z.number().optional(),
  calculatedDoneCost: z.number().optional(),
  calculatedPriority: z.number().optional()
});

export const PhaseSchema = z.object({
  id: z.string().uuid(),
  from: z.number().optional(), // legacy, kept for backward compat reading old files
  to: z.number().optional(),   // legacy, kept for backward compat reading old files
  order: z.number().int().nonnegative().optional(), // legacy
  parent: z.string().uuid().nullable(),
  childPhaseIds: z.array(z.string().uuid()).optional(),
  commitments: z.array(z.string().uuid()),
  name: z.string()
});

export const IdeaStateSchema = z.object({
  key: z.string().regex(/^[a-z0-9-]+$/),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  ongoing: z.boolean().optional(), // Informational: whether a state counts as ongoing comes from INITIAL_STATES by key (isOngoingState)
  promptsReflection: z.boolean().optional() // Entering this status asks to reflect on the hypotheses of the idea's parent connections
});

// Portable linked-repo entry — committed in meta.json so the link travels with
// the repo. Carries identity (repoId), the space's address on its Aimparency
// server (host) and human/relocation hints (name, url), but NEVER a localPath:
// where the repo is checked out is machine-specific and lives in the runtime
// registry instead.
export const LinkedRepoSchema = z.object({
  repoId: z.string().uuid(),  // stable identity of the linked repo
  name: z.string(),           // display name (snapshot of the target's name)
  host: z.string().optional(), // <origin>/spaces/<slug> of the space on its server (data model 7); absent on links to a local checkout
  url: z.string().optional()  // optional relocation hint (e.g. git remote)
});

export type LinkedRepo = z.infer<typeof LinkedRepoSchema>;

// Machine-local resolution for one linked repo. Lives in .bowman/runtime/
// (gitignored) — committed absolute paths would break for every collaborator.
export const LinkedRepoLocalSchema = z.object({
  repoId: z.string().uuid(),
  localPath: z.string(),     // where this repo's .bowman is checked out HERE
  access: z.enum(['read', 'write']).default('read')
});

export type LinkedRepoLocal = z.infer<typeof LinkedRepoLocalSchema>;

// The machine-local registry file: repoId → localPath map (as a list).
export const LinkedRepoRegistrySchema = z.object({
  repos: z.array(LinkedRepoLocalSchema).default([])
});

export type LinkedRepoRegistry = z.infer<typeof LinkedRepoRegistrySchema>;

// Graph autolayout parameters, kept with the project so a tuned layout can be
// re-run as it was. spacing: connection length in radius sums that
// connections are pulled toward (1: touching); the rest are solver weights
// (see frontend utils/autolayout.ts).
const layoutWeight = z.number().finite().nonnegative();
export const LayoutSettingsSchema = z.object({
  spacing: z.number().finite().min(1).max(5),
  memory: layoutWeight,
  length: layoutWeight,
  semantic: layoutWeight,
  // No longer used (the connection rule took them over); older meta.json files still carry them.
  spread: layoutWeight.optional(),
  outward: layoutWeight.optional(),
  // Added later, so absent in older meta.json files (the defaults apply).
  space: z.number().finite().min(1).max(10).optional(), // radius sums every idea keeps from every other
  separation: layoutWeight.optional(), // how hard the space pushes
  importance: z.number().finite().min(0).max(1).optional() // connection strength = 1 − importance + importance · flow share
});

export const ProjectMetaSchema = z.object({
  name: z.string(),
  subtitle: z.string().max(200).optional(), // one line saying what this space is about, which other spaces may read (data model 9)
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/), // hex color
  repoId: z.string().uuid().optional(), // stable repo identity (generated+persisted on first read)
  linkedRepos: z.array(LinkedRepoSchema).optional(), // portable cross-repo links
  initialInstructions: z.string().optional(), // user-authored project instructions posted to the agent at the start of each conversation
  supervisorGuidancePrefix: z.string().optional(), // optional project-specific reminder prefixed to supervisor guidance
  costUnit: z.string().optional(), // what one unit of idea cost means here (e.g. "hours"); free text, empty = abstract units
  defaultCost: z.number().finite().positive().optional(), // cost of ideas created without an explicit estimate (fallback DEFAULT_IDEA_COST)
  statuses: z.array(IdeaStateSchema).optional(),
  dataModelVersion: z.number().int().positive().optional(),
  phaseCursors: z.record(z.string(), z.string()).optional(), // column level (string) → selected phase ID
  phaseActiveLevel: z.number().int().min(0).optional(),
  rootPhaseIds: z.array(z.string().uuid()).optional(),
  layout: LayoutSettingsSchema.optional() // last applied graph autolayout settings
});

export const SystemStatusSchema = z.object({
  computeCredits: z.number(),
  funds: z.number()
});

export interface Hint {
  key: string;
  action: string;
}

export type Idea = z.infer<typeof IdeaSchema>;
export type Phase = z.infer<typeof PhaseSchema>;
export type IdeaStatus = z.infer<typeof IdeaStatusSchema>;
export type ProjectMeta = z.infer<typeof ProjectMetaSchema>;
export type LayoutSettings = Omit<z.infer<typeof LayoutSettingsSchema>, 'spread' | 'outward'>;
export type SystemStatus = z.infer<typeof SystemStatusSchema>;
export type SearchIdeaResult = Idea & {
  score?: number;
  idMatch?: {
    prefix: string;
  };
  // Which rankings found it: 'id', 'title', 'keyword', 'semantic'.
  matchedBy?: string[];
  // Where the query occurs outside the title, else the description's start.
  snippet?: string;
  // Titles of the idea's parents, to place it without another lookup.
  parentTitles?: string[];
};

// Zod issues as one readable line ("cost: Too small: expected number to be >0").
// Duck-typed: callers may hold an error from a different zod copy.
export function describeSchemaError(error: unknown): string {
  const issues = (error as { issues?: Array<{ path: Array<string | number>; message: string }> }).issues;
  return Array.isArray(issues)
    ? issues.map((issue) => `${issue.path.join('.') || 'file'}: ${issue.message}`).join('; ')
    : (error as Error).message;
}
