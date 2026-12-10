import { cleanDisfluencies } from './cleanTranscript'
import { isSpoken, spokenOf, type Spoken } from './spoken'

export type DictationTriggerMode = 'auto' | 'hold' | 'toggle'
export type DictationVoiceMode = 'auto' | 'local' | 'cloud'
export type DictationPasteMode = 'paste-restore' | 'paste-keep' | 'copy-only'

export type DictationPhase =
  | 'idle'
  | 'loading'
  | 'listening'
  | 'transcribing'
  | 'copied'
  | 'done'
  | 'error'

export type DictationState = {
  phase: DictationPhase
  /** True while the local speech model / server is warming up. */
  modelLoading: boolean
  /** 0..1 live microphone audio level while listening. */
  level: number
  /** Elapsed listening duration in ms. */
  elapsedMs: number
  /** Final cleaned text produced by the most recent dictation. */
  text?: string
  /** Optional short human-readable status note (e.g. clipboard-only fallback or error). */
  message?: string
  /** Optional sound cue hint for the overlay. */
  sound?: 'start' | 'stop' | 'copied' | 'error'
}

export type DictationConfig = {
  enabled: boolean
  shortcut: string
  triggerMode: DictationTriggerMode
  language: Spoken | 'auto'
  voice: DictationVoiceMode
  mic: string | null
  pasteMode: DictationPasteMode
  sound: boolean
}

export const HOLD_THRESHOLD_MS = 350

/** Modifier keys handled by native OS key-hooks (since Electron globalShortcut requires non-modifier keys). */
export const NATIVE_MODIFIER_SHORTCUTS = new Set([
  'RightShift',
  'RightOption',
  'RightAlt',
  'RightControl',
])

export const isNativeModifierShortcut = (shortcut: string): boolean =>
  NATIVE_MODIFIER_SHORTCUTS.has(shortcut)

export function defaultDictationShortcut(os: string): string {
  return os === 'darwin' ? 'RightShift' : 'Control+Space'
}

export function normalizeDictationShortcut(value: unknown, os: string): string {
  if (typeof value !== 'string') return defaultDictationShortcut(os)
  const trimmed = value.trim()
  if (!trimmed) return defaultDictationShortcut(os)
  const allowed = new Set(dictationShortcutOptions(os).map((o) => o.value))
  return allowed.has(trimmed) ? trimmed : defaultDictationShortcut(os)
}

export function dictationShortcutOptions(os: string): Array<{ value: string; label: string }> {
  if (os === 'darwin') {
    return [
      { value: 'RightShift', label: 'Right Shift' },
      { value: 'RightOption', label: 'Right Option (⌥)' },
      { value: 'RightControl', label: 'Right Control (⌃)' },
      { value: 'Control+Space', label: '⌃ Space' },
      { value: 'Alt+Space', label: '⌥ Space' },
      { value: 'CommandOrControl+Shift+Space', label: '⇧⌘ Space' },
      { value: 'F8', label: 'F8' },
    ]
  }
  return [
    { value: 'Control+Space', label: 'Ctrl + Space' },
    { value: 'Alt+Space', label: 'Alt + Space' },
    { value: 'RightShift', label: 'Right Shift' },
    { value: 'RightAlt', label: 'Right Alt' },
    { value: 'RightControl', label: 'Right Ctrl' },
    { value: 'CommandOrControl+Shift+Space', label: 'Ctrl + Shift + Space' },
    { value: 'F8', label: 'F8' },
  ]
}

export function normalizeDictationTriggerMode(v: unknown): DictationTriggerMode {
  return v === 'hold' || v === 'toggle' ? v : 'auto'
}

export function normalizeDictationVoiceMode(v: unknown): DictationVoiceMode {
  return v === 'local' || v === 'cloud' ? v : 'auto'
}

export function normalizeDictationPasteMode(v: unknown): DictationPasteMode {
  return v === 'paste-keep' || v === 'copy-only' ? v : 'paste-restore'
}

export function normalizeDictationLanguage(v: unknown): Spoken | 'auto' {
  if (v === 'auto' || v === 'multi') return 'auto'
  return isSpoken(v) ? spokenOf(v) : 'auto'
}

export function dictationWhisperLanguage(lang: Spoken | 'auto'): string | undefined {
  return lang === 'auto' || lang === 'multi' ? undefined : lang
}

