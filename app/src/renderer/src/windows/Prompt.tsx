import { useEffect, useState } from 'react'
import { X } from '../components/Icons'
import type { PromptView } from '../../../shared/types'
import { t } from '../../../shared/i18n'
import { AppIcon } from '../components/Logo'

/** The small card that offers to take notes when a call starts, and asks whether to stop when it ends. */
export function Prompt() {
  const [view, setView] = useState<PromptView | null>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [countdown, setCountdown] = useState(0)
  const [now, setNow] = useState(Date.now)
  useEffect(() => { void window.cakapp.prompt.state().then(setView) }, [])
  useEffect(() => {
    if (view?.kind !== 'upcoming') return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [view])
  useEffect(() => {
    if ((view?.kind !== 'start' && view?.kind !== 'upcoming') || hovered || focused) return
    // The bar and dismissal both restart after the person finishes interacting.
    setCountdown(cycle => cycle + 1)
    const ms = view?.kind === 'upcoming' ? 20_000 : 12_000
    const timer = setTimeout(() => window.cakapp.prompt.act('close'), ms)
    return () => clearTimeout(timer)
  }, [view, hovered, focused])
  if (!view) return <div className="h-full bg-bg" />

  const start = view.kind === 'start'
  const upcoming = view.kind === 'upcoming'
  const remainSec = upcoming ? Math.max(0, Math.ceil((view.startAt - now) / 1000)) : 0
  const mins = Math.floor(remainSec / 60), secs = remainSec % 60
  const countdownText = remainSec > 0 ? `${mins}:${String(secs).padStart(2, '0')}` : t('Starting now')
  const name = start && view.app ? t('{app} call', { app: view.app }) : view.title || t('Meeting')
  return (
    <div data-testid="prompt" data-kind={view.kind} data-paused={hovered || focused} className="call-prompt"
      onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)} onBlurCapture={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false) }}>
      {(start || upcoming) && <span key={countdown} data-testid="prompt-countdown" className="call-prompt-countdown" aria-hidden="true" />}
      <div className="call-prompt-heading" style={upcoming ? { cursor: 'pointer' } : undefined} onClick={upcoming ? () => window.cakapp.prompt.act('prepare-note') : undefined}>
        <AppIcon className="call-prompt-icon" />
        <div className="min-w-0 flex-1">
          <p data-testid="prompt-heading" className="call-prompt-label">
            {upcoming ? `${t('Starting soon')} · ${countdownText}` : start ? t('Take notes?') : t('Stop recording?')}
          </p>
          <p data-testid="prompt-title" className="call-prompt-title" title={view.title || name}>{name}</p>
        </div>
      </div>
      <div className="call-prompt-actions">
        {upcoming ? (
          <button data-testid="prompt-prepare-note" className="workspace-button primary" onClick={() => window.cakapp.prompt.act('prepare-note')}>
            {t('Prepare notes')}
          </button>
        ) : start ? (
          <button data-testid="prompt-take-notes" className="workspace-button" onClick={() => window.cakapp.prompt.act('take-notes')}>
            {t('Start recording')}
          </button>
        ) : (
          <>
            <button data-testid="prompt-keep-going" className="workspace-button" onClick={() => window.cakapp.prompt.act('keep-going')}>
              {t('Keep going')}
            </button>
            <button data-testid="prompt-stop" className="workspace-button primary" onClick={() => window.cakapp.prompt.act('stop')}>
              {t('Stop')}
            </button>
          </>
        )}
      </div>
      <button data-testid={start || upcoming ? 'prompt-close' : 'prompt-dismiss-stop'} aria-label={t(start || upcoming ? 'Not now' : 'Close')} title={start || upcoming ? undefined : t('Close')} className="ghost-btn workspace-icon" onClick={() => window.cakapp.prompt.act('close')}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  )
}
