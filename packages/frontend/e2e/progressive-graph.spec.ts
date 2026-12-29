import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedProject, openProject } from './test-utils'

test('graph depth, branch expansion, collapse and reset', async ({ page }) => {
  const space = mkdtempSync(join(tmpdir(), 'aim-branches-'))
  try {
    const ids = Array.from({ length: 4 }, () => randomUUID())
    seedProject(space, { ideas: ids.map((id, i) => ({
      id, text: 'Node ' + i,
      supportedIdeaIds: ids.slice(Math.max(0, i - 1), i),
      supportingIdeaIds: ids.slice(i + 1, i + 2)
    })) })
    await openProject(page, space)
    if (!await page.locator('.graph-view').isVisible()) await page.keyboard.press('g')
    const depth = page.getByLabel('Graph depth')
    await expect(depth).toBeInViewport()
    await expect(depth).toHaveText('Depth · Full graph')
    const choose = async (label: string) => {
      await depth.click()
      await page.locator('.branch-controls .menu-item').filter({ hasText: label }).click()
    }
    const checkCount = async (count: string) => {
      await depth.click()
      await expect(page.locator('.branch-controls .menu-label')).toHaveText(count + ' visible')
      await page.keyboard.press('Escape')
      await expect(depth).toHaveAttribute('aria-expanded', 'false')
    }
    await choose('1 step')
    await checkCount('2 / 4')
    const position = (i: number) => page.evaluate(i =>
      (window as any).__aimparencyGraph.getNodeClientPosition('Node ' + i), i)
    await expect.poll(() => position(2)).toBeNull()
    await expect.poll(async () => {
      const first = await position(1)
      await page.waitForTimeout(100)
      const second = await position(1)
      return first && second && Math.hypot(first.x - second.x, first.y - second.y) < 1
    }, { timeout: 10000 }).toBe(true)
    const { x, y } = await position(1)
    // Sample in the page to exclude Playwright's round-trip latency.
    await page.evaluate(() => {
      const w = window as any
      w.branchSample = new Promise(resolve => {
        window.addEventListener('click', () => {
          const start = performance.now()
          const offset = () => {
            const parent = w.__aimparencyGraph.getNodeClientPosition('Node 1')
            const child = w.__aimparencyGraph.getNodeClientPosition('Node 2')
            return child && { x: child.x - parent.x, y: child.y - parent.y }
          }
          function sample() {
            const first = offset()
            if (!first) return requestAnimationFrame(sample)
            const readyMs = performance.now() - start
            setTimeout(() => {
              const later = offset()
              resolve({ readyMs, distancePx: Math.hypot(first.x, first.y),
                driftPx: Math.hypot(first.x - later.x, first.y - later.y) })
            }, 500)
          }
          requestAnimationFrame(sample)
        }, { capture: true, once: true })
      })
    })
    await page.mouse.click(x, y)
    await checkCount('3 / 4')
    await expect.poll(() => position(2)).not.toBeNull()
    const sample = await page.evaluate(() => (window as any).branchSample)
    test.info().annotations.push({ type: 'expansion', description: JSON.stringify(sample) })
    expect(sample.driftPx).toBeLessThan(5)
    for (const width of [1280, 768, 375]) {
      await page.setViewportSize({ width, height: 812 })
      await expect.poll(() => page.evaluate(() => {
        const panel = document.querySelector('.graph-view .side-panel')!.getBoundingClientRect()
        const controls = document.querySelector('.top-controls')!.getBoundingClientRect()
        return { overlap: Math.max(0, controls.bottom - panel.top),
          clipped: controls.right > innerWidth || panel.bottom > innerHeight || panel.height < 50 }
      }), { timeout: 1500 }).toEqual({ overlap: 0, clipped: false })
      await expect(page.getByLabel('Graph depth')).toBeInViewport()
    }
    await choose('Collapse')
    await checkCount('2 / 4')
    await choose('Reset')
    await checkCount('2 / 4')
    await choose('2 steps')
    await checkCount('3 / 4')
    await choose('Full graph')
    await expect.poll(() => position(3)).not.toBeNull()
  } finally {
    await page.close()
    rmSync(space, { recursive: true, force: true })
  }
})
