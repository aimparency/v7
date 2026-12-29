import { expect, test } from '@playwright/test'

for (const [name, modulePath] of [
  ['entry', /\/(src\/main\.ts|assets\/index-[\w-]+\.js)(\?.*)?$/],
  ['app', /\/(src\/App\.vue|assets\/App-[\w-]+\.js)(\?.*)?$/],
] as const) {
  test(`reload recovers from a failed ${name} module import`, async ({ page }) => {
    await page.route(modulePath, route => route.abort())
    await page.goto('/')
    await expect(page.locator('#startup-status')).toHaveText('Aimparency could not load.')
    await page.unroute(modulePath)
    await page.getByRole('button', { name: 'Reload', exact: true }).click()
    await expect(page.locator('#app[data-v-app]')).toBeVisible()
    await expect(page.locator('#startup-reload')).toHaveCount(0)
  })
}

test('slow runtime config offers reload but still mounts when the response arrives', async ({ page }) => {
  await page.clock.install()
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  await page.route('**/runtime-config.json', async route => {
    await delayed
    await route.fallback()
  })
  const requested = page.waitForRequest('**/runtime-config.json')
  await page.goto('/', { waitUntil: 'commit' })
  await requested
  try {
    await expect(page.locator('#startup-reload')).toBeHidden()
    await page.clock.fastForward(15000)
    await expect(page.locator('#startup-reload')).toBeVisible()
    await expect(page.locator('#startup-status')).toHaveText('Still loading Aimparency…')
  } finally {
    release()
  }
  await expect(page.locator('#app[data-v-app]')).toBeVisible()
  await expect(page.locator('#startup-reload')).toHaveCount(0)
})
