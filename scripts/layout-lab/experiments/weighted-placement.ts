import type { Experiment } from '../run.ts'

export default {
  description: 'The current solver versus independent placement from graph connections, idea sizes, and similarity. Jittered offsets affect only the current solver.',
  seeds: 3,
  runs: [
    { name: 'Current solver' },
    { name: 'Weighted placement', weightedPlacement: true }
  ]
} satisfies Experiment
