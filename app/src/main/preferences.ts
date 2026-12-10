import { BrowserWindow, ipcMain, nativeTheme } from 'electron'
import { join } from 'node:path'
import { dictationConfigSetting, includesRecordingCredit, loadSettings, localeOf, preMeetingReminderOn, recordingReminderOn, speakerDiarizationOn, spokenSetting, stopsWhenCallEnds, summaryLanguageSetting, summaryTimingSetting, transcriptionTimingSetting, updateSettings, visibilityOf } from './settings'
import { normalizeDictationLanguage, normalizeDictationPasteMode, normalizeDictationShortcut, normalizeDictationTriggerMode, normalizeDictationVoiceMode } from '../shared/dictation'
import { systemLocale } from './locale'
import { PERMISSION_KINDS, type PermissionKind, type Permissions } from './permissions'
import { firstRunPlan, missing, nudge } from '../shared/onboarding'
import type { OnboardingPlan } from '../shared/types'
import { cleanJargon } from '../shared/jargon'
import { isLocale, setLanguage } from '../shared/i18n'
import { isSpoken, type Spoken } from '../shared/spoken'

const isKind = (k: unknown): k is PermissionKind => PERMISSION_KINDS.includes(k as PermissionKind)

/**
 * Settings, the first run (intro and permissions) and home's Finish setup: permissions (read, asked, or their System Settings pane), open at login, theme.
 * ask: whether this run may show the first run at all (fake mode only when a test sets the permissions).
 */
/** the first-run screens are on screen now (intro or permission steps, not yet finished): no call is offered meanwhile */
let firstRunShowing = false
export const onboardingShowing = (): boolean => firstRunShowing

