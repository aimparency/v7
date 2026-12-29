// Usage: node scripts/priority-calibration.mjs [repo root]
// Calibration check for the priority model (b2a7c3cf): do cost estimates predict
// actual effort? Two measures of effort: code churn (added + deleted lines outside
// .bowman) of the commits whose subject cites an implemented idea's short id, and
// the harness and session dollars recorded on an idea (realizedCostUsd), compounded to
// today's money (5c1ccaa8).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = process.argv[2] ?? ".";
const ideasDir = path.join(root, ".bowman", "ideas");
const log = execFileSync("git", ["-C", root, "log", "--numstat", "--topo-order", "--format=@@%P|%s"], { encoding: "utf8", maxBuffer: 1 << 30 });

const commits = [];
for (const line of log.split("\n")) {
  if (line.startsWith("@@")) {
    const split = line.indexOf("|");
    const parent = line.slice(2, split).split(" ")[0];
    commits.push({ parent, subject: line.slice(split + 1), churn: 0 });
  }
  const stat = line.match(/^(\d+)\t(\d+)\t(.+)$/);
  if (stat && !stat[3].startsWith(".bowman") && !stat[3].endsWith("lock.yaml")) commits.at(-1).churn += Number(stat[1]) + Number(stat[2]);
}

// realizedCostUsd is a running nominal sum; git dates its increases. A dollar
// spent earlier was worth more: cost_today = sum of increase * (1 + r)^(days / 365),
// r = ANNUAL_DISCOUNT_RATE (packages/shared/src/constants.ts). Increases not
// committed yet count as today's.
const ANNUAL_RATE = 0.10;
const YEAR_MS = 365 * 86_400_000;
const compoundedUsd = (increases, now) =>
  increases.reduce((sum, { at, usd }) => sum + usd * (1 + ANNUAL_RATE) ** (Math.max(0, now - at) / YEAR_MS), 0);
function realizedIncreases(file, current) {
  const history = execFileSync("git", ["-C", root, "log", "--reverse", "--format=@@%ct|%P|%s", "-p", "--", file], { encoding: "utf8", maxBuffer: 1 << 28 });
  const increases = [];
  let at = 0, previous = 0, parent, hook;
  for (const line of history.split("\n")) {
    const header = line.match(/^@@(\d+)\|([^|]*)\|(.*)$/);
    if (header) {
      at = Number(header[1]) * 1000;
      parent = header[2].split(" ")[0];
      hook = header[3] === "Record session cost (hook)";
    }
    const value = line.match(/^\+\s*"realizedCostUsd": ([\d.e-]+)/);
    if (!value) continue;
    if (Number(value[1]) > previous) increases.push({ at, parent, hook, usd: Number(value[1]) - previous });
    previous = Number(value[1]);
  }
  if (current > previous) increases.push({ at: Date.now(), parent: "HEAD", usd: current - previous });
  return increases;
}

// Do not treat a cost committed alongside the code as a prediction. Use
// the first parent before the earliest citation in Git topological order.
// A missing or unreadable record is unknown, not a default estimate.
function priorCost(parent, file) {
  if (!parent) return null;
  for (const dir of ["ideas", "aims"]) {
    try {
      const raw = execFileSync("git", ["-C", root, "show", parent + ":.bowman/" + dir + "/" + file],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      const { cost } = JSON.parse(raw);
      return Number.isFinite(cost) && cost > 0 ? cost : null;
    } catch {
      // The former aims directory predates the ideas layout.
    }
  }
  return null;
}

const rows = [];
const paid = [];
for (const file of fs.readdirSync(ideasDir)) {
  const idea = JSON.parse(fs.readFileSync(path.join(ideasDir, file), "utf8"));
  if (idea.realizedCostUsd) {
    const increases = realizedIncreases(path.join(".bowman", "ideas", file), idea.realizedCostUsd);
    paid.push({
      cost: idea.cost ?? 1,
      implemented: idea.status?.state === "implemented",
      prior: priorCost(increases[0]?.parent, file),
      nominal: idea.realizedCostUsd,
      usd: compoundedUsd(increases, Date.now()),
      hook: increases.reduce((total, entry) => total + (entry.hook ? entry.usd : 0), 0),
    });
  }
  if (idea.status?.state !== "implemented") continue;
  const cited = commits.filter((c) => c.churn > 0 && c.subject.includes(idea.id.slice(0, 8)));
  if (cited.length) rows.push({
    cost: idea.cost ?? 1,
    prior: priorCost(cited.at(-1).parent, file),
    churn: cited.reduce((sum, c) => sum + c.churn, 0),
  });
}

const ranks = (values) => {
  const sorted = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const result = new Array(values.length);
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j < sorted.length && sorted[j][0] === sorted[i][0]) j++;
    for (let k = i; k < j; k++) result[sorted[k][1]] = (i + j - 1) / 2;
    i = j;
  }
  return result;
};
const spearman = (xs, ys) => {
  const [a, b] = [ranks(xs), ranks(ys)];
  const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
  const [ma, mb] = [mean(a), mean(b)];
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i++) {
    cov += (a[i] - ma) * (b[i] - mb);
    va += (a[i] - ma) ** 2;
    vb += (b[i] - mb) ** 2;
  }
  return va && vb ? cov / Math.sqrt(va * vb) : NaN;
};

const estimated = rows.filter((r) => r.cost !== 1);
const rho = (set) => spearman(set.map((r) => r.cost), set.map((r) => r.churn)).toFixed(2);
console.log(`implemented ideas cited by commits with code churn: ${rows.length}, with a non-default cost: ${estimated.length}`);
console.log(`Spearman(cost, churn): all ${rho(rows)}, non-default cost only ${rho(estimated)}`);
if (estimated.length < 30) console.log("Too few estimated ideas to calibrate (< 30); rerun as estimates accumulate.");

const prior = rows.filter(r => r.prior !== null);
const predictions = prior.filter(r => r.prior !== 1);
const changed = prior.filter(r => r.cost !== r.prior);
console.log(`before first cited change: ${prior.length} known, ${rows.length - prior.length} unknown, ${changed.length} later changed, ${predictions.length} non-default`);
if (predictions.length > 1) {
  const historical = predictions.map(r => ({ ...r, cost: r.prior }));
  console.log(`Spearman(cost, churn) on the same non-default prior sample: prior ${rho(historical)}, current ${rho(predictions)}`);
}
if (predictions.length < 30) console.log("Too few non-default prior estimates to calibrate (< 30).");

const sum = (values) => values.reduce((total, value) => total + value, 0);
console.log(`ideas with recorded agent dollars: ${paid.length}, $${sum(paid.map((r) => r.nominal)).toFixed(2)} nominal, $${sum(paid.map((r) => r.usd)).toFixed(2)} in today's money`);
if (paid.length > 1) console.log(`Spearman(cost, agent dollars today): ${spearman(paid.map((r) => r.cost), paid.map((r) => r.usd)).toFixed(2)}`);

const completed = paid.filter(r => r.implemented);
const measured = completed.filter(r => r.prior !== null && r.prior !== 1);
console.log(`nominal increases in hook-labelled commits: $${sum(paid.map(r => r.hook)).toFixed(2)}`);
console.log(`implemented with recorded spend: ${completed.length}, with non-default cost before first recorded spend: ${measured.length}`);
if (measured.length < 30) {
  console.log("Too few completed prior estimates to calibrate against spend (< 30).");
} else {
  console.log(`Spearman(prior cost, agent dollars today) on completed work: ${spearman(measured.map(r => r.prior), measured.map(r => r.usd)).toFixed(2)}`);
}
