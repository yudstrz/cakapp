import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clipboard, globalShortcut, ipcMain } from 'electron'
import {
  cleanDictationText,
  defaultDictationShortcut,
  dictationWhisperLanguage,
  DictationTriggerState,
  isNativeModifierShortcut,
  type DictationConfig,
  type DictationState,
} from '../shared/dictation'
import { startCapture, type Capture } from './capture'
import { transcribeSingleSpeechClip } from './asr'
import { respell } from './vocab'
import {
  pasteDictatedText,
  runWindowsPowerShellPaste,
  type ClipboardAdapter,
  type FocusedTarget,
  type PasteAction,
} from './dictationPaste'

const IDLE_STATE: DictationState = {
  phase: 'idle',
  modelLoading: false,
  level: 0,
  elapsedMs: 0,
}

export function electronClipboardAdapter(): ClipboardAdapter {
  return {
    readText: () => clipboard.readText(),
    writeText: (text) => clipboard.writeText(text),
    clear: () => clipboard.clear(),
    readItems: () => clipboard.read(),
    writeItems: (items) => clipboard.write(items as Electron.ClipboardItem[]),
  }
}

export type DictationDeps = {
  os: string
  platform: NodeJS.Platform
  fake?: boolean
  config: () => DictationConfig
  jargon: () => string[]
  asrModelPath: () => string | undefined
  pidFile?: string
  helperPath: () => string
  runHelper: (args: string[]) => Promise<unknown>
  isMeetingRecording: () => boolean
  clipboard?: ClipboardAdapter
  onStateChange?: (state: DictationState) => void
  onError?: (err: unknown) => void
  startAudio?: (dir: string, o?: { mic?: string | null }) => Capture
  transcribe?: typeof transcribeSingleSpeechClip
  registerGlobalShortcut?: (accelerator: string, cb: () => void) => boolean
  unregisterGlobalShortcut?: (accelerator: string) => void
}

