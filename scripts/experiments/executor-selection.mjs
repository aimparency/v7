// Offline experiment on normalized ERC-8004 observations from one registry.
// No network, wallet, or delegation. https://eips.ethereum.org/EIPS/eip-8004
import { strict as assert } from 'node:assert'
import { test } from 'node:test'

// Hypothesis: requiring independent reviewers AND successful validation
// keeps a candidate with purchased, untrusted endorsements out of the shortlist.
// Each trusted client has one vote (its latest non-revoked task-specific
// review). Indexes are ordered only within an agent/client pair.
function evaluate(agent, policy) {
  const votes = new Map()
  for (const row of agent.feedback) {
    if (row.revoked || row.task !== policy.task || !policy.clients.has(row.client)) continue
    if ((votes.get(row.client)?.index ?? -1n) < row.index) votes.set(row.client, row)
  }
  const reviews = [...votes.values()]
  const passed = reviews.filter(row => row.verdict === 'pass').length
  const failed = reviews.filter(row => row.verdict === 'fail').length
  const count = passed + failed
  const score = count ? passed / count : null
  const checks = agent.validations.filter(row =>
    policy.validators.has(row.validator) && row.task === policy.task)
  // Only accept definitive passes for the binary validation profile.
  const validated = checks.length > 0 && checks.every(row => row.response === 100)
  return { id: agent.id, count, score, eligible: validated && count >= policy.minimumClients &&
    score !== null && score >= policy.minimumScore }
}

const policy = { task: 'test-replay', clients: new Set(['A', 'B', 'C']),
  validators: new Set(['V']), minimumClients: 2, minimumScore: 0.8 }
const vote = (client, verdict = 'pass', index = 1n) =>
  ({ client, verdict, index, task: policy.task, revoked: false })
const candidate = (id, feedback) => ({ id, feedback,
  validations: [{ validator: 'V', response: 100, task: policy.task }] })

test('untrusted volume cannot outrank the independently validated candidate', () => {
  const spam = Array.from({ length: 500 }, (_, i) => vote('unknown-' + i))
  const agents = [candidate('inflated', [...spam, vote('A', 'fail'), vote('B')]),
    candidate('independent', [vote('A'), vote('B')])]
  const ranked = agents.map(agent => evaluate(agent, policy)).filter(row => row.eligible)
    .sort((a, b) => b.score - a.score)
  assert.deepEqual(ranked.map(row => row.id), ['independent'])
  assert.deepEqual(evaluate(agents[0], policy), { id: 'inflated', score: 0.5, count: 2, eligible: false })
})

test('repeated, revoked, unrelated or inconclusive reviews cannot create a quorum', () => {
  const agent = candidate('sparse', [vote('A', 'pass', 2n), vote('A'),
    { ...vote('B'), revoked: true }, { ...vote('C'), task: 'other' }, vote('B', 'unknown', 2n)])
  assert.equal(evaluate(agent, policy).count, 1)
  assert.equal(evaluate(agent, policy).eligible, false)
})

test('newest trusted feedback wins regardless of input order', () => {
  const agent = candidate('changed', [vote('A', 'fail', 2n), vote('A'), vote('B')])
  assert.equal(evaluate(agent, policy).eligible, false)
})

test('no accepted candidate when validation is missing, untrusted or inconclusive', () => {
  const agent = candidate('unsupported', [vote('A'), vote('B')])
  const [check] = agent.validations
  for (const validations of [[], [{ ...check, validator: 'unknown' }], [{ ...check, response: 50 }],
    [check, { ...check, response: 0 }]]) {
    assert.equal(evaluate({ ...agent, validations }, policy).eligible, false)
  }
})
