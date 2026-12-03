import { LoadingContent } from './LoadingContent'
import { useEffect, useState } from 'react'
import { Languages } from './Icons'
import { SPOKEN, SPOKEN_LANGUAGES, spokenLanguageLabel, type Spoken } from '../../../shared/spoken'
import { language, t } from '../../../shared/i18n'

const label = (s: Spoken) => (s === 'en' ? t('English only') : t('Auto'))

/** Settings → Language: the language people speak in meetings, the same choice as the picker under a note */
export function SpokenSetting() {
  const [spoken, setSpoken] = useState<Spoken>()
  useEffect(() => { void window.cakapp.settings.get().then((p) => setSpoken(p.spoken)) }, [])
  const choose = (v: Spoken) => { setSpoken(v); void window.cakapp.settings.setSpoken(v) }
  const arrows = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl'
    const step = { ArrowDown: 1, ArrowUp: -1, ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = SPOKEN[(SPOKEN.indexOf(spoken ?? 'en') + step + SPOKEN.length) % SPOKEN.length]
    choose(next)
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-spoken-choice="${next}"]`)?.focus()
  }
  return (
    <LoadingContent pending={!spoken}><div className="settings-row" data-kind="spoken">
      <span className="settings-permission-icon"><Languages size={17} aria-hidden="true" /></span>
      <div className="settings-row-copy">
        <p className="settings-label">{t('Spoken language')}</p>
        <p className="settings-description">{t('English only is faster and more accurate. Pick Multi-language for meetings in other languages.')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label={t('Spoken language')} onKeyDown={arrows} className="settings-spoken">
          {SPOKEN.map((v) => (
            <button key={v} data-testid={`settings-spoken-${v}`} data-spoken-choice={v} role="radio" aria-checked={spoken === v} tabIndex={(spoken ?? 'en') === v || (spoken !== 'en' && spoken !== 'multi' && v === 'en') ? 0 : -1} onClick={() => choose(v)}
              className="settings-spoken-choice">{label(v)}</button>
          ))}
        </div>
        <select
          data-testid="settings-spoken-other"
          aria-label={t('Other language')}
          value={spoken && spoken !== 'en' && spoken !== 'multi' ? spoken : ''}
          onChange={(e) => { if (e.target.value) choose(e.target.value) }}
          className="settings-select"
        >
          <option value="">{t('Other language…')}</option>
          {SPOKEN_LANGUAGES.map((code) => (
            <option key={code} value={code}>{spokenLanguageLabel(code, language())}</option>
          ))}
        </select>
      </div>
    </div></LoadingContent>
  )
}
