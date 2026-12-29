import { describe, expect, it } from 'vitest'
import { arrowStrip } from './ArrowRenderer'
import { calculateArrowGeometry, fixedCurvature } from './utils/arrow-geometry'

describe('arc strip bounds', () => {
  it.each([0.1, 0.5, 2, 10])('covers the entire antialiased arc at curvature %s', curvature => {
    const geometry = calculateArrowGeometry({ x: 0, y: 0, r: 12 }, { x: 250, y: 80, r: 20 }, 8,
      { curvature: fixedCurvature(curvature), roundSourceCap: true })
    const { arcCenter: center, centerRadius, triangleV1: a, triangleV2: b } = geometry
    const outer = centerRadius * (1 + geometry.normalizedHalfWidth)
    const length = Math.hypot(a.x - b.x, a.y - b.y)
    const angle = (t: number) => Math.atan2(a.y + t * (b.y - a.y) - center.y, a.x + t * (b.x - a.x) - center.x)
    expect(arrowStrip[0]).toBe(0)
    expect(arrowStrip[arrowStrip.length - 2]).toBe(1)
    for (let i = 0; i < arrowStrip.length; i += 4) {
      const t = arrowStrip[i]!
      expect(arrowStrip[i + 1]).toBe(0)
      expect(arrowStrip[i + 2]).toBe(t)
      if (!i) continue
      const previous = arrowStrip[i - 4]!
      expect(t).toBeGreaterThan(previous)
      // The midpoint of the outer chord is the closest point to the center.
      const halfStep = length * arrowStrip[i + 3]!
      const radius = (outer + 1) * Math.hypot(1, halfStep / outer)
      const midpoint = radius * Math.abs(Math.cos((angle(t) - angle(previous)) / 2))
      expect(midpoint).toBeGreaterThanOrEqual(outer + 1 - 1e-5)
    }
  })
})
