// Run with Node 18+ and rg. Two synthetic consumers, no repository reads.
// Cost proxy: search subprocesses until a known correct answer, excluding
// discovery, communication and review. Elapsed time includes deliberate waits.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cwd = await mkdtemp(join(tmpdir(), 'rg-transfer-'))
const search = (variant, stream) => new Promise((resolve, reject) => {
  const started = performance.now()
  const directory = variant === 'directory'
  const child = execFile('rg', ['--no-config', '-F', '--', 'needle', ...(directory ? ['.'] : [])],
    { cwd, timeout: 1500 }, (error, stdout) => {
      if (error && !error.killed && error.code !== 1) return reject(error)
      const answer = error?.killed ? 'timeout' : stdout.trim() || 'empty'
      resolve({ variant, answer, ms: Math.round(performance.now() - started) })
    })
  if (stream) child.stdin.end('needle from stream\n')
  else if (variant === 'closed') child.stdin.end()
})

async function trial(stream, order) {
  const expected = stream ? 'needle from stream' : './fixture.txt:needle from disk'
  const attempts = []
  for (const variant of order) {
    const observation = await search(variant, stream)
    attempts.push(observation)
    if (observation.answer === expected) break
  }
  assert.equal(attempts.at(-1).answer, expected)
  return attempts
}

try {
  await writeFile(join(cwd, 'fixture.txt'), 'needle from disk\n')
  for (const stream of [false, true]) {
    const baseline = await trial(stream, ['implicit', 'closed', 'directory'])
    const transferred = await trial(stream, ['directory', 'implicit'])
    assert.equal(transferred.length, stream ? 2 : 1)
    const scoped = await trial(stream, [stream ? 'implicit' : 'directory'])
    console.log(JSON.stringify({ task: stream ? 'stream' : 'directory', baseline, transferred, scoped }))
  }
} finally {
  await rm(cwd, { recursive: true, force: true })
}
