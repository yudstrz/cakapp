import { useEffect, useRef, useState } from 'react'
import { Check, CircleAlert, Loader, Mic } from '../components/Icons'
import type { DictationState } from '../../../shared/dictation'
import { t } from '../../../shared/i18n'

const INITIAL: DictationState = {
  phase: 'idle',
  modelLoading: false,
  level: 0,
  elapsedMs: 0,
}

function playCue(sound: DictationState['sound']) {
  if (!sound || typeof AudioContext === 'undefined') return
  try {
    const ctx = new AudioContext()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const freq = sound === 'start' ? 587 : sound === 'stop' ? 440 : sound === 'copied' ? 659 : 260
    osc.type = 'sine'
    osc.frequency.setValueAtTime(freq, ctx.currentTime)
    gain.gain.setValueAtTime(0.06, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.14)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.15)
    osc.onended = () => { void ctx.close().catch(() => {}) }
  } catch {
    // Ignore audio context autoplay restrictions in headless windows
  }
}

export function DictationOverlay() {
  const [state, setState] = useState<DictationState>(INITIAL)
  const lastSoundKey = useRef<string>('')

  useEffect(() => {
    void window.cakapp.dictation?.state?.().then((s) => {
      if (s) setState(s)
    }).catch(() => {})
    return window.cakapp.dictation?.onState?.((next) => {
      setState(next)
      if (next.sound) {
        const key = `${next.phase}:${next.sound}:${next.elapsedMs}`
        if (key !== lastSoundKey.current) {
          lastSoundKey.current = key
          playCue(next.sound)
        }
      }
    })
  }, [])

  if (state.phase === 'idle' || state.phase === 'done') {
    return <div data-testid="dictation-overlay-idle" className="h-full" />
  }

  const spinning = state.modelLoading || state.phase === 'loading' || state.phase === 'transcribing'
  const secs = Math.max(0, Math.floor(state.elapsedMs / 1000))
  const timer = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
  const bars = [0.45, 0.8, 1, 0.72, 0.5]

  const label =
    state.phase === 'loading' || state.modelLoading
      ? t('Loading voice model…')
      : state.phase === 'transcribing'
        ? t('Transcribing…')
        : state.phase === 'copied'
          ? state.message || t('Copied to clipboard')
          : state.phase === 'error'
            ? state.message || t('Dictation failed')
            : t('Listening…')

  return (
    <div data-testid="dictation-overlay" data-phase={state.phase} className="dictation-pill">
      <span className="dictation-pill-icon">
        {spinning ? (
          <Loader size={16} data-testid="dictation-spinner" className="dictation-spinner" />
        ) : state.phase === 'copied' ? (
          <Check size={16} />
        ) : state.phase === 'error' ? (
          <CircleAlert size={16} />
        ) : (
          <Mic size={16} />
        )}
      </span>

      <span data-testid="dictation-overlay-label" className="dictation-pill-label">
        {label}
      </span>

      {state.phase === 'listening' && !state.modelLoading && (
        <span className="dictation-pill-wave" aria-hidden="true">
          {bars.map((scale, i) => {
            const h = Math.max(4, Math.min(18, Math.round(4 + state.level * 14 * scale)))
            return <i key={i} style={{ height: `${h}px` }} />
          })}
          <span className="dictation-pill-time">{timer}</span>
        </span>
      )}
    </div>
  )
}
