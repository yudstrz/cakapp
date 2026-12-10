import { useEffect, useState } from 'react'
import { ChevronDown, Download, Keyboard, Languages, Mic } from './Icons'
import {
  dictationShortcutOptions,
  type DictationConfig,
  type DictationPasteMode,
  type DictationTriggerMode,
  type DictationVoiceMode,
} from '../../../shared/dictation'
import { SPOKEN_LANGUAGES, spokenLanguageLabel, type Spoken } from '../../../shared/spoken'
import { language, t } from '../../../shared/i18n'
import type { InstalledModelInfo, MicDevice } from '../../../shared/types'

export function DictationSettings({
  config,
  disabled,
  onPatch,
}: {
  config?: DictationConfig
  disabled?: boolean
  onPatch(patch: Partial<DictationConfig>): void
}) {
  const [mics, setMics] = useState<MicDevice[]>([])
  const [hasLocalAsr, setHasLocalAsr] = useState(false)
  const [downloadingLocal, setDownloadingLocal] = useState(false)

  useEffect(() => {
    if (!config?.enabled) return
    void window.cakapp.audio?.mics?.().then((v) => setMics(v?.devices ?? [])).catch(() => {})
    const refreshModels = () => {
      void window.cakapp.setup?.models?.().then((list: InstalledModelInfo[]) => {
        setHasLocalAsr(list.some((m) => m.kind === 'asr'))
      }).catch(() => {})
    }
    refreshModels()
    const offSetup = window.cakapp.setup?.onState?.((s) => {
      if (s.phase === 'ready' || s.phase === 'error') setDownloadingLocal(false)
      refreshModels()
    })
    return () => { offSetup?.() }
  }, [config?.enabled])

  if (!config) return null
  const os = window.cakapp.os
  const shortcuts = dictationShortcutOptions(os)

  const toggleEnabled = () => {
    const next = !config.enabled
    onPatch({ enabled: next })
    void window.cakapp.settings.setDictationEnabled(next)
  }

  const updateShortcut = (shortcut: string) => {
    onPatch({ shortcut })
    void window.cakapp.settings.setDictationShortcut(shortcut)
  }

  const updateTrigger = (triggerMode: DictationTriggerMode) => {
    onPatch({ triggerMode })
    void window.cakapp.settings.setDictationTriggerMode(triggerMode)
  }

  const updateLanguage = (lang: Spoken | 'auto') => {
    onPatch({ language: lang })
    void window.cakapp.settings.setDictationLanguage(lang)
  }

  const updateVoice = (voice: DictationVoiceMode) => {
    onPatch({ voice })
    void window.cakapp.settings.setDictationVoice(voice)
  }

  const updateMic = (mic: string | null) => {
    onPatch({ mic })
    void window.cakapp.settings.setDictationMic(mic)
  }

  const updatePasteMode = (pasteMode: DictationPasteMode) => {
    onPatch({ pasteMode })
    void window.cakapp.settings.setDictationPasteMode(pasteMode)
  }

  const toggleSound = () => {
    const sound = !config.sound
    onPatch({ sound })
    void window.cakapp.settings.setDictationSound(sound)
  }

  const toggleRestoreClipboard = () => {
    if (config.pasteMode === 'copy-only') return
    const next: DictationPasteMode =
      config.pasteMode === 'paste-restore' ? 'paste-keep' : 'paste-restore'
    updatePasteMode(next)
  }

  const downloadLocalVoice = () => {
    setDownloadingLocal(true)
    void window.cakapp.setup?.retry?.()
  }

  return (
    <>
      <h2 className="settings-section-heading">{t('Dictation')}</h2>
      <div data-testid="settings-dictation" className="settings-group">
        <div className="settings-row">
          <span className="settings-permission-icon">
            <Mic size={17} aria-hidden="true" />
          </span>
          <div className="settings-row-copy">
            <label htmlFor="dictation-enabled-toggle" className="settings-label">
              {t('Enable Dictation')}
            </label>
            <p id="dictation-enabled-description" className="settings-description">
              {t('Hold or press a shortcut to speak and type into any app, with filler words automatically removed.')}
            </p>
          </div>
          <button
            id="dictation-enabled-toggle"
            data-testid="dictation-enabled-toggle"
            role="switch"
            aria-checked={config.enabled}
            aria-describedby="dictation-enabled-description"
            disabled={disabled}
            onClick={toggleEnabled}
            className="settings-toggle"
          >
            <span className="settings-toggle-knob" />
          </button>
        </div>

        {config.enabled && (
          <div data-testid="dictation-subsettings">
            <div className="settings-row">
              <span className="settings-permission-icon">
                <Keyboard size={17} aria-hidden="true" />
              </span>
              <div className="settings-row-copy">
                <label htmlFor="dictation-shortcut-select" className="settings-label">
                  {t('Dictation shortcut')}
                </label>
                <p className="settings-description">
                  {t('Works globally across apps, terminals, Claude, and Obsidian.')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="settings-select-wrap">
                  <select
                    id="dictation-shortcut-select"
                    data-testid="dictation-shortcut-select"
                    value={config.shortcut}
                    disabled={disabled}
                    onChange={(e) => updateShortcut(e.target.value)}
                    className="settings-select"
                  >
                    {shortcuts.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} aria-hidden="true" />
                </span>
                <span className="settings-select-wrap">
                  <select
                    id="dictation-trigger-select"
                    data-testid="dictation-trigger-select"
                    aria-label={t('Shortcut behavior')}
                    value={config.triggerMode}
                    disabled={disabled}
                    onChange={(e) => updateTrigger(e.target.value as DictationTriggerMode)}
                    className="settings-select"
                  >
                    <option value="auto">{t('Hold or press')}</option>
                    <option value="hold">{t('Hold to speak')}</option>
                    <option value="toggle">{t('Press to toggle')}</option>
                  </select>
                  <ChevronDown size={14} aria-hidden="true" />
                </span>
              </div>
            </div>

            <div className="settings-row">
              <span className="settings-permission-icon">
                <Languages size={17} aria-hidden="true" />
              </span>
              <div className="settings-row-copy">
                <label htmlFor="dictation-language-select" className="settings-label">
                  {t('Speech language')}
                </label>
                <p className="settings-description">
                  {t('Choose the language you speak when dictating, or leave on Auto.')}
                </p>
              </div>
              <span className="settings-select-wrap">
                <select
                  id="dictation-language-select"
                  data-testid="dictation-language-select"
                  value={config.language}
                  disabled={disabled}
                  onChange={(e) => updateLanguage(e.target.value)}
                  className="settings-select"
                >
                  <option value="auto">{t('Auto')}</option>
                  <option value="en">{spokenLanguageLabel('en', language())}</option>
                  {SPOKEN_LANGUAGES.map((code) => (
                    <option key={code} value={code}>
                      {spokenLanguageLabel(code, language())}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </span>
            </div>

            <div className="settings-row">
              <span className="settings-permission-icon">
                <Mic size={17} aria-hidden="true" />
              </span>
              <div className="settings-row-copy">
                <label htmlFor="dictation-voice-select" className="settings-label">
                  {t('Dictation voice & microphone')}
                </label>
                <p className="settings-description">
                  {hasLocalAsr
                    ? t('Local on-device voice model is ready (falls back to Cloud AI when needed).')
                    : t('Uses Cloud AI by default; optionally download the local voice model for offline dictation.')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="settings-select-wrap">
                  <select
                    id="dictation-voice-select"
                    data-testid="dictation-voice-select"
                    value={config.voice}
                    disabled={disabled}
                    onChange={(e) => updateVoice(e.target.value as DictationVoiceMode)}
                    className="settings-select"
                  >
                    <option value="auto">{t('Auto (Local if ready, else Cloud)')}</option>
                    <option value="local">{t('Local on-device')}</option>
                    <option value="cloud">{t('Cloud AI')}</option>
                  </select>
                  <ChevronDown size={14} aria-hidden="true" />
                </span>
                <span className="settings-select-wrap">
                  <select
                    id="dictation-mic-select"
                    data-testid="dictation-mic-select"
                    aria-label={t('Dictation microphone')}
                    value={config.mic ?? ''}
                    disabled={disabled}
                    onChange={(e) => updateMic(e.target.value || null)}
                    className="settings-select"
                  >
                    <option value="">{t('System default mic')}</option>
                    {mics.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} aria-hidden="true" />
                </span>
                {!hasLocalAsr && (
                  <button
                    type="button"
                    data-testid="dictation-download-local"
                    disabled={disabled || downloadingLocal}
                    onClick={downloadLocalVoice}
                    className="workspace-button settings-action"
                  >
                    <Download size={14} aria-hidden="true" />
                    {downloadingLocal ? t('Downloading…') : t('Download local voice')}
                  </button>
                )}
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="dictation-sound-toggle" className="settings-label">
                  {t('Dictation sound cue')}
                </label>
                <p className="settings-description">
                  {t('Play a subtle chime when dictation starts and stops listening.')}
                </p>
              </div>
              <button
                id="dictation-sound-toggle"
                data-testid="dictation-sound-toggle"
                role="switch"
                aria-checked={config.sound}
                disabled={disabled}
                onClick={toggleSound}
                className="settings-toggle"
              >
                <span className="settings-toggle-knob" />
              </button>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="dictation-paste-select" className="settings-label">
                  {t('Paste & clipboard')}
                </label>
                <p className="settings-description">
                  {t('Pastes directly into text fields; copies to clipboard only if focus is on a button or menu.')}
                </p>
              </div>
              <span className="settings-select-wrap">
                <select
                  id="dictation-paste-select"
                  data-testid="dictation-paste-select"
                  value={config.pasteMode}
                  disabled={disabled}
                  onChange={(e) => updatePasteMode(e.target.value as DictationPasteMode)}
                  className="settings-select"
                >
                  <option value="paste-restore">{t('Paste & restore previous clipboard')}</option>
                  <option value="paste-keep">{t('Paste & keep dictated text')}</option>
                  <option value="copy-only">{t('Copy to clipboard only')}</option>
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </span>
            </div>

            {config.pasteMode !== 'copy-only' && (
              <div className="settings-row">
                <div className="settings-row-copy">
                  <label htmlFor="dictation-restore-clipboard-toggle" className="settings-label">
                    {t('Restore previous clipboard after pasting')}
                  </label>
                  <p className="settings-description">
                    {t('Restores whatever you had copied before dictating once paste completes.')}
                  </p>
                </div>
                <button
                  id="dictation-restore-clipboard-toggle"
                  data-testid="dictation-restore-clipboard-toggle"
                  role="switch"
                  aria-checked={config.pasteMode === 'paste-restore'}
                  disabled={disabled}
                  onClick={toggleRestoreClipboard}
                  className="settings-toggle"
                >
                  <span className="settings-toggle-knob" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
