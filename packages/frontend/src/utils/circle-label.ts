/// <reference lib="es2022.intl" />

// Measure in em. SVG uses a normal font size, then scales the whole block
// into the unit circle so the same layout works at every zoom level.
const lineHeight = 1.2
const padding = 0.9
const maxWordWidth = 10
export const labelFontSize = 32
type Measure = (text: string) => number
type Part = { text: string, space: boolean, width: number, suffix: string }
type Row = { text: string, y: number }
// Without grapheme boundaries, shrink a whole token instead of splitting it.
const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null

function partsOf(title: string, measure: Measure) {
  const parts: Part[] = []
  for (const word of title.trim().split(/\s+/u)) {
    let space = true
    function add(text: string, suffix = '') {
      parts.push({ text, space, width: measure(text), suffix })
      space = false
    }
    for (const token of word.split(/(?<=[./_-])|(?<=\p{Ll})(?=\p{Lu})/u)) {
      if (!graphemes || measure(token) <= maxWordWidth) {
        add(token)
        continue
      }
      // Only force breaks for unusually wide tokens. Keep combining marks
      // and emoji families together, even across a forced break.
      let chunk = ''
      for (const { segment } of graphemes.segment(token)) {
        if (chunk && measure(chunk + segment) > maxWordWidth / 2) {
          add(chunk, /\p{Script=Latin}\p{M}*$/u.test(chunk) ? '-' : '')
          chunk = ''
        }
        chunk += segment
      }
      if (chunk) add(chunk)
    }
  }
  return parts
}

export function fitCircleLabel(title: string, measure: Measure) {
  const parts = partsOf(title, measure)
  const gap = measure(' ')
  const hyphen = measure('-')

  // Try rows centered on the equator and rows straddling it. The outer
  // edge of a row determines the available chord, including line height.
  function pack(radius: number, offset: number) {
    const rows: Row[] = []
    const last = Math.floor(radius / lineHeight - 0.5 - offset) + offset
    let i = 0
    for (let row = -last; row <= last && i < parts.length; row++) {
      const y = row * lineHeight
      const edge = Math.abs(y) + lineHeight / 2
      const chord = 2 * Math.sqrt(Math.max(0, radius ** 2 - edge ** 2))
      const start = i
      let width = 0
      let text = ''
      while (i < parts.length) {
        const part = parts[i]!
        const space = i > start && part.space
        const next = width + (space ? gap : 0) + part.width
        if (next + (part.suffix ? hyphen : 0) > chord) break
        width = next
        text += (space ? ' ' : '') + part.text
        i++
      }
      if (i > start) rows.push({ text: text + parts[i - 1]!.suffix, y })
    }
    return i === parts.length ? rows : undefined
  }

  const layout = (r: number) => pack(r, 0) ?? pack(r, 0.5)
  let low = 0
  let high = 1
  while (!layout(high)) high *= 2
  for (let step = 0; step < 10; step++) {
    const mid = (low + high) / 2
    if (layout(mid)) high = mid
    else low = mid
  }
  const rows = layout(high)!
  // Recenter and remeasure complete lines to account for font shaping.
  const center = (rows[0]!.y + rows[rows.length - 1]!.y) / 2
  let radius = 0
  for (const row of rows) {
    row.y -= center
    radius = Math.max(radius, Math.hypot(measure(row.text) / 2, Math.abs(row.y) + lineHeight / 2))
  }
  return { rows, scale: Math.min(0.42, padding / radius) / labelFontSize }
}

export function createLabelLayout() {
  const cache = new Map<string, ReturnType<typeof fitCircleLabel>>()
  const context = typeof CanvasRenderingContext2D === 'undefined'
    ? null
    : document.createElement('canvas').getContext('2d')
  if (context) context.font = labelFontSize + 'px monospace'
  const measure = (text: string) => context ? context.measureText(text).width / labelFontSize : Array.from(text).length
  return (title: string) => {
    const previous = cache.get(title)
    if (previous) return previous
    const layout = fitCircleLabel(title, measure)
    if (cache.size >= 2048) cache.delete(cache.keys().next().value!)
    cache.set(title, layout)
    return layout
  }
}