export function hookPreferences(d: { file: string; permissions: Permissions; ask: boolean; setLogin(on: boolean): void; setTrayVisible(on: boolean): void; setShowNextMeeting(on: boolean): void; setDockVisible(on: boolean): void; loginOn(saved: boolean | undefined): boolean; /** the Mac's full name */ macName(): string
  /** quit and open again, for a permission the Mac applies only then; false when it can't now (recording) */
  relaunch(): boolean
  /** fake mode: a slow start, so tests see the launch screen */
  slowStartMs?: number
  recordingPillChanged?(on: boolean): void
  /** the spoken language changed: the meeting being recorded follows it where it can */
  onSpoken?: (v: Spoken) => void
  /** the permissions this computer has (supportedKinds in platform.ts); a Mac has them all */
  kinds?: readonly PermissionKind[]; os?: string
  /** Windows and Linux: whether a calendar link is connected (the first run asks for one while none is) */
  calendarLinked?: () => boolean
  /** Default models folder path when no custom folder is configured (#88) */
  defaultModelsDir?: string
  /** Open native folder chooser and return selected path (#88) */
  pickFolder?: (current: string) => Promise<string | null>
  openFolder?: (dir: string) => Promise<void> | void
  onMarkdownBackup?: (dir: string | undefined) => void
  syncMarkdownBackup?: () => Promise<void>
  onDictationChanged?: () => void }) {
  const kinds = d.kinds ?? PERMISSION_KINDS
  const os = d.os ?? process.platform
  let plan: Promise<OnboardingPlan> | undefined
  // asked once per launch, so the list doesn't shrink under the person as they answer
  ipcMain.handle('onboarding:plan', () => (plan ??= (async () => {
    if (d.slowStartMs) await new Promise((r) => setTimeout(r, d.slowStartMs))
    const s = loadSettings(d.file)
    if (!d.ask || s.welcomed) return { intro: false, steps: [] }
    const p = await firstRunPlan({ ask: d.ask, welcomed: !!s.welcomed, introSeen: !!s.introSeen, status: await d.permissions.status(), kinds, ...(d.calendarLinked ? { calendarLink: { linked: d.calendarLinked() } } : {}) })
    firstRunShowing = p.intro || p.steps.length > 0
    return p
  })()))
  ipcMain.handle('onboarding:intro-seen', () => { updateSettings(d.file, { introSeen: true }) })
  ipcMain.handle('onboarding:done', () => { firstRunShowing = false; updateSettings(d.file, { welcomed: true }) })
  // home's Finish setup: what wasn't put away (fake mode, like the first run, only when a test sets the permissions)
  ipcMain.handle('onboarding:nudge', async () => (d.ask ? nudge(await d.permissions.status(), loadSettings(d.file).setupDismissed ?? [], kinds) : []))
  ipcMain.handle('onboarding:dismiss-nudge', async () => {
    updateSettings(d.file, { setupDismissed: missing(await d.permissions.status(), kinds).map((m) => m.kind) })
  })
  ipcMain.handle('onboarding:restore-nudge', () => { updateSettings(d.file, { setupDismissed: [] }) })
  ipcMain.handle('permissions:relaunch', () => d.relaunch())
  ipcMain.handle('permissions:status', () => d.permissions.status())
  ipcMain.handle('permissions:request', (_e, k: unknown) => (isKind(k) ? d.permissions.request(k) : 'unknown'))
  ipcMain.handle('permissions:open', (_e, k: unknown) => { if (isKind(k)) return d.permissions.openSettings(k) })
  const defaultModels = d.defaultModelsDir ?? join(d.file, '..', 'models')
  const read = () => {
    const s = loadSettings(d.file)
    const visible = visibilityOf(s, os)
    const customModelsDir = s.modelsDir?.trim() || undefined
    const markdownBackupDir = s.markdownBackupDir?.trim() || undefined
    return { theme: s.theme ?? 'system', openAtLogin: d.loginOn(s.openAtLogin), showInMenuBar: visible.showInMenuBar, showNextMeeting: s.showNextMeeting !== false, showRecordingPill: visible.showRecordingPill, appVisibility: !visible.showInMenuBar ? 'dock' : visible.showInDock ? 'both' : 'menu-bar', language: isLocale(s.language) ? s.language : '', locale: localeOf(s, systemLocale()), systemLocale: systemLocale(), myName: s.myName?.trim() || d.macName(), macName: d.macName(), accountProfile: s.accountProfile, stopWhenCallEnds: stopsWhenCallEnds(s), recordingReminder: recordingReminderOn(s), preMeetingReminder: preMeetingReminderOn(s), includeRecordingCredit: includesRecordingCredit(s), keepRecordings: s.keepRecordings !== false, cloudAudioUpload: s.cloudAudioUpload === true, jargon: cleanJargon(s.jargon), spoken: spokenSetting(s), summaryLanguage: summaryLanguageSetting(s), transcriptionTiming: transcriptionTimingSetting(s), summaryTiming: summaryTimingSetting(s), modelsDir: customModelsDir ?? defaultModels, ...(customModelsDir ? { customModelsDir } : {}), ...(markdownBackupDir ? { markdownBackupDir } : {}), markdownBackupAudio: s.markdownBackupAudio === true, improvedAsk: s.improvedAsk !== false, speakerDiarization: speakerDiarizationOn(s), dictation: dictationConfigSetting(s, os) }
  }
  ipcMain.handle('settings:get', read)
  ipcMain.handle('settings:pick-models-dir', async () => {
    if (!d.pickFolder) return null
    const picked = await d.pickFolder(read().modelsDir)
    if (!picked) return null
    updateSettings(d.file, { modelsDir: picked })
    return picked
  })
  ipcMain.handle('settings:reset-models-dir', () => {
    updateSettings(d.file, { modelsDir: undefined })
    return defaultModels
  })
  ipcMain.handle('settings:pick-markdown-dir', async () => {
    if (!d.pickFolder) return null
    const picked = await d.pickFolder(read().markdownBackupDir ?? defaultModels)
    if (!picked) return null
    updateSettings(d.file, { markdownBackupDir: picked })
    d.onMarkdownBackup?.(picked)
    return picked
  })
  ipcMain.handle('settings:clear-markdown-dir', () => {
    updateSettings(d.file, { markdownBackupDir: undefined })
    d.onMarkdownBackup?.(undefined)
  })
  ipcMain.handle('settings:open-markdown-dir', () => {
    const dir = read().markdownBackupDir
    if (dir) return d.openFolder?.(dir)
  })
  ipcMain.handle('settings:markdown-backup-audio', (_e, on: unknown) => {
    if (typeof on !== 'boolean') return
    updateSettings(d.file, { markdownBackupAudio: on || undefined })
    if (read().markdownBackupDir) void d.syncMarkdownBackup?.()
  })
  ipcMain.handle('settings:sync-markdown-backup', () => d.syncMarkdownBackup?.())
  ipcMain.handle('settings:improved-ask', (_e, on: unknown) => {
    if (typeof on === 'boolean') updateSettings(d.file, { improvedAsk: on || undefined })
  })
  ipcMain.handle('settings:speaker-diarization', (_e, on: unknown) => {
    if (typeof on === 'boolean') updateSettings(d.file, { speakerDiarization: on ? undefined : false })
  })
  ipcMain.handle('settings:dictation-enabled', (_e, on: unknown) => {
    if (typeof on !== 'boolean') return
    updateSettings(d.file, { dictationEnabled: on || undefined })
    d.onDictationChanged?.()
  })
  ipcMain.handle('settings:dictation-shortcut', (_e, v: unknown) => {
    updateSettings(d.file, { dictationShortcut: normalizeDictationShortcut(v, os) })
    d.onDictationChanged?.()
  })
  ipcMain.handle('settings:dictation-trigger-mode', (_e, v: unknown) => {
    updateSettings(d.file, { dictationTriggerMode: normalizeDictationTriggerMode(v) })
    d.onDictationChanged?.()
  })
  ipcMain.handle('settings:dictation-language', (_e, v: unknown) => {
    updateSettings(d.file, { dictationLanguage: normalizeDictationLanguage(v) })
    d.onDictationChanged?.()
  })
  ipcMain.handle('settings:dictation-voice', (_e, v: unknown) => {
    updateSettings(d.file, { dictationVoice: normalizeDictationVoiceMode(v) })
    d.onDictationChanged?.()
  })
  ipcMain.handle('settings:dictation-mic', (_e, v: unknown) => {
    updateSettings(d.file, { dictationMic: typeof v === 'string' && v.trim() ? v.trim() : undefined })
    d.onDictationChanged?.()
  })
  ipcMain.handle('settings:dictation-paste-mode', (_e, v: unknown) => {
    updateSettings(d.file, { dictationPasteMode: normalizeDictationPasteMode(v) })
    d.onDictationChanged?.()
  })
  ipcMain.handle('settings:dictation-sound', (_e, on: unknown) => {
    if (typeof on !== 'boolean') return
    updateSettings(d.file, { dictationSound: on ? undefined : false })
    d.onDictationChanged?.()
  })
  // what the person is called in meetings (who "You" is when naming voices); blank: the Mac's full name again
  ipcMain.handle('settings:name', (_e, v: unknown) => {
    if (typeof v !== 'string') return
    const name = v.replace(/\s+/g, ' ').trim().slice(0, 80)
    updateSettings(d.file, { myName: name && name !== d.macName() ? name : undefined })
  })
  // the interface language, applied at once: main's menus and notices, and every open window ('' is the Mac's)
  ipcMain.handle('settings:language', (_e, v: unknown) => {
    if (v !== '' && !isLocale(v)) return
    const locale = localeOf(updateSettings(d.file, { language: v || undefined }), systemLocale())
    setLanguage(locale)
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('settings:language', locale)
    return locale
  })
  // '' is the meeting's own language; true: saved
  const setSummaryLanguage = (v: unknown): boolean => {
    if (v !== '' && !isLocale(v)) return false
    updateSettings(d.file, { summaryLanguage: v || undefined })
    return true
  }
  ipcMain.handle('settings:summary-language', (_e, v: unknown) => { setSummaryLanguage(v) })
  ipcMain.handle('settings:theme', (_e, v: unknown) => {
    if (v !== 'light' && v !== 'dark' && v !== 'system') return
    updateSettings(d.file, { theme: v === 'system' ? undefined : v })
    nativeTheme.themeSource = v
  })
  // on is the default, so only off is written down
  ipcMain.handle('settings:auto-stop', (_e, on: unknown) => {
    if (typeof on !== 'boolean') return
    updateSettings(d.file, { stopWhenCallEnds: on ? undefined : false })
  })
  ipcMain.handle('settings:recording-reminder', (_e, on: unknown) => {
    if (typeof on !== 'boolean') return
    updateSettings(d.file, { recordingReminder: on ? undefined : false })
  })
  ipcMain.handle('settings:pre-meeting-reminder', (_e, on: unknown) => {
    if (typeof on !== 'boolean') return
    updateSettings(d.file, { preMeetingReminder: on ? undefined : false })
  })
  ipcMain.handle('settings:recording-credit', (_e, on: unknown) => {
    if (typeof on === 'boolean') updateSettings(d.file, { includeRecordingCredit: on ? undefined : false })
  })
  ipcMain.handle('settings:keep-recordings', (_e, on: unknown) => {
    if (typeof on !== 'boolean') return
    const s = loadSettings(d.file)
    updateSettings(d.file, { keepRecordings: on ? undefined : false,
      recordingsOffAt: on ? undefined : s.keepRecordings === false && s.recordingsOffAt != null ? s.recordingsOffAt : Date.now() })
  })
  ipcMain.handle('settings:cloud-audio-upload', (_e, on: unknown) => {
    if (typeof on !== 'boolean') return
    updateSettings(d.file, { cloudAudioUpload: on ? true : undefined })
  })
  // the whole list each time, cleaned the same way the page cleans it; what was kept comes back
  const setJargon = (v: unknown): string[] => {
    const jargon = cleanJargon(v)
    updateSettings(d.file, { jargon: jargon.length ? jargon : undefined })
    return jargon
  }
  ipcMain.handle('settings:jargon', (_e, v: unknown) => setJargon(v))
  // English only is the default, so only Auto or a specific language is written down; true: saved
  const setSpoken = (v: unknown): boolean => {
    if (!isSpoken(v)) return false
    updateSettings(d.file, { spoken: v === 'en' ? undefined : v })
    d.onSpoken?.(v)
    return true
  }
  ipcMain.handle('settings:spoken', (_e, v: unknown) => { setSpoken(v) })
  ipcMain.handle('settings:transcription-timing', (_e, v: unknown) => {
    if (v === 'during' || v === 'after' || v === 'manual') updateSettings(d.file, { transcriptionTiming: v === 'during' ? undefined : v })
  })
  ipcMain.handle('settings:summary-timing', (_e, v: unknown) => {
    if (v === 'after' || v === 'manual') updateSettings(d.file, { summaryTiming: v === 'after' ? undefined : v })
  })
  ipcMain.handle('settings:menu-bar', (_e, on: unknown) => {
    if (os === 'darwin' || typeof on !== 'boolean') return
    updateSettings(d.file, { showInMenuBar: on ? undefined : false })
    d.setTrayVisible(on)
  })
  ipcMain.handle('settings:next-meeting', (_e, on: unknown) => {
    if (typeof on !== 'boolean') return
    updateSettings(d.file, { showNextMeeting: on ? undefined : false })
    d.setShowNextMeeting(on)
  })
  const setRecordingPill = (on: boolean) => {
    const settings = loadSettings(d.file)
    const visible = visibilityOf({ ...settings, showRecordingPill: on }, os).showRecordingPill
    if ((settings.showRecordingPill !== false) === visible) return
    updateSettings(d.file, { showRecordingPill: visible ? undefined : false })
    d.recordingPillChanged?.(visible)
  }
  ipcMain.handle('settings:recording-pill', (_e, on: unknown) => {
    if (typeof on === 'boolean') setRecordingPill(on)
  })
  ipcMain.handle('settings:visibility', (_e, choice: unknown) => {
    if (os !== 'darwin' || (choice !== 'both' && choice !== 'menu-bar' && choice !== 'dock')) return
    const menuBar = choice !== 'dock', dock = choice !== 'menu-bar'
    // Show the kept entry points before saving or hiding either one.
    if (menuBar) d.setTrayVisible(true)
    if (dock) d.setDockVisible(true)
    updateSettings(d.file, {
      showInMenuBar: menuBar ? undefined : false, showInDock: dock ? undefined : false,
      ...(!menuBar && { showRecordingPill: undefined }),
    })
    if (!menuBar) {
      d.recordingPillChanged?.(true)
      d.setTrayVisible(false)
    }
    if (!dock) d.setDockVisible(false)
  })
  ipcMain.handle('settings:login', (_e, on: unknown) => {
    const yes = on === true
    updateSettings(d.file, { openAtLogin: yes })
    d.setLogin(yes)
  })
  // AI apps (MCP) read and change these the same way Settings does
  return { setRecordingPill, read, setJargon, setSpoken, setSummaryLanguage }
}

