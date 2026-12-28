// An explicit claim about one public workflow run. Never execute idea text.
export type Verdict = 'verified-good' | 'verified-bad' | 'unverifiable'
export type Evidence = { repo: string; run: string; sha: string }

export function ciEvidence(comment: string): Evidence | null {
  const claims = comment.split(/\r?\n/).map(line => line.trim()).filter(line => /^CI:/i.test(line))
  if (claims.length !== 1) return null
  const match = /^CI:\s+https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_.-]+)\/actions\/runs\/([1-9]\d*)\s+([a-f0-9]{40})$/i.exec(claims[0]!)
  if (!match || /\/\.{1,2}$/.test(match[1]!)) return null
  return { repo: match[1]!, run: match[2]!, sha: match[3]!.toLowerCase() }
}

export async function checkRun({ repo, run, sha }: Evidence): Promise<Verdict> {
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${run}`, {
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      signal: AbortSignal.timeout(10000)
    })
    if (!response.ok) return 'unverifiable'
    const result = await response.json()
    if (String(result.id) !== run || result.repository?.full_name?.toLowerCase() !== repo.toLowerCase()
      || result.head_sha !== sha || result.status !== 'completed') return 'unverifiable'
    if (result.conclusion === 'success') return 'verified-good'
    if (result.conclusion === 'failure') return 'verified-bad'
  } catch {
    // Includes unavailable, private, timed-out and malformed responses.
  }
  return 'unverifiable'
}
