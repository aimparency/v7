// Run from packages/shared with node --import tsx ../../scripts/experiments/ai-cost-timing.ts
// Sensitivity analysis only. A fixed benchmark's token price is not the price
// of finishing a task. https://hai.stanford.edu/ai-index/2025-ai-index-report
import { strict as assert } from 'node:assert'
import { discountValue, calculateProfitabilityIndex } from '../../packages/shared/src/value-calculation.js'

// The same formula reprices a single historical payment or projects today's
// estimate forward. Never assign the date of the last edit to a sum of payments.
function replacementCost(cost: number, days: number, aiShare: number, annualFactor: number) {
  if (![cost, days, aiShare, annualFactor].every(Number.isFinite) ||
      cost < 0 || days < 0 || aiShare < 0 || aiShare > 1 || annualFactor < 1)
    throw new RangeError('Expected nonnegative cost and days, AI share 0–1 and factor >= 1')
  return cost * ((1 - aiShare) + aiShare * annualFactor ** (-days / 365))
}

// For net surplus only, express value and cost in the same present-day units.
// No urgency, dependencies or reinvestment. Assume the non-AI portion is fixed.
function compare(value: number, cost: number, days: number, aiShare: number, factor: number) {
  const laterCost = replacementCost(cost, days, aiShare, factor)
  const laterValue = discountValue(value, days)
  return {
    laterCost,
    ratioGain: calculateProfitabilityIndex(laterValue, laterCost) / calculateProfitabilityIndex(value, cost) - 1,
    surplusGain: laterValue - laterCost - (value - cost)
  }
}

assert.equal(replacementCost(100, 365, 0, 10), 100)
assert.equal(replacementCost(100, 365, 1, 2), 50)
assert.equal(replacementCost(100, 365, 0.5, 2), 75)
assert.equal(replacementCost(100, 0, 1, 10), 100)
assert.throws(() => replacementCost(100, 1, 1.1, 1))
assert.ok(compare(1000, 100, 365, 1, 2).ratioGain > 0)
assert.ok(compare(1000, 100, 365, 1, 2).surplusGain < 0)
assert.ok(compare(200, 100, 365, 1, 2).surplusGain > 0)

const rows = []
for (const factor of [1, 2, 10]) {
  for (const aiShare of [0, 0.25, 0.5, 1]) {
    const { laterCost, ratioGain, surplusGain } = compare(1000, 100, 365, aiShare, factor)
    rows.push({ factor, aiShare, laterCost, ratioGainPct: +(100 * ratioGain).toFixed(2), surplusGain: +surplusGain.toFixed(2) })
  }
}
console.table(rows)
