import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { inspectContinueHook, continueHookStatus, currentProgressLog, defaultHookLoop, deleteHookLoop, disableContinueHook, disabledFlagPath, enableContinueHook, listHookLoops, parseHookLoop, saveHookLoop, serializeHookLoop } from "./continue-hook.js";

function makeProject(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "continue-hook-")));
  fs.mkdirSync(path.join(root, ".bowman"));
  execFileSync("git", ["-C", root, "init", "-q"]);
  return root;
}

function runHook(root: string): any {
  const hook = path.join(root, "scripts/hooks/codex-continue-on-stop.sh");
  return JSON.parse(execFileSync(hook, { input: '{"hook_event_name":"Stop"}\n', encoding: "utf8", cwd: root, env: { ...process.env, AIMPARENCY_ALLOW_STOP: "" } }));
}

test("enable installs, disable lets the hook yield, enable re-arms it", () => {
  const root = makeProject();
  try {
    assert.deepEqual(continueHookStatus(root), { installed: false, enabled: false, loop: null });
    enableContinueHook(path.join(root, ".bowman"), { agent: "claude" });
    assert.equal(runHook(root).decision, "block");
    assert.deepEqual(continueHookStatus(root), { installed: true, enabled: true, loop: null });

    disableContinueHook(path.join(root, ".bowman"));
    assert.ok(fs.existsSync(disabledFlagPath(root)));
    assert.deepEqual(continueHookStatus(path.join(root, ".bowman")), { installed: true, enabled: false, loop: null });
    assert.equal(runHook(root).continue, true);

    enableContinueHook(path.join(root, ".bowman"));
    assert.ok(!fs.existsSync(disabledFlagPath(root)));
    assert.equal(runHook(root).decision, "block");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("enable without agent refuses when nothing is installed", () => {
  const root = makeProject();
  try {
    assert.throws(() => enableContinueHook(path.join(root, ".bowman")), /pass agent/);
    assert.throws(() => enableContinueHook(path.join(root, ".bowman"), { agent: "vim" }), /agent must be one of/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("disable upgrades an old recognized hook copy that lacks the off switch", () => {
  const root = makeProject();
  try {
    const hook = path.join(root, "scripts/hooks/codex-continue-on-stop.sh");
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, "#!/usr/bin/env bash\n# Continue the current Codex conversation through the Aimparency MCP loop.\ncat >/dev/null\nprintf '{\"decision\":\"block\",\"reason\":\"old\"}\\n'\n", { mode: 0o755 });

    const message = disableContinueHook(path.join(root, ".bowman"));
    assert.match(message, /upgraded/);
    assert.equal(runHook(root).continue, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the old flag inside .git still disables, and toggling moves it to .bowman/runtime", () => {
  const root = makeProject();
  try {
    enableContinueHook(path.join(root, ".bowman"), { agent: "claude" });
    const legacy = path.join(root, ".git", "aimparency-continue-disabled");
    fs.writeFileSync(legacy, "disabled\n");
    assert.equal(runHook(root).continue, true);
    assert.deepEqual(continueHookStatus(root), { installed: true, enabled: false, loop: null });

    disableContinueHook(path.join(root, ".bowman"));
    assert.ok(!fs.existsSync(legacy));
    assert.equal(disabledFlagPath(root), path.join(root, ".bowman", "runtime", "continue-hook-disabled"));
    assert.ok(fs.existsSync(disabledFlagPath(root)));

    fs.writeFileSync(legacy, "disabled\n");
    enableContinueHook(path.join(root, ".bowman"));
    assert.ok(!fs.existsSync(legacy));
    assert.equal(runHook(root).decision, "block");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("each enable starts a timestamped progress log the hook points the agent to; disable closes it", () => {
  const root = makeProject();
  try {
    assert.equal(currentProgressLog(root), null);
    const message = enableContinueHook(path.join(root, ".bowman"), { agent: "claude" });
    const log = currentProgressLog(root)!;
    assert.match(path.relative(root, log), /^\.bowman\/runtime\/continue-logs\/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.md$/);
    assert.ok(message.includes(path.relative(root, log)));
    assert.match(fs.readFileSync(log, "utf8"), /^# Autonomous run, started /);
    assert.ok(runHook(root).reason.includes(`append one succinct line to ${log}`));

    disableContinueHook(path.join(root, ".bowman"));
    assert.equal(currentProgressLog(root), null);
    assert.match(fs.readFileSync(log, "utf8"), /Hook disabled .*\n$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("enabling without agent refreshes an outdated recognized hook copy so it logs", () => {
  const root = makeProject();
  try {
    enableContinueHook(path.join(root, ".bowman"), { agent: "claude" });
    const hook = path.join(root, "scripts/hooks/codex-continue-on-stop.sh");
    fs.writeFileSync(hook, "#!/usr/bin/env bash\n# Continue the current Codex conversation through the Aimparency MCP loop.\ncat >/dev/null\nprintf '{\"decision\":\"block\",\"reason\":\"old\"}\\n'\n", { mode: 0o755 });
    assert.match(enableContinueHook(path.join(root, ".bowman")), /upgraded/);
    assert.ok(runHook(root).reason.includes(currentProgressLog(root)!));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a hook loop file round-trips; the human section is optional", () => {
  const loop = { title: "Refactor", work: "Tidy one module.", human: "Look again first." };
  assert.deepEqual(parseHookLoop("refactor", serializeHookLoop(loop)), { slug: "refactor", ...loop });
  assert.deepEqual(parseHookLoop("x", serializeHookLoop({ ...loop, human: "" })), { slug: "x", title: "Refactor", work: "Tidy one module.", human: "" });
  const fallback = defaultHookLoop();
  assert.equal(fallback.slug, "default");
  assert.match(fallback.work, /get_prioritized_ideas/);
  assert.match(fallback.human, /AIMPARENCY_CONFIRM_HUMAN_BLOCK/);
});

test("saved loops: the default is never overwritten, selecting one changes the hook text, deleting falls back", () => {
  const root = makeProject();
  try {
    const space = path.join(root, ".bowman");
    enableContinueHook(space, { agent: "claude" });
    const fromDefault = saveHookLoop(space, { slug: "default", title: "Default", work: "Mine.", human: "" });
    assert.equal(fromDefault, "default-copy");
    const slug = saveHookLoop(space, { title: "Ideation & experiments", work: "Dream up three hypotheses.", human: "" });
    assert.equal(slug, "ideation-experiments");
    assert.equal(saveHookLoop(space, { title: "Ideation & experiments", work: "Again.", human: "" }), "ideation-experiments-2");
    assert.deepEqual(listHookLoops(space).map(loop => loop.slug), ["default", "default-copy", "ideation-experiments", "ideation-experiments-2"]);
    assert.ok(fs.existsSync(path.join(root, ".bowman/hook-loops/ideation-experiments.md")));

    const log = currentProgressLog(root)!;
    enableContinueHook(space, { loop: slug });
    assert.equal(currentProgressLog(root), log, "switching keeps the run's log");
    assert.deepEqual(continueHookStatus(space), { installed: true, enabled: true, loop: slug });
    assert.ok(runHook(root).reason.startsWith("Dream up three hypotheses."));

    saveHookLoop(space, { slug, title: "Ideation", work: "Changed.", human: "" });
    assert.ok(runHook(root).reason.startsWith("Changed."));

    deleteHookLoop(space, slug);
    assert.equal(continueHookStatus(space).loop, null);
    assert.match(runHook(root).reason, /get_prioritized_ideas/);
    assert.throws(() => enableContinueHook(space, { loop: "gone" }), /No hook loop/);
    assert.throws(() => deleteHookLoop(space, "../x"), /Not a hook loop/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the default loop follows the Aimparency checkout's default-loop.md, its installed copy is only the fallback", () => {
  const root = makeProject();
  const hooksDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aimparency-hooks-")));
  try {
    const source = path.resolve(import.meta.dirname, "../../../scripts/hooks");
    for (const file of ["install.sh", "codex-continue-on-stop.sh", "default-loop.md"]) fs.copyFileSync(path.join(source, file), path.join(hooksDir, file));
    fs.chmodSync(path.join(hooksDir, "install.sh"), 0o755);
    enableContinueHook(path.join(root, ".bowman"), { agent: "claude", hooksDir });

    // An Aimparency update changes the default: the installed repo gets it at once.
    fs.writeFileSync(path.join(hooksDir, "default-loop.md"), "# Default\n\nThe updated default.\n");
    assert.equal(runHook(root).reason.startsWith("The updated default."), true);

    // Without that checkout the copy made at install still works.
    fs.rmSync(hooksDir, { recursive: true, force: true });
    assert.match(runHook(root).reason, /get_prioritized_ideas/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(hooksDir, { recursive: true, force: true });
  }
});

test("inspection separates registration, invocation and the local switch", () => {
  const root = makeProject();
  try {
    assert.equal(inspectContinueHook(root).agents.codex, "missing");
    assert.match(enableContinueHook(root, { agent: "codex" }), /Smoke test passed/);
    const status = inspectContinueHook(root, "first");
    assert.equal(status.agents.codex, "configured");
    assert.equal(status.executable, true);
    assert.equal(status.session, "unknown");
    execFileSync(path.join(root, "scripts/hooks/codex-continue-on-stop.sh"), {
      cwd: root, input: JSON.stringify({ hook_event_name: "Stop", session_id: "first" }),
      env: { ...process.env, AIMPARENCY_ALLOW_STOP: "" },
    });
    assert.equal(inspectContinueHook(root, "first").session, "previously invoked");
    assert.equal(inspectContinueHook(root, "second").session, "unknown");
    disableContinueHook(root);
    fs.writeFileSync(path.join(root, ".codex/hooks.json"), "{");
    const broken = inspectContinueHook(root);
    assert.equal(broken.enabled, false);
    assert.equal(broken.agents.codex, "invalid");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
