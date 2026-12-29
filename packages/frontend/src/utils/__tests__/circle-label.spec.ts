import { describe, expect, it, vi } from 'vitest'
import { fitCircleLabel, labelFontSize } from '../circle-label'

const width = (text: string) => Array.from(text).reduce((sum, char) => sum + (char === 'W' ? 1 : 0.6), 0)

describe('circle label', () => {
  it.each(['', 'W', 'WWW WWW WWW WWW', 'many short words '.repeat(24), 'x'.repeat(160), '日本語'.repeat(25)])(
    'keeps every line corner inside the circle for %s', title => {
      const { rows, scale } = fitCircleLabel(title, width)
      for (const row of rows) {
        const distance = Math.hypot(width(row.text) / 2, Math.abs(row.y) + 0.6)
        expect(distance * scale * labelFontSize).toBeLessThanOrEqual(0.901)
      }
      expect(rows.map(r => r.text).join('').replace(/[ -]/g, '')).toEqual(title.replace(/ /g, ''))
    },
  )

  it('uses safe breaks without adding hyphens or spaces', () => {
    const title = 'graphView/use_layout.config-test'
    const { rows } = fitCircleLabel(title, width)
    expect(rows.length).toBeGreaterThan(1)
    expect(rows.map(r => r.text).join('')).toBe(title)
  })

  it('hyphenates forced breaks in long Latin text only where the line ends', () => {
    const title = 'supercalifragilisticexpialidocious'
    const { rows } = fitCircleLabel(title, width)
    expect(rows.length).toBeGreaterThan(1)
    expect(rows.slice(0, -1).every(row => row.text.endsWith('-'))).toBe(true)
    expect(rows.map(r => r.text.replace(/-$/, '')).join('')).toBe(title)
  })

  it.each(['e\u0301', '👨‍👩‍👧‍👦'])('keeps %s together', cluster => {
    const { rows } = fitCircleLabel(cluster.repeat(30), width)
    for (const row of rows) expect(row.text.replace(/-$/, '').split(cluster).join('')).toBe('')
  })
})

it('keeps unsplittable tokens intact without canvas or a grapheme segmenter', async () => {
  vi.resetModules()
  vi.stubGlobal('Intl', { Segmenter: undefined })
  vi.stubGlobal('CanvasRenderingContext2D', undefined)
  try {
    const { createLabelLayout } = await import('../circle-label')
    const layout = createLabelLayout()
    const title = '👨‍👩‍👧‍👦'.repeat(12)
    expect(layout(title).rows).toEqual([{ text: title, y: 0 }])
    expect(layout(title)).toBe(layout(title))
  } finally {
    vi.unstubAllGlobals()
    vi.resetModules()
  }
})
