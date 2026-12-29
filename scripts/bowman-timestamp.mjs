#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdtempSync, rmSync, writeFileSync, copyFileSync, constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const [command, revision, proof, ...extra] = process.argv.slice(2)
const usage = `node scripts/bowman-timestamp.mjs statement REV
node scripts/bowman-timestamp.mjs stamp REV PROOF.ots
node scripts/bowman-timestamp.mjs verify REV PROOF.ots

statement prints the exact bytes locally. Only committed files count.
stamp contacts OpenTimestamps calendars via ots and saves a pending proof.
Keep the full commit ID and proof. After confirmation run ots upgrade PROOF.ots.
verify uses ots with your Bitcoin node. Pending or unavailable is unverified.
A confirmed timestamp bounds existence. It cannot establish authorship or truth.`

function git(...args) {
  return execFileSync('git', ['--no-replace-objects', ...args], { encoding: 'utf8' }).trim()
}

function statement() {
  const commit = git('rev-parse', '--verify', '--end-of-options', revision + '^{commit}')
  const tree = git('rev-parse', '--verify', commit + ':.bowman')
  if (git('cat-file', '-t', tree) !== 'tree' || git('cat-file', '-t', commit + ':.bowman/meta.json') !== 'blob') {
    throw new Error('Expected a committed .bowman directory with meta.json')
  }
  return `Aimparency v1\ncommit ${commit}\n.bowman ${tree}\n`
}

function run() {
  if (command === '--help') return console.log(usage)
  if (!revision || extra.length || (command === 'statement' ? proof !== undefined
    : !['stamp', 'verify'].includes(command) || !proof?.endsWith('.ots'))) throw new Error(usage)

  const bytes = statement()
  if (command === 'statement') return process.stdout.write(bytes)
  const dir = mkdtempSync(join(tmpdir(), 'aim-timestamp-'))
  try {
    const file = join(dir, 'statement')
    writeFileSync(file, bytes)
    console.log(bytes.trimEnd())
    if (command === 'stamp') {
      if (lstatSync(proof, { throwIfNoEntry: false })) throw new Error('Proof path already exists')
      execFileSync('ots', ['stamp', file], { stdio: 'inherit' })
      copyFileSync(file + '.ots', resolve(proof), constants.COPYFILE_EXCL)
      console.log('Saved pending proof. Confirmation still required.')
    } else {
      execFileSync('ots', ['verify', '-f', file, resolve(proof)], { stdio: 'inherit' })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

try {
  run()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
