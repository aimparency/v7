import type { SessionDesign } from '../session.ts'

export default {
  description: 'Blind comparison of the current solver and independent weighted placement.',
  comparisons: [{
    hypothesis: 'Placing ideas near their strongest connections produces coherent clusters with fewer curved-arrow crossings and a smaller footprint.',
    sides: [{}, { weightedPlacement: true }]
  }]
} satisfies SessionDesign
