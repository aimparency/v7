// Run with node scripts/experiments/credit-expiry.mjs.
// Illustrative whole currency units. Only inference qualifies for the credit.
// Repeated contributions are assumed to be available each month.
import assert from 'node:assert/strict'

function assess({ hosting, contribution, runs, perRun, credit }) {
  const inference = runs * perRun
  const current = hosting + Math.max(0, inference - credit)
  const renewal = hosting + inference
  const affordableRuns = Math.max(0, Math.floor((contribution - hosting) / perRun))
  return {
    affordableNow: current <= contribution,
    affordableNextMonth: renewal <= contribution,
    affordableRuns,
  }
}

const cases = []
for (const contribution of [5, 15, 25]) {
  for (const runs of [4, 8]) {
    for (const perRun of [1, 3, 5]) {
      for (const credit of [0, 10, 20]) {
        const input = { hosting: 5, contribution, runs, perRun, credit }
        const result = assess(input)
        assert.equal(result.affordableNextMonth, result.affordableRuns >= runs)
        if (!credit) assert.equal(result.affordableNow, result.affordableNextMonth)
        cases.push({ ...input, ...result })
      }
    }
  }
}

const funded = cases.filter(c => c.affordableNow)
const short = funded.filter(c => !c.affordableNextMonth)
console.table(short)
console.log({
  cases: cases.length,
  affordableNow: funded.length,
  loseFunding: short.length,
  canStillRunAtLeastOnce: short.filter(c => c.affordableRuns > 0).length,
})
