// Run from the space root with an explicit UTC date, annual factor and AI share.
// Read-only. The local log records attempted allocations, so only use matched totals.
import fs from 'node:fs'
import assert from 'node:assert/strict'
const [date, factor, share] = process.argv.slice(2)
const asOf = Date.parse(date + 'T23:59:59.999Z')
const g = Number(factor), ai = Number(share)
assert(Number.isFinite(asOf) && Number.isFinite(g) && g >= 1 && ai >= 0 && ai <= 1,
  'Usage: node scripts/experiments/reprice-receipts.mjs YYYY-MM-DD annualFactor aiShare')
const read = file => fs.readFileSync('.bowman/' + file, 'utf8')
const totals = new Map()
let payments = 0
for (const line of read('runtime/session-costs.log').split('\n')) {
  const match = /^(\S+) .*\$([\d.]+) split over (\d+) idea\(s\): (.+)$/.exec(line)
  if (!match) continue
  const days = (asOf - Date.parse(match[1])) / 86400000
  assert(days >= 0, 'Choose a date covering the entire log')
  const ids = match[4].trim().split(/\s+/)
  assert.equal(ids.length, Number(match[3]))
  const cost = Number(match[2]) / ids.length
  payments++
  for (const id of ids) {
    const row = totals.get(id) ?? { actual: 0, replacement: 0 }
    row.actual += cost
    row.replacement += cost * (1 - ai + ai * g ** (-days / 365))
    totals.set(id, row)
  }
}
let matched = 0, unmatched = 0, historical = 0, replacement = 0
for (const file of fs.readdirSync('.bowman/ideas').filter(f => f.endsWith('.json'))) {
  const idea = JSON.parse(read('ideas/' + file))
  if (!(idea.realizedCostUsd > 0)) continue
  const row = totals.get(idea.id)
  if (!row || Math.abs(row.actual - idea.realizedCostUsd) > 0.001) {
    unmatched++
    continue
  }
  matched++
  historical += idea.realizedCostUsd
  replacement += idea.realizedCostUsd * (row.replacement / row.actual)
}
console.log({date, g, ai, payments, matched, unmatched, historical, replacement})
