import { app, BrowserWindow, ipcMain, Notification } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AppUpdater } from 'electron-updater'
import { t } from '../shared/i18n'
import type { UpdateStatus } from '../shared/types'
import { autoUpdateOn, loadSettings, updateSettings } from './settings'

/** Build the Windows NSIS uninstaller command so Cakapp can launch Uninstall Saja or Uninstall Penuh (/PURGEDATA). */
export function buildWindowsUninstallPlan(
  exePath: string,
  opts: { platform: string; packaged: boolean; purgeData: boolean },
): { uninstallerPath: string; args: string[]; shellCommand: string } | null {
  if (opts.platform !== 'win32' || !opts.packaged) return null
  const uninstallerPath = join(dirname(exePath), 'Uninstall Cakapp.exe')
  const args = opts.purgeData ? ['/S', '/PURGEDATA'] : ['/S']
  const shellCommand = `ping 127.0.0.1 -n 2 > nul && "${uninstallerPath}" ${args.join(' ')}`
  return { uninstallerPath, args, shellCommand }
}

/** checking once a day while Cakapp stays open for days */
const EVERY_MS = 24 * 60 * 60 * 1000

/**
 * Installed copies update themselves from GitHub Releases (latest-mac.yml, latest.yml for the Windows installer,
 * latest-linux.yml). Not while developing, testing, or on a separate profile; on Linux only the AppImage can replace itself.
 * Never in a preview build (preview.yml by hand): it was never released, so there is nothing to look for.
 */
export function updatesOn(o: { packaged: boolean; fake: boolean; profile: boolean; feed: boolean; platform?: string; appImage?: boolean; preview?: boolean }): boolean {
  return o.packaged && !o.fake && !o.profile && o.feed && !o.preview && (o.platform !== 'linux' || !!o.appImage)
}

/** preview.yml marks a build made by hand (not for a release) in the packaged package.json */
export const isPreviewBuild = (packageJson: string): boolean => {
  try { return JSON.parse(packageJson).cakappPreview === true } catch { return false }
}

let updater: AppUpdater | undefined
let installOnQuit = false

/** After quit, installs a downloaded version and reopens if that was requested via Settings. */
export function finishQuit(): void {
  if (installOnQuit && updater) updater.quitAndInstall(true, true)
  else app.quit()
}

/**
 * Settings → Updates: the version, what the updater is doing, the on/off switch, and Restart Cakapp once a version is ready.
 * available: false in a build that never updates (see updatesOn); Settings then shows only the version.
 * DOES NOT WORK WHILE RECORDING.
 */
export async function hookUpdates(d: { file: string; available: boolean; recording(): boolean; /** fake mode: a version already downloaded */ fake?: { version: string; restarted(): void } }): Promise<void> {
  let runningVersion = app.getVersion()
  let state: UpdateStatus['state'] = 'idle'
  let next: string | undefined, dismissedVersion: string | undefined
  let percent: number | undefined
  const status = (): UpdateStatus => {
    const on = autoUpdateOn(loadSettings(d.file))
    return { version: runningVersion, available: d.available || !!d.fake, on, state, next, dismissed: !!next && next === dismissedVersion, percent: state === 'downloading' ? percent : undefined }
  }
  const set = (s: UpdateStatus['state'], version?: string) => {
    if (s !== state) percent = undefined
    state = s
    if (version) next = version
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('updates:status', status())
  }

  ipcMain.handle('updates:status', status)
  ipcMain.handle('updates:set', (_e, on: unknown) => {
    if (typeof on !== 'boolean') return status()
    updateSettings(d.file, { autoUpdate: on ? undefined : false })
    // off means off: a version that already downloaded doesn't install on quit either (Restart Cakapp still can)
    if (updater) updater.autoInstallOnAppQuit = on
    if (on) check()
    return status()
  })
  ipcMain.handle('updates:check', () => { check() })
  ipcMain.handle('updates:later', () => {
    if (state !== 'ready' || !next) return
    dismissedVersion = next
    set(state)
  })
  ipcMain.handle('updates:restart', () => {
    if (state !== 'ready' || d.recording()) return false
    // fake mode: as if Cakapp came back on the new version
    if (d.fake) {
      d.fake.restarted()
      runningVersion = d.fake.version
      next = undefined
      set('latest')
      return true
    }
    installOnQuit = true
    app.quit()
    return true
  })
  ipcMain.handle('updates:uninstall', (_e, rawOpts?: { purgeData?: unknown }) => {
    if (d.recording()) return { ok: false, reason: 'recording' as const }
    const plan = buildWindowsUninstallPlan(process.execPath, {
      platform: process.platform,
      packaged: app.isPackaged,
      purgeData: rawOpts?.purgeData === true,
    })
    if (!plan) return { ok: false, reason: 'unavailable' as const }
    if (!existsSync(plan.uninstallerPath)) return { ok: false, reason: 'missing-uninstaller' as const }
    const child = spawn('cmd.exe', ['/d', '/c', plan.shellCommand], {
      detached: true,
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: 'ignore',
    })
    child.unref()
    setImmediate(() => app.quit())
    return { ok: true }
  })
  let notifiedVersion: string | undefined
  let pendingReadyVersion: string | undefined
  const check = () => { if (!d.fake && updater && autoUpdateOn(loadSettings(d.file)) && state !== 'downloading') updater.checkForUpdates().catch(() => {}) }
  if (d.fake) { set('ready', d.fake.version); return }
  if (!d.available) return

  // loaded here: it reads Electron's app as it loads, which tests don't have
  updater = (await import('electron-updater')).default.autoUpdater
  updater.autoDownload = true
  updater.autoInstallOnAppQuit = autoUpdateOn(loadSettings(d.file))
  updater.logger = null
  updater.on('checking-for-update', () => {
    if (state === 'ready' && next) pendingReadyVersion = next
    set('checking')
  })
  updater.on('update-not-available', () => {
    if (pendingReadyVersion) {
      const readyVer = pendingReadyVersion
      pendingReadyVersion = undefined
      set('ready', readyVer)
      return
    }
    set('latest')
  })
  updater.on('update-available', (info) => {
    pendingReadyVersion = undefined
    set('downloading', info.version)
  })
  updater.on('download-progress', (p) => {
    const rounded = Math.floor(p.percent)
    if (state !== 'downloading' || rounded === percent) return
    percent = rounded
    set('downloading')
  })
  updater.on('update-downloaded', (info) => {
    pendingReadyVersion = undefined
    set('ready', info.version)
    if (!Notification.isSupported() || notifiedVersion === info.version) return
    notifiedVersion = info.version
    new Notification({ title: t('Cakapp {version} is ready', { version: info.version }), body: t('It installs the next time you quit Cakapp.') }).show()
  })
  updater.on('error', (err) => {
    console.warn('checking for a new version failed', err.message)
    if (pendingReadyVersion) {
      const readyVer = pendingReadyVersion
      pendingReadyVersion = undefined
      set('ready', readyVer)
      return
    }
    set('error')
  })
  setTimeout(check, 30_000)
  setInterval(check, EVERY_MS)
}
