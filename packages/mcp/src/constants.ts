import { AIMPARENCY_DIR_NAME } from 'shared';

export const IDEA_STATES_DESCRIPTION = "open, partially (in progress), implemented (give evidence), cancelled, failed, unclear (ask in comment, offer ai-proposition children), human-dependent (await action), ai-proposition (await approval, never work), archived";

// Agents work downstream: from their space into the spaces that contribute to
// it (its linked repos), not up into the spaces it contributes to. A hint, not
// a rule; the tools accept any space.
export const SPACE_DIRECTION = "Work in your own space; you may descend into spaces that contribute to it (its linked repos, see list_linked_repos), rather than rising into spaces it contributes to.";

// A space's address: on this machine the absolute path of its project; on a
// server with accounts its name there (the <slug> of /spaces/<slug>).
export const SPACE_TOOL_PROPERTY = {
  type: "string",
  description: "Absolute project path or server space name"
};

// Optional so prompts like `/mcp__aimparency__dream` work without typing a path.
export const SPACE_PROMPT_ARGUMENT = {
  name: "space",
  description: "The space: absolute path of the project (or its name on a server with accounts); defaults to the current repository",
  required: false
};

export const SPACE_URI_PARAMETER = `space=/abs/path/${AIMPARENCY_DIR_NAME}`;
export const SPACE_MISSING_ERROR = `space query parameter is required (e.g., idea://uuid?space=/path/to/project/${AIMPARENCY_DIR_NAME})`;
