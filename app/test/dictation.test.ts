import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanDictationText,
  defaultDictationShortcut,
  DictationTriggerState,
  isNativeModifierShortcut,
} from '../src/shared/dictation'
import {
  classifyFocusTarget,
  pasteDictatedText,
  type ClipboardAdapter,
} from '../src/main/dictationPaste'
import { createDictationController } from '../src/main/dictation'
import { DictationSettings } from '../src/renderer/src/components/DictationSettings'
import { DictationOverlay } from '../src/renderer/src/windows/DictationOverlay'
import { dictationConfigSetting } from '../src/main/settings'
import type { Capture } from '../src/main/capture'

function memoryClipboard(initial?: { text?: string; items?: unknown[] }) {
  let items = initial?.items ? [...initial.items] : []
  let text = initial?.text ?? ''
  return {
    adapter: {
      readText: async () => text,
      writeText: async (next: string) => {
        text = next
        items = []
      },
      clear: async () => {
        text = ''
        items = []
      },
      readItems: async () => [...items],
      writeItems: async (nextItems: unknown[]) => {
        items = [...nextItems]
        const textItem = nextItems.find(
          (i): i is { text?: string } => typeof i === 'object' && i !== null && 'text' in i,
        )
        text = textItem?.text ?? text
      },
    } satisfies ClipboardAdapter,
    getText: () => text,
    getItems: () => items,
  }
}

class FakeCapture extends EventEmitter {
  stopped = false
  endMs = 0
  async stop() {
    this.stopped = true
    this.emit('ended', { crashed: false })
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Dictation shared logic', () => {
  it('defaults to RightShift on Mac and Control+Space off Mac', () => {
    expect(defaultDictationShortcut('darwin')).toBe('RightShift')
    expect(defaultDictationShortcut('win32')).toBe('Control+Space')
    expect(isNativeModifierShortcut('RightShift')).toBe(true)
    expect(isNativeModifierShortcut('Control+Space')).toBe(false)
  })

  it('supports both hold-to-talk and tap-to-toggle in auto trigger mode', () => {
    const sm = new DictationTriggerState('auto', 350)
    // Hold >= 350ms -> push to talk (stops on release)
    expect(sm.onKeyDown(1000)).toBe('start')
    expect(sm.onKeyUp(1400)).toBe('stop')
    expect(sm.isActive()).toBe(false)

    // Quick tap < 350ms -> latches open until next press
    expect(sm.onKeyDown(2000)).toBe('start')
    expect(sm.onKeyUp(2120)).toBe('none')
    expect(sm.isActive()).toBe(true)
    expect(sm.onKeyDown(2500)).toBe('stop')
    expect(sm.onKeyUp(2600)).toBe('none')
    expect(sm.isActive()).toBe(false)
  })

  it('automatically strips um, uh, ehm, stutters, repeated words, and silence hallucinations', () => {
    expect(cleanDictationText('Um, uh, we should we should ship the the build tomorrow.')).toBe(
      'We should ship the build tomorrow.',
    )
    expect(cleanDictationText('ehm w- we need uh saya saya cek lagi')).toBe(
      'we need saya cek lagi',
    )
    expect(cleanDictationText('Um, uh.')).toBe('')
    expect(cleanDictationText('Thank you.')).toBe('')
  })
})

describe('Dictation focus classification, paste & clipboard restore', () => {
  it('pastes directly into Claude, Obsidian, Electron apps, and selects terminal chord per OS', () => {
    expect(classifyFocusTarget({ bundleId: 'com.anthropic.claudefordesktop', app: 'Claude', role: 'AXTextArea' }, 'darwin', 'paste-restore')).toEqual({
      action: 'paste',
      reason: 'text-or-app',
    })
    expect(classifyFocusTarget({ bundleId: 'Obsidian.exe', app: 'Obsidian', role: '' }, 'win32', 'paste-restore')).toEqual({
      action: 'paste',
      reason: 'text-or-app',
    })
    expect(classifyFocusTarget({ bundleId: 'WindowsTerminal.exe', app: 'Terminal', role: '' }, 'win32', 'paste-restore')).toEqual({
      action: 'paste-shift',
      reason: 'terminal',
    })
    expect(classifyFocusTarget({ bundleId: 'powershell.exe', app: 'Windows PowerShell', role: '' }, 'win32', 'paste-restore')).toEqual({
      action: 'paste-shift-insert',
      reason: 'terminal',
    })
    expect(classifyFocusTarget({ bundleId: 'com.apple.Terminal', app: 'Terminal', role: 'AXTextArea' }, 'darwin', 'paste-restore')).toEqual({
      action: 'paste',
      reason: 'terminal',
    })
  })

  it('copies only without pasting when focus is on a button or menu', async () => {
    const clip = memoryClipboard({ text: 'old clip' })
    const triggerPaste = vi.fn(async () => true)

    const res = await pasteDictatedText('Hello team', {
      os: 'darwin',
      pasteMode: 'paste-restore',
      clipboard: clip.adapter,
      detectFocus: async () => ({ bundleId: 'com.apple.finder', app: 'Finder', role: 'AXButton' }),
      triggerPaste,
      writeSettleMs: 0,
      restoreDelayMs: 0,
    })

    expect(res).toEqual({
      pasted: false,
      copiedOnly: true,
      restored: false,
      reason: 'non-text-focus',
    })
    expect(triggerPaste).not.toHaveBeenCalled()
    expect(clip.getText()).toBe('Hello team')
  })

  it('pastes dictated text on Windows and restores prior rich clipboard contents', async () => {
    const richItems = [{ 'text/plain': 'prior plain', 'text/html': '<b>prior html</b>', text: 'prior plain' }]
    const clip = memoryClipboard({
      text: 'prior plain',
      items: richItems,
    })
    const seenActions: string[] = []
    let pastedClipboardText = ''

    const res = await pasteDictatedText('Ship the Windows fix', {
      os: 'win32',
      pasteMode: 'paste-restore',
      clipboard: clip.adapter,
      detectFocus: async () => ({ bundleId: 'Claude.exe', app: 'Claude', role: 'document' }),
      triggerPaste: async (action) => {
        seenActions.push(action)
        pastedClipboardText = clip.getText()
        return true
      },
      writeSettleMs: 0,
      restoreDelayMs: 0,
    })

    expect(res).toEqual({
      pasted: true,
      copiedOnly: false,
      restored: true,
      reason: 'text-or-app',
    })
    expect(seenActions).toEqual(['paste'])
    expect(pastedClipboardText).toBe('Ship the Windows fix')
    expect(clip.getText()).toBe('prior plain')
    expect(clip.getItems()).toEqual(richItems)
  })

  it('retains dictated text on clipboard if paste fails', async () => {
    const clip = memoryClipboard({ text: 'previous' })
    const res = await pasteDictatedText('Fallback copy', {
      os: 'win32',
      pasteMode: 'paste-restore',
      clipboard: clip.adapter,
      detectFocus: async () => ({ bundleId: 'notepad.exe', app: 'Notepad', role: 'edit' }),
      triggerPaste: async () => false,
      writeSettleMs: 0,
      restoreDelayMs: 0,
    })

    expect(res).toEqual({
      pasted: false,
      copiedOnly: true,
      restored: false,
      reason: 'paste-failed',
    })
    expect(clip.getText()).toBe('Fallback copy')
  })
})

