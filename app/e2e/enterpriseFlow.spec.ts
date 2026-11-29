import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const main = join(import.meta.dirname, '../out/main/index.js')
const zoom = { bundleId: 'us.zoom.xos', name: 'zoom.us' }

const fake = <T>(app: ElectronApplication, fn: string, arg?: unknown): Promise<T> =>
  app.evaluate((_e, [f, a]) => (globalThis as unknown as Record<string, Record<string, (x?: unknown) => unknown>>).__fake__[f as string](a), [fn, arg] as const) as Promise<T>

const windowOf = async (app: ElectronApplication, hash: string): Promise<Page> => {
  for (let i = 0; i < 100; i++) {
    const w = app.windows().find((p) => p.url().includes(hash))
    if (w) return w
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`no ${hash} window`)
}

test('TC-5.4 Enterprise E2E: Zoom call -> dual-track recording -> transcript -> summary -> export -> sanitized main.log', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'cakapp-e2e-flow-'))
  const exportDir = mkdtempSync(join(tmpdir(), 'cakapp-e2e-export-'))
  const exportFile = join(exportDir, 'enterprise-notes.md')

  const { ELECTRON_RUN_AS_NODE: _dropRunAsNode, ...cleanEnv } = process.env
  const app = await electron.launch({
    args: [main],
    env: {
      ...cleanEnv,
      YOGURT_FAKE: '1',
      YOGURT_USER_DATA: userData,
      YOGURT_EXPORT_PATH: exportFile,
    },
  })

  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('app-shell')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })

    // 1. Trigger simulated Zoom meeting notification -> Take notes
    await fake(app, 'signals', { micApps: [], events: [] })
    await fake(app, 'signals', { micApps: [zoom], events: [] })
    await (await windowOf(app, '#prompt')).getByTestId('prompt-take-notes').click()

    // 2. Verify active recording state and incoming live transcript
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await page.getByRole('tab', { name: 'Transcript', exact: true }).click()
    await expect(
      page.getByTestId('transcript-line').filter({ hasText: 'The site goes live on Tuesday' }),
    ).toBeVisible({ timeout: 30_000 })

    // 3. Stop recording and verify AI summary completion
    await page.getByTestId('note-stop').click()
    await page.getByRole('tab', { name: 'Summary', exact: true }).click()
    await expect(page.getByTestId('note-enhanced')).toHaveAttribute('data-status', 'done', { timeout: 60_000 })
    await expect(page.getByTestId('note-enhanced')).toBeVisible()

    // 4. Export Markdown via Share menu and verify full contents
    await page.getByTestId('share-button').click()
    await page.getByTestId('share-export').click()
    await expect(page.getByTestId('share-said')).toHaveText('Saved')
    expect(existsSync(exportFile)).toBe(true)

    const exportedMd = readFileSync(exportFile, 'utf8')
    expect(exportedMd).toContain('Launch plan')
    expect(exportedMd).toContain('The site goes live on Tuesday')

    // 5. Verify main.log exists and contains zero unredacted secrets or Postgres credentials
    const mainLogPath = join(userData, 'logs', 'main.log')
    expect(existsSync(mainLogPath)).toBe(true)
    const logContent = readFileSync(mainLogPath, 'utf8')
    expect(logContent).not.toMatch(/postgresql?:\/\/[^:\s]+:[^@\s]+@/i)
    expect(logContent).not.toMatch(/Bearer\s+[A-Za-z0-9\-_.=]{20,}/)
    expect(logContent).not.toMatch(/AIza[0-9A-Za-z\-_]{20,}/)
    expect(logContent).not.toMatch(/capture: unreadable line\s+\{/)
  } finally {
    await app.close()
    rmSync(userData, { recursive: true, force: true })
    rmSync(exportDir, { recursive: true, force: true })
  }
})
