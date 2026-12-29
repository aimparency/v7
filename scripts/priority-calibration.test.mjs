import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'calibration-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-C', root, ...args])
  const commit = subject => {
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', subject)
  }
  git('init', '-q')
  const report = () => execFileSync(process.execPath, [fileURLToPath(new URL('./priority-calibration.mjs', import.meta.url)), root], { encoding: 'utf8' })
  return { root, commit, report }
}

test('prior estimates precede first cited churn, including the former aims layout', t => {
  const { root, commit, report: run } = fixture(t)
  const legacy = join(root, '.bowman', 'aims')
  const current = join(root, '.bowman', 'ideas')
  mkdirSync(legacy, { recursive: true })
  const record = (dir, id, cost) => writeFileSync(join(dir, id + '.json'),
    JSON.stringify({ id, cost, status: { state: 'implemented' } }))

  record(legacy, 'aaaaaaaa', 2)
  record(legacy, 'bbbbbbbb', 8)
  commit('aaaaaaaa plan only')
  renameSync(legacy, current)
  record(current, 'aaaaaaaa', 10)
  writeFileSync(join(root, 'a.js'), 'a\n')
  commit('aaaaaaaa first code')
  writeFileSync(join(root, 'a.js'), 'a\na\n')
  commit('aaaaaaaa followup')
  writeFileSync(join(root, 'b.js'), 'b\nb\nb\n')
  commit('bbbbbbbb first code')
  record(current, 'cccccccc', 4)
  writeFileSync(join(root, 'c.js'), 'c\n')
  commit('cccccccc first cost alongside code')

  const report = run()
  assert.match(report, /2 known, 1 unknown, 1 later changed, 2 non-default/)
  assert.match(report, /prior 1\.00, current -1\.00/)
})

test('spend includes all ideas but prior estimates require completed work and earlier evidence', t => {
  const { root, commit, report } = fixture(t)
  const dir = join(root, '.bowman', 'ideas')
  mkdirSync(dir, { recursive: true })
  const record = (id, cost, state, realizedCostUsd) => writeFileSync(join(dir, id + '.json'),
    JSON.stringify({ id, cost, status: { state }, realizedCostUsd }, null, 2))
  record('aaaaaaaa', 2, 'open')
  record('bbbbbbbb', 1, 'open')
  record('cccccccc', 3, 'open')
  commit('estimates')
  record('aaaaaaaa', 2, 'implemented', 1)
  record('bbbbbbbb', 2, 'implemented', 2)
  record('cccccccc', 3, 'partially', 3)
  record('dddddddd', 4, 'implemented', 4)
  commit('Record session cost (hook)')
  record('aaaaaaaa', 2, 'implemented', 1.5)
  commit('other cost entry')
  const result = report()
  assert.match(result, /4, \$10\.50 nominal/)
  assert.match(result, /hook-labelled commits: \$10\.00/)
  assert.match(result, /implemented with recorded spend: 3, with non-default cost before first recorded spend: 1/)
})
