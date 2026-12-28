import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedProject, openProject } from './test-utils'

test('dragging a selected arrow weight persists only on release', async ({ page }) => {
  const space = mkdtempSync(join(tmpdir(), 'aim-weight-'))
  const parent = randomUUID()
  const child = randomUUID()
  try {
    seedProject(space, { ideas: [
      { id: parent, text: 'Parent', supportingIdeaIds: [child] },
      { id: child, text: 'Child', supportedIdeaIds: [parent] }
    ] })
    const weight = () => JSON.parse(readFileSync(join(space, '.bowman', 'ideas', parent + '.json'), 'utf8')).supportingConnections[0].weight
    await openProject(page, space)
    if (!await page.locator('.graph-view').isVisible()) await page.keyboard.press('g')
    const slider = page.getByRole('slider', { name: 'Scale connection weight' })
    await expect(async () => {
      if (await slider.isVisible()) return
      const [a, b] = await page.evaluate(() => ['Parent', 'Child'].map(text =>
        (window as any).__aimparencyGraph?.getNodeClientPosition(text)))
      expect(a && b).toBeTruthy()
      // Child → parent is a 90° arc. The chord midpoint misses the arrow.
      const offset = (Math.SQRT2 - 1) / 2
      await page.mouse.click((a.x + b.x) / 2 - (a.y - b.y) * offset,
        (a.y + b.y) / 2 + (a.x - b.x) * offset)
      await expect(slider).toBeVisible({ timeout: 400 })
    }).toPass({ timeout: 10000 })
    const box = (await slider.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 6 })
    const preview = Number(await slider.getAttribute('aria-valuetext'))
    expect(preview).toBeGreaterThan(1)
    expect(weight()).toBe(1)
    await page.mouse.up()
    await expect.poll(weight).toBe(preview)
  } finally {
    await page.close()
    rmSync(space, { recursive: true, force: true })
  }
})
