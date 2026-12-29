import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./bowman-timestamp.mjs', import.meta.url))

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'aim-proof-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '-q')
  mkdirSync(join(cwd, '.bowman'))
  writeFileSync(join(cwd, '.bowman/meta.json'), '{}')
  git('add', '-f', '.bowman/meta.json')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'fixture')
  symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(cwd, 'git'))
  // Only this test double can be found as ots. No calendars or wallets.
  writeFileSync(join(cwd, 'ots'), `#!/bin/sh
echo called >> calls
case "$1" in
  stamp) /bin/cp "$2" "$2.ots" ;;
  verify) [ "$2" = "-f" ] || exit 3
          /usr/bin/cmp -s "$3" "$4" || { echo mismatch >&2; exit 2; }
          echo pending >&2
          exit 1 ;;
  *) exit 4 ;;
esac
`, { mode: 0o700 })
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, PATH: cwd },
  })
  return { cwd, git, run }
}

test('the statement pins both Git objects and ignores uncommitted changes', t => {
  const { cwd, git, run } = fixture(t)
  const id = git('rev-parse', 'HEAD')
  const tree = git('rev-parse', 'HEAD:.bowman')
  writeFileSync(join(cwd, '.bowman/meta.json'), '{"changed":true}')
  assert.equal(run('statement', 'HEAD').stdout, `Aimparency v1\ncommit ${id}\n.bowman ${tree}\n`)
  assert.equal(run('statement', id).stdout, run('statement', 'HEAD').stdout)
  assert.equal(run('statement', '--help').status, 1)
})

test('pending fails verification and an existing proof prevents resubmission', t => {
  const { cwd, git, run } = fixture(t)
  assert.equal(run('stamp', 'HEAD', 'proof.ots').status, 0)
  assert.equal(run('stamp', 'HEAD', 'proof.ots').status, 1)
  assert.equal(readFileSync(join(cwd, 'calls'), 'utf8'), 'called\n')
  const pending = run('verify', 'HEAD', 'proof.ots')
  assert.equal(pending.status, 1)
  assert.match(pending.stderr, /pending/)
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'same tree')
  const mismatch = run('verify', 'HEAD', 'proof.ots')
  assert.equal(mismatch.status, 1)
  assert.match(mismatch.stderr, /mismatch/)
})
