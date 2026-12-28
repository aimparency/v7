// Why does rg work in a terminal but stall in a Node worker?
// Run: node rg-stdin.mjs   Requires Node 18+ and ripgrep on PATH.
// Uses only a temporary fixture. No network, repository or npm install needed.
// Compare https://github.com/openai/codex/blob/main/codex-rs/core/src/spawn.rs
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cwd = await mkdtemp(join(tmpdir(), 'rg-stdin-'))
const search = (args, closePipe = false) => new Promise((resolve, reject) => {
  const child = execFile('rg', ['--no-config', '--fixed-strings', ...args], { cwd, timeout: 1500 },
    (error, stdout) => {
      if (error?.killed) return resolve('timeout')
      if (error?.code === 1) return resolve('no matches')
      if (error) return reject(error)
      resolve(stdout.includes('needle --example') ? 'found fixture' : 'unexpected output')
    })
  if (closePipe) child.stdin.end()
})

try {
  await writeFile(join(cwd, 'example.txt'), 'needle --example\n')
  // Passing cwd alone still leaves the choice of search input up to rg.
  console.log('Implicit input, open pipe:', await search(['needle']))
  console.log('Implicit input, closed pipe:', await search(['needle'], true))
  // For a directory search, pass the path explicitly. The separator also
  // lets a caller look up a pattern beginning with a hyphen.
  for (const pattern of ['needle', '--example']) {
    const outcome = await search(['--', pattern, '.'])
    console.log('Explicit path,', pattern, outcome)
    assert.equal(outcome, 'found fixture')
  }
} finally {
  await rm(cwd, { recursive: true, force: true })
}