export function createDictationController(d: DictationDeps) {
  let state: DictationState = { ...IDLE_STATE }
  let activeConfig = d.config()
  const trigger = new DictationTriggerState(activeConfig.triggerMode)

  let registeredAccel: string | null = null
  let keyHookProc: ChildProcess | null = null
  let keyHookShortcut: string | null = null

  let activeCapture: Capture | null = null
  let captureDir: string | null = null
  let chunks: Float32Array[] = []
  let totalSamples = 0
  let startedAt = 0
  let elapsedTimer: NodeJS.Timeout | undefined
  let finishAbort: AbortController | null = null
  let busy = false

  const emit = (next: Partial<DictationState>) => {
    state = { ...state, ...next }
    d.onStateChange?.(state)
  }

  const cleanupCapture = async () => {
    clearInterval(elapsedTimer)
    elapsedTimer = undefined
    const cap = activeCapture
    activeCapture = null
    if (cap) {
      await cap.stop().catch(() => {})
    }
    if (captureDir) {
      const dir = captureDir
      captureDir = null
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Ignore temp cleanup races
      }
    }
  }

  const stopKeyHook = () => {
    const p = keyHookProc
    keyHookProc = null
    keyHookShortcut = null
    if (p) {
      try {
        p.stdin?.end()
      } catch {
        /* already closed */
      }
      try {
        p.kill('SIGTERM')
      } catch {
        /* already exited */
      }
    }
  }

  const unregisterShortcut = () => {
    if (registeredAccel) {
      const unreg = d.unregisterGlobalShortcut ?? ((a: string) => globalShortcut.unregister(a))
      try {
        unreg(registeredAccel)
      } catch {
        /* ignore */
      }
      registeredAccel = null
    }
    stopKeyHook()
  }

  const startKeyHook = (shortcut: string) => {
    if (d.fake) return
    stopKeyHook()
    const bin = d.helperPath()
    if (!bin) return
    try {
      const child = spawn(bin, ['dictation-key-watch', shortcut], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      keyHookProc = child
      keyHookShortcut = shortcut
      let buf = ''
      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const raw of lines) {
          const line = raw.trim()
          if (!line) continue
          try {
            const ev = JSON.parse(line) as { t?: string }
            if (ev.t === 'down') handleAction(trigger.onKeyDown())
            else if (ev.t === 'up') handleAction(trigger.onKeyUp())
          } catch {
            /* ignore malformed line */
          }
        }
      })
      child.on('exit', () => {
        if (keyHookProc === child) {
          keyHookProc = null
          keyHookShortcut = null
        }
      })
      child.on('error', () => {
        if (keyHookProc === child) {
          keyHookProc = null
          keyHookShortcut = null
        }
      })
    } catch (err) {
      d.onError?.(err)
    }
  }

  const syncShortcut = () => {
    activeConfig = d.config()
    trigger.setMode(activeConfig.triggerMode)

    if (!activeConfig.enabled) {
      trigger.reset()
      unregisterShortcut()
      if (state.phase === 'listening' || state.phase === 'loading') {
        void cancel()
      }
      return
    }

    const shortcut = activeConfig.shortcut || defaultDictationShortcut(d.os)
    if (isNativeModifierShortcut(shortcut)) {
      if (registeredAccel) {
        const unreg = d.unregisterGlobalShortcut ?? ((a: string) => globalShortcut.unregister(a))
        try { unreg(registeredAccel) } catch { /* ignore */ }
        registeredAccel = null
      }
      if (keyHookShortcut !== shortcut || !keyHookProc) {
        startKeyHook(shortcut)
      }
      return
    }

    stopKeyHook()
    if (registeredAccel === shortcut) return
    unregisterShortcut()
    if (d.fake && !d.registerGlobalShortcut) {
      registeredAccel = shortcut
      return
    }
    const reg = d.registerGlobalShortcut ?? ((a: string, fn: () => void) => globalShortcut.register(a, fn))
    try {
      const ok = reg(shortcut, () => handleAction(trigger.onShortcutToggle()))
      if (ok) registeredAccel = shortcut
    } catch (err) {
      d.onError?.(err)
    }
  }

  const handleAction = (action: 'none' | 'start' | 'stop') => {
    if (action === 'start') void start()
    else if (action === 'stop') void stop()
  }

  const mergeSamples = (): Float32Array => {
    const out = new Float32Array(totalSamples)
    let offset = 0
    for (const part of chunks) {
      out.set(part, offset)
      offset += part.length
    }
    return out
  }

  const detectFocus = async (): Promise<FocusedTarget | null> => {
    if (d.fake) return null
    try {
      const res = (await Promise.race([
        d.runHelper(['dictation-focus']),
        new Promise<null>((r) => setTimeout(() => r(null), 350)),
      ])) as Partial<FocusedTarget> | null
      if (!res || typeof res !== 'object') return null
      return {
        bundleId: typeof res.bundleId === 'string' ? res.bundleId : '',
        app: typeof res.app === 'string' ? res.app : '',
        role: typeof res.role === 'string' ? res.role : '',
        ...(typeof res.subrole === 'string' ? { subrole: res.subrole } : {}),
      }
    } catch {
      return null
    }
  }

  const triggerPaste = async (action: Exclude<PasteAction, 'copy-only'>): Promise<boolean> => {
    if (d.fake) return true
    const flags = action === 'paste-shift' ? ['--shift'] : action === 'paste-shift-insert' ? ['--shift-insert'] : []
    try {
      const res = (await d.runHelper(['dictation-paste', ...flags])) as { ok?: boolean }
      if (res && typeof res.ok === 'boolean') return res.ok
      return true
    } catch {
      if (d.platform === 'win32') {
        return runWindowsPowerShellPaste(action)
      }
      return false
    }
  }

  const start = async () => {
    if (busy || state.phase === 'listening' || state.phase === 'loading' || state.phase === 'transcribing') return
    if (d.isMeetingRecording()) {
      trigger.reset()
      emit({
        phase: 'error',
        modelLoading: false,
        level: 0,
        elapsedMs: 0,
        message: 'Hentikan atau jeda rekaman rapat terlebih dahulu.',
        sound: 'error',
      })
      return
    }

    activeConfig = d.config()
    chunks = []
    totalSamples = 0
    startedAt = Date.now()
    const asrPath = d.asrModelPath()
    const needsWarmup = !!asrPath && activeConfig.voice !== 'cloud'

    emit({
      phase: needsWarmup ? 'loading' : 'listening',
      modelLoading: needsWarmup,
      level: 0,
      elapsedMs: 0,
      text: undefined,
      message: needsWarmup ? 'Memuat model suara…' : undefined,
      sound: activeConfig.sound ? 'start' : undefined,
    })

    captureDir = mkdtempSync(join(tmpdir(), 'cakapp-dict-'))
    const begin = d.startAudio ?? ((dir: string, o?: { mic?: string | null }) => startCapture(dir, o))
    const cap = begin(captureDir, activeConfig.mic ? { mic: activeConfig.mic } : undefined)
    activeCapture = cap

    cap.on('pcm', (track, _ms, samples) => {
      if (track !== 'me') return
      const copy = new Float32Array(samples.length)
      copy.set(samples)
      chunks.push(copy)
      totalSamples += copy.length
      if (state.phase === 'loading') {
        emit({ phase: 'listening' })
      }
    })
    cap.on('level', (lv) => {
      if (state.phase === 'listening' || state.phase === 'loading') {
        emit({ level: lv.me, elapsedMs: Date.now() - startedAt })
      }
    })
    cap.on('warn', (code) => {
      if (code === 'no-mic') {
        emit({
          phase: 'error',
          modelLoading: false,
          message: 'Akses mikrofon tidak tersedia.',
          sound: activeConfig.sound ? 'error' : undefined,
        })
        trigger.reset()
        void cleanupCapture()
      }
    })

    elapsedTimer = setInterval(() => {
      if (state.phase === 'listening' || state.phase === 'loading') {
        emit({ elapsedMs: Date.now() - startedAt })
      }
    }, 100)
  }

  const stop = async () => {
    if (busy || (state.phase !== 'listening' && state.phase !== 'loading')) return
    busy = true
    activeConfig = d.config()
    const soundCue = activeConfig.sound

    await cleanupCapture()
    const samples = mergeSamples()
    chunks = []
    totalSamples = 0

    if (!samples.length) {
      busy = false
      trigger.reset()
      emit({ ...IDLE_STATE })
      return
    }

    finishAbort = new AbortController()
    emit({
      phase: 'transcribing',
      modelLoading: false,
      level: 0,
      message: 'Memproses ucapan…',
      sound: soundCue ? 'stop' : undefined,
    })

    try {
      const transcribeFn = d.transcribe ?? transcribeSingleSpeechClip
      const lang = dictationWhisperLanguage(activeConfig.language)
      const jargon = d.jargon()
      const rawText = await transcribeFn({
        samples,
        asrModelPath: d.asrModelPath(),
        pidFile: d.pidFile,
        voice: activeConfig.voice,
        language: lang,
        prompt: jargon.join(', '),
        signal: finishAbort.signal,
        onModelLoading: (loading) => {
          emit({
            modelLoading: loading,
            message: loading ? 'Memuat model suara…' : 'Memproses ucapan…',
          })
        },
      })

      if (finishAbort.signal.aborted) {
        emit({ ...IDLE_STATE })
        return
      }

      const cleaned = respell(cleanDictationText(rawText), {
        title: '',
        names: [],
        companies: [],
        jargon,
      })
      if (!cleaned) {
        emit({ ...IDLE_STATE })
        return
      }

      const clip = d.clipboard ?? electronClipboardAdapter()
      const pasteResult = await pasteDictatedText(cleaned, {
        os: d.os,
        pasteMode: activeConfig.pasteMode,
        clipboard: clip,
        detectFocus,
        triggerPaste,
      })

      if (pasteResult.copiedOnly) {
        emit({
          phase: 'copied',
          modelLoading: false,
          level: 0,
          text: cleaned,
          message:
            pasteResult.reason === 'non-text-focus'
              ? 'Disalin ke clipboard (fokus di tombol/menu)'
              : 'Disalin ke clipboard',
          sound: soundCue ? 'copied' : undefined,
        })
      } else {
        emit({
          phase: 'done',
          modelLoading: false,
          level: 0,
          text: cleaned,
          message: undefined,
          sound: undefined,
        })
      }
    } catch (err) {
      if (!finishAbort?.signal.aborted) {
        d.onError?.(err)
        emit({
          phase: 'error',
          modelLoading: false,
          level: 0,
          message: err instanceof Error ? err.message : 'Gagal memproses dictation.',
          sound: soundCue ? 'error' : undefined,
        })
      } else {
        emit({ ...IDLE_STATE })
      }
    } finally {
      finishAbort = null
      busy = false
      trigger.reset()
    }
  }

  const cancel = async () => {
    trigger.reset()
    finishAbort?.abort()
    finishAbort = null
    chunks = []
    totalSamples = 0
    await cleanupCapture()
    busy = false
    emit({ ...IDLE_STATE })
  }

  const toggle = async () => {
    if (!d.config().enabled) return
    if (state.phase === 'listening' || state.phase === 'loading') {
      await stop()
    } else if (state.phase === 'idle' || state.phase === 'done' || state.phase === 'copied' || state.phase === 'error') {
      trigger.onShortcutToggle()
      await start()
    }
  }

  const registerIpc = () => {
    ipcMain.handle('dictation:state', () => state)
    ipcMain.handle('dictation:toggle', () => toggle())
    ipcMain.handle('dictation:stop', () => stop())
    ipcMain.handle('dictation:cancel', () => cancel())
  }

  return {
    get state() {
      return state
    },
    syncShortcut,
    start,
    stop,
    cancel,
    toggle,
    handleKeyDown: (now?: number) => handleAction(trigger.onKeyDown(now)),
    handleKeyUp: (now?: number) => handleAction(trigger.onKeyUp(now)),
    registerIpc,
    dispose() {
      unregisterShortcut()
      void cancel()
    },
  }
}
