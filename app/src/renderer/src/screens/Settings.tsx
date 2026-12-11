import { AboutCakapp } from '../components/AboutCakapp'
import { AuthSettings } from '../components/AuthSettings'
import { AiSettings } from '../components/AiSettings'
import { DictationSettings } from '../components/DictationSettings'
import { IphoneSettings } from '../components/IphoneSettings'
import { retryToast, toasts } from '../components/TrashToast'
import { LoadingContent } from '../components/LoadingContent'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Copy, Download, ExternalLink, Globe, Lock, Upload, FileText } from '../components/Icons'
import type { Access, AppVisibility, InstalledModelInfo, McpStatus, PermissionKind, PermissionStatus, SetupState, SummaryTiming, Theme, TranscriptionTiming, UpdateStatus } from '../../../shared/types'
import { notesDownloadText, notesUpgradeSize } from '../notesSetup'
import { permissionCopy } from '../permissionCopy'
import { LOCALES, t } from '../../../shared/i18n'
import { onMac, osWords } from '../keys'
import { applyLanguage } from '../i18n'
import { flushOpenNotes } from '../noteAutosave'
import { Jargon } from '../components/Jargon'
import { SpokenSetting } from '../components/SpokenSetting'
import { useScrollMemory } from '../useScrollMemory'
import { appShortcuts } from '../components/Shortcuts'
import { CalendarSettings } from '../components/CalendarSettings'
import { supportedKinds, settingsPage } from '../../../shared/platform'
import { Swap, SwapText } from '../components/Swap'

export function NextMeetingSetting({ visible, on, onChange }: { visible: boolean; on: boolean; onChange(on: boolean): void }) {
  if (!visible) return null
  return <div className="settings-row">
    <div className="settings-row-copy">
      <label htmlFor="settings-next-meeting" className="settings-label">{t('Show the next meeting')}</label>
      <p id="next-meeting-description" className="settings-description">{osWords({
        mac: t('Beside the Cakapp icon in the menu bar.'),
        windows: t('In the tooltip of the Cakapp icon in the notification area.'),
        linux: t('In the tooltip of the Cakapp icon in the tray.'),
      })}</p>
    </div>
    <button id="settings-next-meeting" role="switch" aria-checked={on} aria-describedby="next-meeting-description" onClick={() => onChange(!on)} className="settings-toggle">
      <span className="settings-toggle-knob" />
    </button>
  </div>
}

const THEMES = () => [['system', osWords({ mac: t('Match my Mac'), windows: t('Match Windows'), linux: t('Match my system') })], ['light', t('Light')], ['dark', t('Dark')]] as const
// each computer's own words for starting at login and its icon's place: the menu bar, the notification area, the tray
const loginLabel = () => osWords({ mac: t('Open Cakapp when your Mac starts'), windows: t('Open Cakapp when Windows starts'), linux: t('Open Cakapp when you log in') })
const trayLabel = () => window.cakapp.os === 'win32' ? t('Show Cakapp in the notification area') : t('Show Cakapp in the tray')

const settingsRetried = new EventTarget()

/** Keep the displayed value until main confirms the write. A retry repeats the requested value. */
function useSettingSave(actionId: string, refresh: () => void) {
  const [busy, setBusy] = useState(false)
  const pending = useRef(new Set<string>())
  const mounted = useRef(true)
  // A toast survives navigation. Refresh the mounted panel if a previous instance retries.
  useEffect(() => {
    mounted.current = true
    settingsRetried.addEventListener(actionId, refresh)
    return () => {
      mounted.current = false
      settingsRetried.removeEventListener(actionId, refresh)
    }
  }, [actionId, refresh])
  const save = async (write: () => Promise<void>, retryId = actionId, retry = false) => {
    const id = retryId + '-error'
    if (pending.current.has(id)) return
    pending.current.add(id)
    setBusy(true)
    toasts.close(id)
    try {
      await write()
      if (retry && !mounted.current) settingsRetried.dispatchEvent(new Event(actionId))
    }
    catch { retryToast(id, t("Couldn't save your changes"), retryId, () => save(write, retryId, true)) }
    finally {
      pending.current.delete(id)
      setBusy(pending.current.size > 0)
    }
  }
  return { save, busy }
}

