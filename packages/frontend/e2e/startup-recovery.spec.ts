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
