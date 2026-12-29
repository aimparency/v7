import { expect, test } from '@playwright/test'

test('reload recovers from a failed app module import', async ({ page }) => {
  const appModule = /\/(src\/App\.vue|assets\/App-[\w-]+\.js)(\?.*)?$/
  await page.route(appModule, route => route.abort())
  await page.goto('/')
  await expect(page.locator('#startup-status')).toHaveText('Aimparency could not load.')
  await page.unroute(appModule)
  await page.getByRole('button', { name: 'Reload', exact: true }).click()
  await expect(page.locator('#app[data-v-app]')).toBeVisible()
  await expect(page.locator('#startup-reload')).toHaveCount(0)
})