/** Settings, kept small: what Cakapp may use, your name, open at login, stop when the call ends, light or dark, a backup and updates. Nothing technical. */
/** focus: the setting requested by the entry point */
export function Settings({ revision = 0, focus }: { revision?: number; focus?: string }) {
  const [perms, setPerms] = useState<PermissionStatus>()
  const [prefs, setPrefs] = useState<Awaited<ReturnType<typeof window.cakapp.settings.get>>>()
  const [name, setName] = useState('')
  const [generalReady, setGeneralReady] = useState(false)
  const scroll = useScrollMemory<HTMLDivElement>('settings', !!prefs && !!perms)
  useEffect(() => { void window.cakapp.settings.get().then(setPrefs) }, [revision])
  const reload = useCallback(() => { void window.cakapp.permissions.status().then(setPerms) }, [])
  useEffect(() => {
    reload()
    void window.cakapp.settings.get().then((p) => { setPrefs(p); setName(p.myName) })
    // back from System Settings: show what changed there
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])
  const refreshGeneral = useCallback(() => {
    void window.cakapp.settings.get().then(p => { setPrefs(p); setName(p.myName) })
  }, [])
  const general = useSettingSave('settings-save-retry', refreshGeneral)
  const theme = (v: Theme) => general.save(async () => {
    await window.cakapp.settings.setTheme(v)
    setPrefs(p => p && { ...p, theme: v })
  }, 'settings-theme-retry')
  /** saved when they leave the field or press Return; blank goes back to the Mac's name */
  const saveName = () => {
    if (!prefs) return
    const clean = name.replace(/\s+/g, ' ').trim()
    const next = clean || prefs.macName
    if (next === prefs.myName) { setName(next); return }
    void general.save(async () => {
      await window.cakapp.settings.setName(clean)
      setName(next); setPrefs(p => p && { ...p, myName: next })
    }, 'settings-name-retry')
  }
  const login = () => {
    if (!prefs) return
    const on = !prefs.openAtLogin
    void general.save(async () => { await window.cakapp.settings.setOpenAtLogin(on); setPrefs(p => p && { ...p, openAtLogin: on }) }, 'settings-login-retry')
  }
  const autoStop = () => {
    if (!prefs) return
    const on = !prefs.stopWhenCallEnds
    void general.save(async () => { await window.cakapp.settings.setStopWhenCallEnds(on); setPrefs(p => p && { ...p, stopWhenCallEnds: on }) }, 'settings-auto-stop-retry')
  }
  const menuBar = async () => {
    if (!prefs) return
    await window.cakapp.settings.setShowInMenuBar(!prefs.showInMenuBar)
    setPrefs(await window.cakapp.settings.get())
  }
  const recordingPill = () => {
    if ((onMac() && !prefs?.showInMenuBar) || general.busy) return
    const on = !prefs?.showRecordingPill
    void general.save(async () => {
      await window.cakapp.settings.setShowRecordingPill(on)
      setPrefs(await window.cakapp.settings.get())
    }, 'recording-pill-retry')
  }
  const visibility = async (choice: AppVisibility) => {
    await window.cakapp.settings.setAppVisibility(choice)
    setPrefs(await window.cakapp.settings.get())
  }

  return (
    <div data-testid="settings" className="settings-screen">
      <div className="settings-titlebar-space" />
      <div className="settings-scroll" ref={scroll}>
        <div className="settings-content">
          <h1 data-testid="settings-heading" className="settings-heading">{t('Settings')}</h1>

          <AuthSettings />

          <AiSettings />

          <DictationSettings
            config={prefs?.dictation}
            disabled={!prefs || general.busy}
            onPatch={(patch) =>
              setPrefs((p) => (p ? { ...p, dictation: { ...p.dictation, ...patch } } : p))
            }
          />

          <h2 className="settings-section-heading">{t('General')}</h2>
          <div className="settings-group"><LoadingContent pending={!prefs} testId="settings-loading" onReady={() => setGeneralReady(true)}>
            <div className="settings-row">
              <label htmlFor="settings-theme" className="settings-label settings-row-copy">{t('Appearance')}</label>
              <span className="settings-select-wrap">
                <select id="settings-theme" data-testid="settings-theme" value={prefs?.theme ?? 'system'} disabled={!prefs || general.busy}
                  onChange={(e) => theme(e.target.value as Theme)} className="settings-select">
                  {THEMES().map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </span>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="settings-name" className="settings-label">{t('Your name')}</label>
                <p className="settings-description">{t('Cakapp uses your name to identify you in calls.')}</p>
              </div>
              <input id="settings-name" data-testid="settings-name" disabled={general.busy} value={name} maxLength={80} autoComplete="name" spellCheck={false}
                onChange={(e) => setName(e.target.value)} onBlur={saveName} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                className="settings-name-field" />
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <p className="settings-label">{loginLabel()}</p>
                <p className="settings-description">{t('It runs in the background, ready for your first call.')}</p>
              </div>
              <button data-testid="login-toggle" disabled={!prefs || general.busy} role="switch" aria-checked={!!prefs?.openAtLogin} aria-label={loginLabel()} onClick={login}
                className="settings-toggle">
                <span className="settings-toggle-knob" />
              </button>
            </div>
            {onMac() ? <div className="settings-row">
              <label htmlFor="settings-visibility" className="settings-label settings-row-copy truncate">{t('Show Cakapp in')}</label>
              <span className="settings-select-wrap">
                <select id="settings-visibility" data-testid="settings-visibility" value={prefs?.appVisibility ?? 'both'} disabled={!prefs}
                  onChange={(e) => void visibility(e.target.value as AppVisibility)} className="settings-select">
                  <option value="both">{t('Menu bar and Dock')}</option>
                  <option value="menu-bar">{t('Menu bar only')}</option>
                  <option value="dock">{t('Dock only')}</option>
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </span>
            </div> : <div className="settings-row">
              <p className="settings-label settings-row-copy truncate">{trayLabel()}</p>
              <button data-testid="menu-bar-toggle" role="switch" aria-checked={!!prefs?.showInMenuBar} aria-label={trayLabel()} onClick={menuBar}
                className="settings-toggle"><span className="settings-toggle-knob" /></button>
            </div>}
            <NextMeetingSetting visible={!!prefs?.showInMenuBar} on={prefs?.showNextMeeting ?? true} onChange={async on => {
              await window.cakapp.settings.setShowNextMeeting(on)
              setPrefs(p => p && { ...p, showNextMeeting: on })
            }} />
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="recording-pill-toggle" className="settings-label">{t('Show floating recording pill')}</label>
                <p id="recording-pill-description" className="settings-description">{onMac() && prefs?.showInMenuBar === false
                  ? t('Show Cakapp in the menu bar to hide the pill.')
                  : t('Appears while you record with Cakapp in the background.')}</p>
              </div>
              <button id="recording-pill-toggle" data-testid="recording-pill-toggle" role="switch" disabled={general.busy} aria-checked={prefs?.showRecordingPill ?? true}
                aria-disabled={onMac() && !prefs?.showInMenuBar} aria-describedby="recording-pill-description"
                className="settings-toggle" onClick={recordingPill}><span className="settings-toggle-knob" /></button>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="settings-transcription-timing" className="settings-label">{t('Transcription timing')}</label>
                <p className="settings-description">{t('Choose when meetings are turned into a transcript.')}</p>
              </div>
              <span className="settings-select-wrap">
                <select id="settings-transcription-timing" data-testid="settings-transcription-timing" value={prefs?.transcriptionTiming ?? 'during'} disabled={!prefs || general.busy}
                  onChange={(e) => {
                    const v = e.target.value as TranscriptionTiming
                    void general.save(async () => {
                      await window.cakapp.settings.setTranscriptionTiming(v)
                      setPrefs(p => p && { ...p, transcriptionTiming: v })
                    }, 'settings-transcription-timing-retry')
                  }} className="settings-select">
                  <option value="during">{t('During call')}</option>
                  <option value="after">{t('After call')}</option>
                  <option value="manual">{t('Only when asked')}</option>
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </span>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="settings-summary-timing" className="settings-label">{t('Summary timing')}</label>
                <p className="settings-description">{t('Choose when AI meeting notes are written.')}</p>
              </div>
              <span className="settings-select-wrap">
                <select id="settings-summary-timing" data-testid="settings-summary-timing" value={prefs?.summaryTiming ?? 'after'} disabled={!prefs || general.busy}
                  onChange={(e) => {
                    const v = e.target.value as SummaryTiming
                    void general.save(async () => {
                      await window.cakapp.settings.setSummaryTiming(v)
                      setPrefs(p => p && { ...p, summaryTiming: v })
                    }, 'settings-summary-timing-retry')
                  }} className="settings-select">
                  <option value="after">{t('After call')}</option>
                  <option value="manual">{t('Only when asked')}</option>
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </span>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <p className="settings-label">{t('Stop recording when the call ends')}</p>
                <p className="settings-description">{t('Automatically end the recording a few seconds after you hang up.')}</p>
              </div>
              <button data-testid="autostop-toggle" disabled={!prefs || general.busy} role="switch" aria-checked={!!prefs?.stopWhenCallEnds} aria-label={t('Stop recording when the call ends')} onClick={autoStop}
                className="settings-toggle">
                <span className="settings-toggle-knob" />
              </button>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <p className="settings-label">{t('Recording reminder')}</p>
                <p className="settings-description">{t('Show a brief reminder when recording starts.')}</p>
              </div>
              <button data-testid="recording-reminder-toggle" disabled={!prefs || general.busy} role="switch" aria-checked={!!prefs?.recordingReminder} aria-label={t('Recording reminder')}
                onClick={() => { if (!prefs) return; const on = !prefs.recordingReminder; void general.save(async () => { await window.cakapp.settings.setRecordingReminder(on); setPrefs(p => p && { ...p, recordingReminder: on }) }, 'recording-reminder-retry') }}
                className="settings-toggle"><span className="settings-toggle-knob" /></button>
            </div>
            {window.cakapp.capabilities.calendar && <div className="settings-row">
              <div className="settings-row-copy">
                <p className="settings-label">{t('Pre-meeting reminder')}</p>
                <p className="settings-description">{t('Show a countdown card before a calendar meeting starts.')}</p>
              </div>
              <button data-testid="pre-meeting-reminder-toggle" disabled={!prefs || general.busy} role="switch" aria-checked={prefs?.preMeetingReminder ?? true} aria-label={t('Pre-meeting reminder')}
                onClick={() => { if (!prefs) return; const on = !(prefs.preMeetingReminder ?? true); void general.save(async () => { await window.cakapp.settings.setPreMeetingReminder(on); setPrefs(p => p && { ...p, preMeetingReminder: on }) }, 'pre-meeting-reminder-retry') }}
                className="settings-toggle"><span className="settings-toggle-knob" /></button>
            </div>}

            <RecordingSetting reveal={focus === 'recordings' && generalReady && !!perms} on={prefs?.keepRecordings ?? true} disabled={!prefs} onChange={async on => {
              await window.cakapp.settings.setKeepRecordings(on)
              setPrefs(p => p && { ...p, keepRecordings: on })
            }} />
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="cloud-audio-upload" className="settings-label">Simpan rekaman audio ke Cloud Storage</label>
                <p id="cloud-audio-upload-description" className="settings-description">Opsional (default nonaktif). Jika aktif, file audio rapat (maks. 25 MB) disinkronkan ke web portal untuk pemutaran lintas perangkat.</p>
              </div>
              <button id="cloud-audio-upload" data-testid="cloud-audio-upload-toggle" role="switch" aria-checked={prefs?.cloudAudioUpload ?? false} aria-describedby="cloud-audio-upload-description"
                disabled={!prefs || general.busy} className="settings-toggle" onClick={() => {
                  if (!prefs) return
                  const on = !prefs.cloudAudioUpload
                  void general.save(async () => {
                    await window.cakapp.settings.setCloudAudioUpload(on)
                    setPrefs(p => p && { ...p, cloudAudioUpload: on })
                  }, 'cloud-audio-upload-retry')
                }}><span className="settings-toggle-knob" /></button>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="recording-credit" className="settings-label">{t('Add “{credit}”', { credit: t('Recorded with {app}', { app: 'Cakapp' }) })}</label>
                <p id="recording-credit-description" className="settings-description">{t('On copied summaries and saved Markdown files.')}</p>
              </div>
              <button id="recording-credit" role="switch" aria-checked={prefs?.includeRecordingCredit ?? true} aria-describedby="recording-credit-description"
                disabled={!prefs || general.busy} className="settings-toggle" onClick={() => {
                  if (!prefs) return
                  const on = !prefs.includeRecordingCredit
                  void general.save(async () => {
                    await window.cakapp.settings.setIncludeRecordingCredit(on)
                    setPrefs(p => p && { ...p, includeRecordingCredit: on })
                  }, 'recording-credit-retry')
                }}><span className="settings-toggle-knob" /></button>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="improved-ask" className="settings-label">{t('Step-by-step Ask search')}</label>
                <p id="improved-ask-description" className="settings-description">{t('Step-by-step search with visible progress, plus Copy and Regenerate.')}</p>
              </div>
              <button id="improved-ask" data-testid="improved-ask-toggle" role="switch" aria-checked={prefs?.improvedAsk ?? true} aria-describedby="improved-ask-description"
                disabled={!prefs || general.busy} className="settings-toggle" onClick={() => {
                  if (!prefs) return
                  const on = !prefs.improvedAsk
                  void general.save(async () => {
                    await window.cakapp.settings.setImprovedAsk(on)
                    setPrefs(p => p && { ...p, improvedAsk: on })
                  }, 'improved-ask-retry')
                }}><span className="settings-toggle-knob" /></button>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="speaker-diarization" className="settings-label">{t('Identify speakers by voice (beta)')}</label>
                <p id="speaker-diarization-description" className="settings-description">{t('Labels remote speakers as Speaker 1, Speaker 2, etc. after a meeting when the call app does not provide names.')}</p>
              </div>
              <button id="speaker-diarization" data-testid="speaker-diarization-toggle" role="switch" aria-checked={prefs?.speakerDiarization ?? true} aria-describedby="speaker-diarization-description"
                disabled={!prefs || general.busy} className="settings-toggle" onClick={() => {
                  if (!prefs) return
                  const on = !(prefs.speakerDiarization ?? true)
                  void general.save(async () => {
                    await window.cakapp.settings.setSpeakerDiarization(on)
                    setPrefs(p => p && { ...p, speakerDiarization: on })
                  }, 'speaker-diarization-retry')
                }}><span className="settings-toggle-knob" /></button>
            </div>
            <NotesModel reveal={focus === 'notes-model'} />
            <DownloadedModelsList revision={prefs?.modelsDir} />
            <div className="settings-row">
              <div className="settings-copy">
                <label htmlFor="models-dir-pick" className="settings-label">{t('AI model storage')}</label>
                <p id="models-dir-description" className="settings-description break-all">{prefs?.modelsDir ?? '…'}</p>
              </div>
              <div className="flex items-center gap-2">
                {prefs?.customModelsDir && <button type="button" data-testid="models-dir-reset" disabled={general.busy} className="workspace-button settings-action" onClick={() => {
                  void general.save(async () => { const next = await window.cakapp.settings.resetModelsDir(); setPrefs(p => p && { ...p, modelsDir: next, customModelsDir: undefined }) }, 'settings-models-dir-reset')
                }}>{t('Default')}</button>}
                <button id="models-dir-pick" type="button" data-testid="models-dir-pick" aria-describedby="models-dir-description" disabled={!prefs || general.busy} className="workspace-button settings-action" onClick={() => {
                  void general.save(async () => { const next = await window.cakapp.settings.pickModelsDir(); if (next) setPrefs(p => p && { ...p, modelsDir: next, customModelsDir: next }) }, 'settings-models-dir-pick')
                }}>{t('Choose folder')}</button>
              </div>
            </div>
          </LoadingContent></div>

          <h2 className="settings-section-heading">{t('What Cakapp can use')}</h2>
          <LoadingContent pending={!perms}><ul className="settings-group">
            {supportedKinds(window.cakapp.capabilities).map((k) => <PermissionRow key={k} kind={k} status={perms?.[k]} onAsk={() => void window.cakapp.permissions.request(k).then(reload)} />)}
          </ul></LoadingContent>

          {window.cakapp.capabilities.calendar && <CalendarSettings connect={focus === 'calendar'} />}

          <h2 className="settings-section-heading">{t('Language')}</h2>
          <div data-testid="settings-language" className="settings-group">
            <AppLanguage />
            <SummaryLanguage />
            <SpokenSetting />
            <Jargon />
          </div>

          <Backup
            revealImport={focus === 'import'}
            markdownBackupDir={prefs?.markdownBackupDir}
            markdownBackupAudio={prefs?.markdownBackupAudio ?? false}
            onMarkdownBackupChange={(dir) => setPrefs((p) => (p ? { ...p, markdownBackupDir: dir } : p))}
            onMarkdownBackupAudioChange={(on) => setPrefs((p) => (p ? { ...p, markdownBackupAudio: on } : p))}
            onImported={() => { void window.cakapp.settings.get().then(setPrefs) }}
          />

          <AiApps />

          <IphoneSettings />

          <Updates />
          <AboutCakapp />

          <h2 className="settings-section-heading">{t('Keyboard shortcuts')}</h2>
          <dl data-testid="settings-shortcuts" className="settings-group settings-shortcuts">
            {appShortcuts().map(([label, keys]) =>
              <div className="settings-row" key={keys}><dt>{label}</dt><dd><kbd>{keys}</kbd></dd></div>)}
          </dl>

          <p className="settings-privacy"><Lock size={12} aria-hidden="true" />{t('Cakapp stores your meetings, notes and audio on this computer.')}</p>
        </div>
      </div>
    </div>
  )
}

function formatModelSize(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`
}

function DownloadedModelsList({ revision }: { revision?: string }) {
  const [models, setModels] = useState<InstalledModelInfo[]>([])
  useEffect(() => {
    void window.cakapp.setup.models?.().then(setModels).catch(() => {})
    return window.cakapp.setup.onState(() => {
      void window.cakapp.setup.models?.().then(setModels).catch(() => {})
    })
  }, [revision])
  if (!models.length) return null
  const kindLabel: Record<InstalledModelInfo['kind'], string> = {
    asr: t('Speech'),
    llm: t('Notes'),
    embed: t('Search'),
  }
  return <div className="settings-row" data-testid="downloaded-models-row">
    <div className="settings-row-copy w-full">
      <p className="settings-label">{t('Downloaded models')}</p>
      <ul className="mt-2 flex flex-col gap-1.5 text-xs">
        {models.map((m) => (
          <li key={m.path} data-testid="downloaded-model-item" className="flex items-center justify-between gap-2 rounded-md border border-line bg-bg px-2.5 py-1.5">
            <span className="min-w-0 truncate font-medium text-ink" title={m.path}>{m.name}</span>
            <span className="flex shrink-0 items-center gap-2 text-muted">
              <span>{kindLabel[m.kind]}</span>
              <span>{formatModelSize(m.bytes)}</span>
              {m.inUse && <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">{t('In use')}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  </div>
}

function NotesModel({ reveal = false }: { reveal?: boolean }) {
  const [setup, setSetup] = useState<SetupState>()
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => { if (reveal && setup?.notesUpgradeBytes) row.current?.scrollIntoView({ block: 'center', behavior: 'instant' }) }, [reveal, setup?.notesUpgradeBytes])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = false, active = true
    const off = window.cakapp.setup.onState(state => { current = true; setSetup(state) })
    void window.cakapp.setup.state().then(state => { if (active && !current) setSetup(state) })
    return () => { active = false; off() }
  }, [])
  if (!setup?.notesUpgradeBytes) return null
  const downloading = setup.notesUpgradePending || setup.notesUpgradeDownloading
  const act = async () => {
    setBusy(true); setFailed(false)
    try {
      if (setup.notesUpgradeInstalled) await window.cakapp.setup.removeUpgrade()
      else if (downloading) await window.cakapp.setup.skipUpgrade()
      else await window.cakapp.setup.downloadUpgrade()
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return <div ref={row} className={`settings-row${reveal ? ' settings-reveal' : ''}`} data-testid="settings-notes-model">
    <div className="settings-row-copy">
      <p className="settings-label">{t('Better notes model')}</p>
      <p className="settings-description">{setup.notesRestoreFraction !== undefined
        ? t('Getting the smaller model · {progress}', { progress: notesDownloadText(setup).detail })
        : downloading ? notesDownloadText(setup).detail : setup.notesUpgradeInstalled
        ? t('Removing this model restores the smaller one.')
        : t("More detailed, accurate notes. Replaces the current model, so you don't keep both.")}</p>
      {setup.notesRestoreFraction !== undefined && <p className="settings-description">{t('The larger model keeps running summaries and Ask until then, and is removed after.')}</p>}
      {setup.notesUpgradeError && <p className="settings-description">{setup.notesUpgradeError}</p>}
      {failed && <p role="alert" className="settings-description">{t("Cakapp couldn't change the notes model.")}</p>}
    </div>
    <button data-testid="settings-notes-model-action" className="workspace-button settings-action" aria-busy={busy || setup.notesUpgradeChanging} disabled={busy || setup.notesUpgradeChanging} onClick={() => void act()}>
      {setup.notesUpgradeInstalled ? (busy || setup.notesUpgradeChanging ? t('Removing…') : t('Remove')) : downloading ? t('Skip') : t('Download ({size} GB)', { size: notesUpgradeSize(setup.notesUpgradeBytes) })}
    </button>
  </div>
}

/** Settings → Language: the interface's language, the Mac's unless one is picked. It changes at once, in every window */
function AppLanguage() {
  const [s, setS] = useState<{ language: string; systemLocale: string }>()
  useEffect(() => { void window.cakapp.settings.get().then(setS) }, [])
  const pick = (language: string) => {
    setS((p) => p && { ...p, language })
    void window.cakapp.settings.setLanguage(language).then(applyLanguage)
  }
  const system = LOCALES.find((l) => l.id === s?.systemLocale)?.name ?? 'English'
  return (
    <LoadingContent pending={!s} testId="language-loading"><div className="settings-row">
      <span className="settings-permission-icon"><Globe size={17} aria-hidden="true" /></span>
      <div className="settings-row-copy">
        <label htmlFor="settings-app-language" className="settings-label">{t('App language')}</label>
        <p className="settings-description">{t("This changes the language of Cakapp's menus and buttons.")}</p>
      </div>
      <span className="settings-select-wrap">
      <select id="settings-app-language" data-testid="settings-app-language" value={s?.language ?? ''} disabled={!s} onChange={(e) => pick(e.target.value)} className="settings-select">
        <option value="">{t('System language ({name})', { name: system })}</option>
        {/* each in its own name, so anyone can find theirs */}
        {LOCALES.map((l) => <option key={l.id} value={l.id} lang={l.id}>{l.name}</option>)}
      </select>
      <ChevronDown size={14} aria-hidden="true" />
      </span>
    </div></LoadingContent>
  )
}

function SummaryLanguage() {
  const [language, setLanguage] = useState<string>()
  useEffect(() => { void window.cakapp.settings.get().then((s) => setLanguage(s.summaryLanguage)) }, [])
  const pick = (value: string) => {
    setLanguage(value)
    void window.cakapp.settings.setSummaryLanguage(value)
  }
  return (
    <LoadingContent pending={language === undefined}><div className="settings-row">
      <span className="settings-permission-icon"><FileText size={17} aria-hidden="true" /></span>
      <div className="settings-row-copy">
        <label htmlFor="settings-summary-language" className="settings-label">{t('Summary language')}</label>
        <p id="settings-summary-language-description" className="settings-description">{t('Used for new summaries and when you write them again.')}</p>
      </div>
      <span className="settings-select-wrap">
        <select id="settings-summary-language" data-testid="settings-summary-language" aria-describedby="settings-summary-language-description" value={language ?? ''} disabled={language === undefined} onChange={(e) => pick(e.target.value)} className="settings-select">
          <option value="">{t('Same as the meeting')}</option>
          {LOCALES.map((l) => <option key={l.id} value={l.id} lang={l.id}>{l.name}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </span>
    </div></LoadingContent>
  )
}

export function PermissionRow({ kind, status, onAsk }: { kind: PermissionKind; status?: Access; onAsk(): void }) {
  const c = permissionCopy(kind)
  const Icon = c.icon
  const ask = status === 'unknown' && kind !== 'accessibility'
  const turnOn = ask || status === 'denied' && kind !== 'accessibility' && kind !== 'notifications'
  const granted = status === 'granted'
  return (
    <li data-testid="permission-row" data-kind={kind} data-status={status ?? ''} className="settings-row">
      <span className="settings-permission-icon"><Icon size={17} aria-hidden="true" /></span>
      <div className="settings-row-copy">
        <p className="settings-permission-label">
          {c.name}
          {status && !(status === 'unknown' && turnOn) && <span data-testid="permission-status" className="settings-permission-status">
            {status === 'granted' ? t('On') : status === 'denied' ? t('Off') : status === 'unknown' ? t('Not set up')
              : status === 'asked' ? t('Check in Settings') : t('Managed by your organization')}
          </span>}
        </p>
        <p className="settings-description">{c.reason}</p>
      </div>
      {status !== 'restricted' && (ask || settingsPage(globalThis.window?.cakapp?.os ?? 'darwin', kind)) ? (
        <button data-testid={ask ? 'permission-ask' : 'permission-open'} onClick={ask ? onAsk : () => void window.cakapp.permissions.open(kind)}
          className={`workspace-button settings-action${granted ? '' : ' primary'}`}>
          <span>{!status || granted ? t('Manage') : turnOn ? t('Turn on') : osWords({ mac: t('Open System Settings'), other: t('Open Settings') })}</span>
          {!ask && <ExternalLink size={13} aria-hidden="true" className="shrink-0 rtl:-scale-x-100" />}
        </button>
      ) : null}
    </li>
  )
}

type Said = { kind: 'exported'; count: number } | { kind: 'imported'; added: number; skipped: number } | { kind: 'error'; text: string; meetingId?: string }

/** every meeting to one file, and back: for a new Mac or after reinstalling */
function Backup({ revealImport, markdownBackupDir, markdownBackupAudio, onMarkdownBackupChange, onMarkdownBackupAudioChange, onImported }: { revealImport?: boolean; markdownBackupDir?: string; markdownBackupAudio: boolean; onMarkdownBackupChange(dir?: string): void; onMarkdownBackupAudioChange(on: boolean): void; onImported(): void }) {
  const [recording, setRecording] = useState(false)
  const [busy, setBusy] = useState<'export' | 'import' | 'sync' | 'granola' | null>(null)
  const [said, setSaid] = useState<Said | null>(null)
  const [granolaToken, setGranolaToken] = useState('')
  const importSectionRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (revealImport) importSectionRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, [revealImport])
  useEffect(() => {
    const check = () => void window.cakapp.backup.status().then((s) => setRecording(s.recording))
    check()
    return window.cakapp.meetings.onChange(check)
  }, [])
  const exportAll = async () => {
    setBusy('export'); setSaid(null)
    // A failed navigation handoff may still be retained by the renderer rather than main.
    if (!await flushOpenNotes().catch(() => false)) {
      setBusy(null); setSaid({ kind: 'error', text: t("Couldn't save your latest changes. Return to your note and try again.") }); return
    }
    const r = await window.cakapp.backup.export().catch(() => ({ ok: false, error: 'failed' } as const)).finally(() => setBusy(null))
    if (r.ok) setSaid({ kind: 'exported', count: r.meetings })
    else if (r.error === 'failed') setSaid({ kind: 'error', text: t("Couldn't save the backup. Try again, or pick another place.") })
    else if (r.error === 'unsaved') setSaid({ kind: 'error', text: t("Save your latest note changes before exporting a backup."), meetingId: r.meetingId })
  }
  const importAll = async () => {
    setBusy('import'); setSaid(null)
    const r = await window.cakapp.backup.import().catch(() => ({ ok: false, error: 'failed' } as const)).finally(() => setBusy(null))
    if (r.ok) { onImported(); setSaid({ kind: 'imported', added: r.added, skipped: r.skipped }); return }
    const text = {
      cancelled: '', recording: t('You can import once the recording stops.'),
      newer: t('This backup is from a newer Cakapp. Update Cakapp, then try again.'),
      invalid: t("That file isn't a Cakapp backup."),
      failed: t("Couldn't import that backup. Try again."),
    }[r.error]
    if (text) setSaid({ kind: 'error', text })
  }
  const importGranolaFolder = async () => {
    setBusy('granola'); setSaid(null)
    const r = await window.cakapp.backup.importGranolaFolder().catch(() => ({ ok: false, error: 'failed' } as const)).finally(() => setBusy(null))
    if (r.ok) { onImported(); setSaid({ kind: 'imported', added: r.added, skipped: r.skipped }); return }
    const text = {
      cancelled: '',
      recording: t('You can import once the recording stops.'),
      empty: t('No Granola meetings were found in that folder.'),
      failed: t('Could not import from Granola folder.'),
    }[r.error]
    if (text) setSaid({ kind: 'error', text })
  }
  const importGranolaConnect = async () => {
    if (!granolaToken.trim()) return
    setBusy('granola'); setSaid(null)
    const r = await window.cakapp.backup.importGranolaConnect(granolaToken.trim()).catch(() => ({ ok: false, error: 'failed', message: undefined } as const)).finally(() => setBusy(null))
    if (r.ok) { setGranolaToken(''); onImported(); setSaid({ kind: 'imported', added: r.added, skipped: r.skipped }); return }
    setSaid({ kind: 'error', text: ('message' in r && r.message) || t('Could not connect to Granola.') })
  }
  const pill = 'workspace-button'
  return (
    <>
      <h2 className="settings-section-heading">{t('Storage & backup')}</h2>
      <div data-testid="backup" className="settings-group settings-backup">
        <p className="settings-description">{t('You can back up meetings, notes, transcripts and saved audio in one file.')}</p>
        <div className="settings-backup-actions">
          <button data-testid="backup-export" disabled={!!busy} onClick={() => void exportAll()} className={pill}>
            <Download size={14} aria-hidden="true" className="text-muted" />{busy === 'export' ? t('Exporting…') : t('Export backup')}
          </button>
          <button data-testid="backup-import" disabled={!!busy || recording} onClick={() => void importAll()} className={pill}>
            <Upload size={14} aria-hidden="true" className="text-muted" />{busy === 'import' ? t('Importing…') : t('Import notes')}
          </button>
          {recording && <span data-testid="backup-wait" className="settings-description">{t('You can import once the recording stops.')}</span>}
        </div>
        <div aria-live="polite">
          {said && (
            <p data-testid="backup-said" data-kind={said.kind} className={`settings-backup-status ${said.kind === 'error' ? 'text-danger' : 'text-ink'}`}>
              {said.kind === 'exported' && <>
                <span className="flex items-center gap-1.5"><Check size={14} aria-hidden="true" className="text-muted" />{t('Exported {count} meetings', { count: said.count })}</span>
                <button data-testid="backup-show" onClick={() => window.cakapp.backup.show()} className="ghost-btn">{osWords({ mac: t('Show in Finder'), windows: t('Show in File Explorer'), linux: t('Show in Files') })}</button>
              </>}
              {said.kind === 'imported' && <span className="flex items-center gap-1.5"><Check size={14} aria-hidden="true" className="text-muted" />
                {said.added ? t('Added {count} meetings.', { count: said.added }) : t('Nothing new in this backup.')}
                {said.skipped > 0 && ' ' + t('{count} were already here.', { count: said.skipped })}</span>}
              {said.kind === 'error' && <>{said.text}{said.meetingId && <button data-testid="backup-open-note" className="ghost-btn" onClick={() => window.cakapp.nav.go(`/note/${said.meetingId}`)}>{t('Open note')}</button>}</>}
            </p>
          )}
        </div>
        <div ref={importSectionRef} data-testid="settings-import" className={`settings-row mt-2 pt-2 border-t border-line${revealImport ? ' settings-reveal' : ''}`}>
          <div className="settings-row-copy space-y-2">
            <p className="settings-label">{t('Import from Granola')}</p>
            <p className="settings-description">{t('Bring in your Granola export folder or connect your Granola account for full history, attendees, transcripts, and notes-only meetings.')}</p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button type="button" data-testid="granola-folder-import" disabled={!!busy || recording} onClick={() => void importGranolaFolder()} className={pill}>
                <Upload size={14} aria-hidden="true" className="text-muted" />{busy === 'granola' ? t('Importing…') : t('Choose Granola folder')}
              </button>
              <input
                type="password"
                data-testid="granola-connect-token"
                value={granolaToken}
                disabled={!!busy || recording}
                onChange={(e) => setGranolaToken(e.target.value)}
                placeholder={t('Granola API token…')}
                className="settings-name-field min-w-[200px]"
              />
              <button type="button" data-testid="granola-connect-submit" disabled={!!busy || recording || !granolaToken.trim()} onClick={() => void importGranolaConnect()} className="workspace-button primary">
                {t('Connect')}
              </button>
            </div>
          </div>
        </div>
        <div className="settings-row mt-2 pt-2 border-t border-line">
          <div className="settings-row-copy">
            <label htmlFor="markdown-backup-pick" className="settings-label">{t('Auto-save Markdown folder')}</label>
            <p id="markdown-backup-desc" className="settings-description break-all">
              {markdownBackupDir || t('Save an updated Markdown copy of each meeting (Obsidian, Dropbox, Google Drive).')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {markdownBackupDir && (
              <>
                <button type="button" data-testid="markdown-backup-open" disabled={!!busy} className="workspace-button settings-action"
                  onClick={() => { void window.cakapp.settings.openMarkdownBackupDir() }}>
                  {t('Open folder')}
                </button>
                <button type="button" data-testid="markdown-backup-clear" disabled={!!busy} className="workspace-button settings-action"
                  onClick={() => { void window.cakapp.settings.clearMarkdownBackupDir().then(() => onMarkdownBackupChange(undefined)) }}>
                  {t('Turn off')}
                </button>
              </>
            )}
            <button id="markdown-backup-pick" type="button" data-testid="markdown-backup-pick" aria-describedby="markdown-backup-desc" disabled={!!busy} className="workspace-button settings-action"
              onClick={() => { void window.cakapp.settings.pickMarkdownBackupDir().then((dir) => { if (dir) onMarkdownBackupChange(dir) }) }}>
              {markdownBackupDir ? t('Change') : t('Choose folder')}
            </button>
          </div>
        </div>
        {markdownBackupDir && (
          <>
            <div className="settings-row">
              <div className="settings-row-copy">
                <p className="settings-label">{t('Save existing meetings')}</p>
                <p className="settings-description">{t('Write Markdown copies for meetings recorded before turning this on.')}</p>
              </div>
              <button type="button" data-testid="markdown-backup-sync" disabled={!!busy} className="workspace-button settings-action"
                onClick={() => { setBusy('sync'); void window.cakapp.settings.syncMarkdownBackup().finally(() => setBusy(null)) }}>
                {busy === 'sync' ? t('Saving…') : t('Save existing meetings')}
              </button>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="markdown-backup-audio" className="settings-label">{t('Save audio recordings to backup folder')}</label>
                <p id="markdown-backup-audio-desc" className="settings-description">{t('Copy meeting audio into the backup folder and link it in each Markdown note.')}</p>
              </div>
              <button id="markdown-backup-audio" data-testid="markdown-backup-audio-toggle" role="switch" aria-checked={markdownBackupAudio} aria-describedby="markdown-backup-audio-desc"
                disabled={!!busy} className="settings-toggle" onClick={() => {
                  const next = !markdownBackupAudio
                  onMarkdownBackupAudioChange(next)
                  void window.cakapp.settings.setMarkdownBackupAudio(next)
                }}><span className="settings-toggle-knob" /></button>
            </div>
          </>
        )}
      </div>
    </>
  )
}

/** AI apps on this Mac using meetings through MCP: reading off until turned on, changes off until turned on too, with what that means */
function AiApps() {
  const [status, setStatus] = useState<McpStatus>()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    void window.cakapp.mcp.status().then(setStatus)
    return window.cakapp.mcp.onClients((clients) => setStatus((s) => s && { ...s, clients }))
  }, [])
  const change = useSettingSave('ai-apps-retry', useCallback(() => { void window.cakapp.mcp.status().then(setStatus) }, []))
  const toggle = () => status && change.save(async () => { setStatus(await window.cakapp.mcp.set(!status.enabled)) })
  const toggleChanges = () => status && change.save(async () => { setStatus(await window.cakapp.mcp.setChanges(!status.changes)) })
  const copy = () => { if (status) void navigator.clipboard.writeText(status.command).then(() => setCopied(true)) }
  const on = !!status?.enabled
  return (
    <>
      <h2 className="settings-section-heading">{t('AI apps')}</h2>
      <LoadingContent pending={!status} testId="ai-apps-loading"><div data-testid="ai-apps" className="settings-group">
        <div className="settings-row">
          <div className="settings-row-copy">
            <p className="settings-label">{t('Let AI apps read your meetings')}</p>
            <p className="settings-description">{osWords({ mac: t('Apps on this Mac can read your meetings, notes, transcripts and recordings. If an app uses an online AI, what it reads goes to that AI.'), other: t('Apps on this computer can read your meetings, notes, transcripts and recordings. If an app uses an online AI, what it reads goes to that AI.') })}</p>
          </div>
          <button data-testid="ai-apps-toggle" disabled={change.busy} role="switch" aria-checked={on} aria-label={t('Let AI apps read your meetings')} onClick={toggle} className="settings-toggle">
            <span className="settings-toggle-knob" />
          </button>
        </div>

        {on && status &&
          <div className="settings-row">
            <div className="settings-row-copy">
              <p className="settings-label">{t('Let AI apps make changes')}</p>
              <p className="settings-description">{t('They can file and rename meetings, edit notes, start and stop recording, and bring in meetings from other notes apps. Nothing is deleted for good: removed meetings go to the Trash.')}</p>
            </div>
            <button data-testid="ai-apps-changes-toggle" disabled={change.busy} role="switch" aria-checked={status.changes} aria-label={t('Let AI apps make changes')} onClick={toggleChanges} className="settings-toggle">
              <span className="settings-toggle-knob" />
            </button>
          </div>
        }
        {on && status &&
          <div className="settings-row">
            <div className="settings-row-copy">
              <p className="settings-description">{t('Copy this command and add it as a local MCP server in your AI app.')}</p>
              <div className="mt-3 flex min-w-0 items-center gap-2 rounded-md border border-line bg-bg p-1.5">
                <input data-testid="ai-apps-command" aria-label={t('MCP command')} dir="ltr" readOnly value={status.command} className="min-w-0 flex-1 bg-transparent px-2 font-mono text-[12px] text-muted" />
                <button data-testid="ai-apps-copy" onClick={copy} className="workspace-button shrink-0">
                  <Swap show={copied ? 'done' : 'copy'} options={{ copy: <Copy size={14} className="text-muted" />, done: <Check size={14} className="text-muted" /> }} /><SwapText text={copied ? t('Copied') : t('Copy')} widest={t('Copied')} />
                </button>
              </div>
              {status.npxCommand && (
                <div className="mt-2 flex min-w-0 items-center gap-2 rounded-md border border-line bg-bg p-1.5">
                  <input data-testid="ai-apps-npx-command" aria-label={t('npx MCP command')} dir="ltr" readOnly value={status.npxCommand} className="min-w-0 flex-1 bg-transparent px-2 font-mono text-[12px] text-muted" />
                  <button data-testid="ai-apps-npx-copy" onClick={() => { void navigator.clipboard.writeText(status.npxCommand!) }} className="workspace-button shrink-0">
                    <Copy size={14} className="text-muted" />{t('Copy npx')}
                  </button>
                </div>
              )}
              {status.clients.length > 0 && <p data-testid="ai-apps-clients" aria-live="polite" className="mt-3 text-[12px] leading-[18px] text-muted">
                {t('Connected apps · {apps}', { apps: [...new Set(status.clients)].join(', ') })}
              </p>}
            </div>
          </div>
        }
      </div></LoadingContent>
    </>
  )
}

/** the version, and in a build that updates itself: the switch, what it's doing, Check now, and Restart Cakapp once a new version is ready */
function Updates() {
  const [status, setStatus] = useState<UpdateStatus>()
  const [blocked, setBlocked] = useState(false)
  const [uninstallOpen, setUninstallOpen] = useState(false)
  const [uninstalling, setUninstalling] = useState(false)
  const [uninstallMsg, setUninstallMsg] = useState('')
  useEffect(() => {
    void window.cakapp.updates.status().then(setStatus)
    return window.cakapp.updates.onStatus(setStatus)
  }, [])
  const change = useSettingSave('updates-save-retry', useCallback(() => { void window.cakapp.updates.status().then(setStatus) }, []))
  const toggle = () => status && change.save(async () => { setStatus(await window.cakapp.updates.set(!status.on)) })
  const restart = () => void window.cakapp.updates.restart().then((ok) => setBlocked(!ok))
  const runUninstall = async (purgeData: boolean) => {
    setUninstalling(true)
    setUninstallMsg('')
    try {
      const res = await window.cakapp.updates.uninstall({ purgeData })
      if (!res.ok) {
        setUninstallMsg(
          res.reason === 'recording'
            ? 'Hentikan rekaman rapat terlebih dahulu sebelum menghapus aplikasi.'
            : 'Fitur uninstall langsung tersedia pada aplikasi Windows yang terpasang lewat installer (.exe).'
        )
        setUninstalling(false)
      }
    } catch {
      setUninstallMsg('Gagal menjalankan program uninstall.')
      setUninstalling(false)
    }
  }
  const said = status?.available ? {
    idle: '', latest: t('Up to date'), checking: t('Checking for updates…'), error: t("Couldn't check for updates."),
    downloading: t('Downloading version {version}…', { version: status.next ?? '' }), ready: t('Cakapp {version} is ready', { version: status.next ?? '' }),
  }[status.state] : ''
  return (
    <>
      <h2 className="settings-section-heading">{t('Updates')}</h2>
      <LoadingContent pending={!status} testId="updates-loading"><div data-testid="updates" className="settings-group">
        {status?.available &&
          <div className="settings-row">
            <div className="settings-row-copy">
              <p className="settings-label">{t('Update Cakapp automatically')}</p>
              <p className="settings-description">{t('New versions download in the background and install when you quit.')}</p>
            </div>
            <button data-testid="updates-toggle" disabled={change.busy} role="switch" aria-checked={status.on} aria-label={t('Update Cakapp automatically')} onClick={toggle} className="settings-toggle">
              <span className="settings-toggle-knob" />
            </button>
          </div>}

        <div className="settings-row">
          <div className="settings-row-copy" aria-live="polite">
            <p data-testid="updates-version" className="settings-label">{t('Version {version}', { version: status?.version ?? '' })}</p>
            {said && <p data-testid="updates-state" data-state={status?.state} className="settings-description">{said}{status?.state === 'downloading' && status.percent !== undefined && <span aria-hidden="true"> {status.percent}%</span>}</p>}
            {status?.state === 'downloading' && status.percent !== undefined &&
              <div data-testid="updates-progress" className="notes-download-progress" role="progressbar" aria-label={said} aria-valuemin={0} aria-valuemax={100} aria-valuenow={status.percent}>
                <span style={{ width: `${status.percent}%` }} />
              </div>}
            {blocked && <p className="settings-description">{t('You can restart once the recording stops.')}</p>}
          </div>
          {status?.state === 'ready' &&
            <button data-testid="updates-restart" onClick={restart} className="workspace-button settings-action primary">{t('Restart Cakapp')}</button>}
          {status?.available && status.on && (status.state === 'idle' || status.state === 'latest' || status.state === 'error') &&
            <button data-testid="updates-check" onClick={() => void window.cakapp.updates.check()} className="workspace-button settings-action">{status.state === 'error' ? t('Try again') : t('Check now')}</button>}
        </div>

        {window.cakapp.os === 'win32' && (
          <div className="settings-row">
            <div className="settings-row-copy space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="settings-label">Hapus Aplikasi (Uninstall Cakapp)</p>
                  <p className="settings-description">
                    Hapus aplikasi dari komputer ini. Anda bisa memilih menyimpan data rapat atau menghapus bersih seluruh data dan model offline.
                  </p>
                </div>
                {!uninstallOpen && (
                  <button
                    type="button"
                    data-testid="uninstall-open-btn"
                    onClick={() => { setUninstallOpen(true); setUninstallMsg('') }}
                    className="workspace-button settings-action"
                  >
                    Uninstall Aplikasi...
                  </button>
                )}
              </div>

              {uninstallOpen && (
                <div className="rounded-lg border border-line bg-bg p-3 space-y-2.5 text-xs">
                  <p className="font-medium text-ink">Pilih metode uninstall:</p>
                  <p className="text-muted leading-relaxed">
                    • <strong>Uninstall Saja (Simpan Data)</strong> menghapus program Cakapp tetapi menyimpan rekaman, notulen, dan model AI di komputer.
                    <br />
                    • <strong>Uninstall Penuh</strong> menghapus aplikasi beserta seluruh data rapat lokal, pengaturan, dan model AI offline secara permanen.
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      data-testid="uninstall-keep-data-btn"
                      disabled={uninstalling}
                      onClick={() => void runUninstall(false)}
                      className="workspace-button primary"
                    >
                      {uninstalling ? 'Memproses...' : 'Uninstall Saja (Simpan Data)'}
                    </button>
                    <button
                      type="button"
                      data-testid="uninstall-purge-data-btn"
                      disabled={uninstalling}
                      onClick={() => void runUninstall(true)}
                      className="workspace-button text-danger"
                    >
                      Uninstall Penuh (Hapus Semua Data)
                    </button>
                    <button
                      type="button"
                      disabled={uninstalling}
                      onClick={() => { setUninstallOpen(false); setUninstallMsg('') }}
                      className="workspace-button"
                    >
                      Batal
                    </button>
                  </div>
                  {uninstallMsg && <p role="alert" className="text-danger">{uninstallMsg}</p>}
                </div>
              )}
            </div>
          </div>
        )}
      </div></LoadingContent>
    </>
  )
}

/** The recording preference uses the same switch row as the other meeting settings. */
export function RecordingSetting({ on, disabled, onChange, reveal = false }: { on: boolean; disabled?: boolean; onChange: (on: boolean) => Promise<void>; reveal?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!reveal || disabled) return
    row.current?.scrollIntoView({ block: 'center', behavior: 'instant' })
    row.current?.querySelector<HTMLButtonElement>('[role="switch"]')?.focus({ preventScroll: true })
  }, [reveal, disabled])
  return <div ref={row} data-testid="recording-setting" className={`settings-row${reveal && !disabled ? ' settings-reveal' : ''}`}>
    <div className="settings-row-copy">
      <p className="settings-label">{t('Keep audio recordings after meetings')}</p>
      <p className="settings-description">{t("When off, new meetings' audio is deleted once the summary is saved.")}</p>
      {failed && <p role="alert" className="text-danger text-xs">{t("Couldn't save your changes")}</p>}
    </div>
    <button data-testid="keep-recordings-toggle" role="switch" aria-checked={on} aria-label={t('Keep audio recordings after meetings')}
      disabled={disabled || busy} onClick={async () => {
        setBusy(true); setFailed(false)
        try { await onChange(!on) } catch { setFailed(true) } finally { setBusy(false) }
      }} className="settings-toggle"><span className="settings-toggle-knob" /></button>
  </div>
}