const INDONESIAN_FILLER_RE = /(?:^|(?<=[\s,;:\-—]))(?:e+h+m*|a+n+u+|e+u+m+)(?:[,.;:!?]+(?=\s|$)|(?=\s|$))/gi
const PHRASE_REPEAT_RE = /\b([\p{L}\p{N}']+(?:\s+[\p{L}\p{N}']+){1,3})\s+\1\b/giu
const TRAILING_SILENCE_RE = /^(?:thanks?\s+for\s+watching[.!]?|thank\s+you(?:\s+very\s+much)?[.!]?|subtitles?\s+by\b.*|you\.?)$/i

/**
 * Cleans spoken dictation text: removes disfluencies ("um", "uh", "erm", "ehm", hyphenated stutters,
 * and repeated adjacent words or short phrases), filters standalone Whisper silence hallucinations,
 * and normalizes spacing.
 */
export function cleanDictationText(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim()
  if (!trimmed) return ''
  if (TRAILING_SILENCE_RE.test(trimmed)) return ''

  // First pass removes English/general fillers + stutters + repeated words via shared helper.
  let cleaned = cleanDisfluencies(trimmed)
  // Second pass handles Indonesian hesitation fillers and short multi-word phrase repeats ("we should we should").
  cleaned = cleaned.replace(INDONESIAN_FILLER_RE, '')
  for (let i = 0; i < 2; i++) {
    cleaned = cleaned.replace(PHRASE_REPEAT_RE, '$1')
  }
  cleaned = cleanDisfluencies(
    cleaned
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/(^|\s)[,;:]+\s+/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\s,.;:]+/, '')
      .trim(),
  )

  if (!cleaned || TRAILING_SILENCE_RE.test(cleaned)) return ''
  // If after cleanup only hesitation sounds remained (because cleanDisfluencies falls back to raw when empty), suppress it.
  if (/^(?:(?:u+m+h*|u+h+|e+r+m*|a+h+|h+m+|e+h+m*|e+u+m+)[,.;:!?\s]*)+$/i.test(cleaned)) return ''
  return cleaned
}

export type TriggerAction = 'none' | 'start' | 'stop'

/**
 * Deterministic hold-or-tap trigger state machine:
 * - 'auto': holding >= HOLD_THRESHOLD_MS behaves as push-to-talk (stops on release);
 *           a quick tap (< HOLD_THRESHOLD_MS) toggles listening on, and the next tap stops.
 * - 'hold': always starts on key down and stops on key up.
 * - 'toggle': ignores key up; alternates start/stop on each key down.
 */
export class DictationTriggerState {
  private active = false
  private keyIsDown = false
  private downAt = 0
  private latched = false

  constructor(
    private mode: DictationTriggerMode = 'auto',
    private holdThresholdMs = HOLD_THRESHOLD_MS,
  ) {}

  setMode(mode: DictationTriggerMode): void {
    this.mode = mode
  }

  isActive(): boolean {
    return this.active
  }

  reset(): void {
    this.active = false
    this.keyIsDown = false
    this.downAt = 0
    this.latched = false
  }

  onKeyDown(now = Date.now()): TriggerAction {
    if (this.keyIsDown) return 'none'
    this.keyIsDown = true
    this.downAt = now

    if (!this.active) {
      this.active = true
      this.latched = this.mode === 'toggle'
      return 'start'
    }

    // Already active (e.g. latched in toggle/auto mode): pressing again stops dictation.
    this.active = false
    this.latched = false
    return 'stop'
  }

  onKeyUp(now = Date.now()): TriggerAction {
    if (!this.keyIsDown) return 'none'
    this.keyIsDown = false

    if (!this.active) return 'none'
    if (this.mode === 'toggle' || this.latched) return 'none'
    if (this.mode === 'hold' || now - this.downAt >= this.holdThresholdMs) {
      this.active = false
      this.latched = false
      return 'stop'
    }

    // Quick tap in 'auto' mode: latch open until next key down.
    this.latched = true
    return 'none'
  }

  /** Trigger used by combo accelerators (Electron globalShortcut) which only report keydown. */
  onShortcutToggle(): TriggerAction {
    if (!this.active) {
      this.active = true
      this.latched = true
      return 'start'
    }
    this.active = false
    this.latched = false
    this.keyIsDown = false
    return 'stop'
  }
}