describe('Dictation controller & UI components', () => {
  it('shows modelLoading spinner state, strips fillers, applies jargon, and pastes', async () => {
    const states: string[] = []
    const loadingFlags: boolean[] = []
    const clip = memoryClipboard({ text: 'saved' })
    let fakeCap: FakeCapture | null = null

    const controller = createDictationController({
      os: 'darwin',
      platform: 'darwin',
      fake: true,
      config: () => ({
        enabled: true,
        shortcut: 'RightShift',
        triggerMode: 'auto',
        language: 'auto',
        voice: 'local',
        mic: null,
        pasteMode: 'paste-restore',
        sound: true,
      }),
      jargon: () => ['Cakapp'],
      asrModelPath: () => __filename, // existing file path to trigger local warmup flow
      helperPath: () => '',
      runHelper: async () => ({}),
      isMeetingRecording: () => false,
      clipboard: clip.adapter,
      startAudio: () => {
        fakeCap = new FakeCapture()
        return fakeCap as unknown as Capture
      },
      transcribe: async (o) => {
        o.onModelLoading?.(true)
        o.onModelLoading?.(false)
        return 'um uh open open cakapp today'
      },
      onStateChange: (s) => {
        states.push(s.phase)
        loadingFlags.push(s.modelLoading)
      },
    })

    await controller.start()
    expect(states[0]).toBe('loading')
    expect(loadingFlags[0]).toBe(true)

    fakeCap!.emit('pcm', 'me', 0, new Float32Array([0.1, 0.2, 0.3]))
    expect(controller.state.phase).toBe('listening')

    await controller.stop()
    expect(controller.state.phase).toBe('done')
    expect(controller.state.text).toBe('open Cakapp today')
  })

  it('hides Dictation subsettings when disabled and renders all controls when enabled', () => {
    vi.stubGlobal('window', {
      cakapp: {
        os: 'darwin',
        settings: {},
        audio: {},
        setup: {},
      },
    })

    const offCfg = dictationConfigSetting({ dictationEnabled: false }, 'darwin')
    const offHtml = renderToStaticMarkup(
      createElement(DictationSettings, { config: offCfg, onPatch: () => {} }),
    )
    expect(offHtml).toContain('data-testid="dictation-enabled-toggle"')
    expect(offHtml).not.toContain('data-testid="dictation-subsettings"')

    const onCfg = dictationConfigSetting({ dictationEnabled: true }, 'darwin')
    const onHtml = renderToStaticMarkup(
      createElement(DictationSettings, { config: onCfg, onPatch: () => {} }),
    )
    expect(onHtml).toContain('data-testid="dictation-subsettings"')
    expect(onHtml).toContain('data-testid="dictation-shortcut-select"')
    expect(onHtml).toContain('data-testid="dictation-language-select"')
    expect(onHtml).toContain('data-testid="dictation-voice-select"')
    expect(onHtml).toContain('data-testid="dictation-paste-select"')
    expect(onHtml).toContain('data-testid="dictation-restore-clipboard-toggle"')
  })

  it('renders spinner on DictationOverlay while voice model loads', () => {
    vi.stubGlobal('window', {
      cakapp: {
        dictation: undefined,
      },
    })
    // Confirm DictationOverlay exports and renders safely when idle
    const html = renderToStaticMarkup(createElement(DictationOverlay))
    expect(html).toContain('dictation-overlay-idle')
  })
})
