# Aimparency Codex Continuation Hook

> **This hook continues the current Codex conversation.** It does not contact
> the wrapped-agent broker and does not require a watchdog session.

There are two separate mechanisms in this repository:

| Mechanism | Purpose |
| --- | --- |
| [`codex-continue-on-stop.sh`](./codex-continue-on-stop.sh) | Blocks a Codex `Stop` event and creates another autonomous turn driven by the Aimparency MCP. |
| [`wrapped-worker-halt-notify.sh`](../../packages/wrapped-agents/common/hooks/wrapped-worker-halt-notify.sh) | Notifies an already-running wrapped-agent watchdog that its worker finished a turn. It cannot continue an ordinary Codex conversation. |

`on-stop.sh` and `worker-halt-hook.sh` remain only as deprecated compatibility
names. New integrations should use the explicit names above.

## Install the Codex loop in another repository

The target must be a Git repository with an initialized `.bowman/` directory:

```bash
./scripts/hooks/install.sh --target /path/to/project --agent codex
```

The same continuation script also works for Claude Code, whose `Stop` hook uses
the same `decision: "block"` contract and passes `last_assistant_message`:

```bash
./scripts/hooks/install.sh --target /path/to/project --agent claude
```

This merges the managed Stop group into `.claude/settings.json`. Exit normally
with `AIMPARENCY_ALLOW_STOP=1 claude`.

The installer:

- verifies `.bowman/` and the Git root;
- copies only the Codex continuation script and `.codex/hooks.json`;
- makes the script executable;
- validates the generated JSON and command target;
- runs blocking and non-blocking smoke tests from a nested directory; and
- prints the Codex restart and `/hooks` trust steps.

Re-running the command updates a recognized Aimparency hook in place and merges
exactly one managed Stop group into `.codex/hooks.json`, preserving unrelated
events and Stop handlers. It refuses to replace an unrecognized script already
at the managed path unless `--force` is supplied.

After installation, restart Codex in the target repository, run `/hooks`, and
trust `scripts/hooks/codex-continue-on-stop.sh`. Confirm that the Aimparency MCP
is connected and can access the target's `.bowman` space.

Codex project hooks are configured in [`.codex/hooks.json`](../../.codex/hooks.json).
The hook command resolves through `git rev-parse --show-toplevel`, so starting
Codex from a repository subdirectory still works.

## Enable / disable

The Aimparency MCP exposes `enable_continue_hook` and `disable_continue_hook`,
plus matching prompts (in Claude Code: `/mcp__aimparency__enable-hook [space] [agent]`
and `/mcp__aimparency__disable-hook`). Disabling writes a machine-local flag,
`.bowman/runtime/continue-hook-disabled` (gitignored), that the hook checks
on every Stop, so it takes effect immediately without reloading agent hook
config. Enabling removes the flag; with an agent it also (re)installs the hook.
Manually: `touch .bowman/runtime/continue-hook-disabled`.

Each enable also starts a progress log, `.bowman/runtime/continue-logs/<timestamp>.md`
(gitignored), named by `.bowman/runtime/continue-hook-log`. Every block reason
asks the agent to append one succinct line per finished step, so the human can
read the run's changes later. Disabling appends the stop time and drops the pointer.

The UI's header has the same switch as a menu: Off, then every hook loop,
then Manage loops…, whose Activate runs the open loop (local servers; with accounts,
server admins when agents are on).

## Hook loops

What the hook tells the agent is a hook loop. The built-in one is
`default-loop.md` in the Aimparency checkout, read live on every Stop: install.sh
writes its path to `.bowman/runtime/continue-hook-default`, so the default
follows Aimparency updates in every repo. The copy install.sh puts next to the
hook script is only the fallback when that checkout is missing. Saved loops are
versioned with the space in `.bowman/hook-loops/<slug>.md`:

```markdown
# Optimize & refactor

The text the agent gets when it tries to stop.

## When the agent asks for the human

Optional: the challenge before it may wait for the human (else the default's).
```

Which loop runs is machine-local: `.bowman/runtime/continue-hook-loop` holds its
slug (absent: the default). Pick one in the UI's Hook menu or with
`enable_continue_hook`'s `loop`; the Manage dialog edits loops, saves the
default only as a new loop, and resets a loop's text to the default's.

## Continuation contract

On a normal Codex `Stop`, the hook returns valid JSON with
`decision: "block"`. Its reason instructs Codex to use this space loop:

1. call `get_prioritized_ideas`;
2. orient with `get_idea_context`;
3. implement and verify the selected actionable idea;
4. record status and evidence (status comment) with `update_idea`, and reflect
   on each parent connection's hypothesis; and
5. reprioritize instead of substituting Markdown planning for graph state.

The loop has no finished state: when ready work runs out, exploring (research,
modeling, hypotheses, safe experiments) is the work. Something waiting on the
human is parked in the space (unclear or human-dependent, with its step
prepared) and the loop turns elsewhere. The default loop stops only when the
human explicitly told the agent to stop or wait, in a two-stage protocol: Codex
says so and ends with `[AIMPARENCY_REQUEST_HUMAN]`. The hook does **not** yield.
It creates one more turn challenging Codex to park what waits and pick other
work. Only if the human really asked may Codex quote them and end with
`[AIMPARENCY_CONFIRM_HUMAN_BLOCK]`; the hook then yields. Markers are recognized
only as the final token of the agent's `last_assistant_message`; quoting one
mid-message does not count.

For a deliberate normal exit, launch Codex with:

```bash
AIMPARENCY_ALLOW_STOP=1 codex
```

The historical misspelling `AIMPARANCY_ALLOW_STOP=1` remains temporarily
supported but is deprecated.

## Verify locally

```bash
pnpm test:hooks
```

This contract test installs into a disposable Git repository and verifies JSON,
stdin consumption, the MCP-specific continuation reason, both stop escape
variables, the two-stage human-wait challenge, nested-directory invocation,
executability, and exclusion of the wrapped-worker notifier.

### Short reminders

The default sends the full instructions on stops 1, 4, 7 and so on per session.
Other stops draw one reminder at random. Edit the end of the work field in
Hook → Manage to change the interval and relative weights, for example

```md
## Short reminders (full every 3)

- 3 | Continue working.
- 1 | What did you learn that changes the plan?
```

Here the first reminder has a 75% chance on each short turn. Zero excludes a
line. Remove the section to always send full instructions. A session without
an ID receives full instructions. Requests for the human use their own section
and do not advance the count. Changing the work text or starting a new progress
log resets the sequence. Counters live under `.bowman/runtime/hook-turns/`.
