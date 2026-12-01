import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { C_ARC, MARK } from '../src/shared/logo'

const main = join(import.meta.dirname, '../out/main/index.js')

test('@everywhere opens a window called Cakapp with the app shell', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'cakapp-e2e-'))
  const app = await electron.launch({ args: [main], env: { ...process.env, CAKAPP_FAKE: '1', CAKAPP_USER_DATA: userData } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('app-shell')).toBeVisible()
    await expect(page).toHaveTitle('Cakapp')
    // the bridge is there, and knows it's a test run
    expect(await page.evaluate(() => window.cakapp.fake)).toBe(true)
  } finally { await app.close() }
})

test('@everywhere shows the Cakapp mark at launch and on the sidebar menu button', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'cakapp-e2e-'))
  const app = await electron.launch({ args: [main], env: {
    ...process.env, CAKAPP_FAKE: '1', CAKAPP_USER_DATA: userData, CAKAPP_FAKE_BOOT_MS: '4000',
  } })
  try {
    const page = await app.firstWindow()
    const launch = page.getByRole('status', { name: 'Cakapp', exact: true })
    const launchMark = launch.locator('svg')
    await expect(launchMark).toBeVisible()
    await expect(launchMark.locator('path')).toHaveAttribute('d', MARK)

    await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
    await expect(launch).toHaveCount(0)
    // the menu sits beside the navigation landmark, not inside it
    const button = page.getByTestId('corner-menu-button')
    await expect(button).toBeVisible()
    const cornerMark = button.locator('svg path')
    await expect(cornerMark).toBeVisible()
    await expect(cornerMark.first()).toHaveAttribute('d', C_ARC)
  } finally { await app.close() }
})
