import { execFile } from 'node:child_process'
import type { DictationPasteMode } from '../shared/dictation'

export type FocusedTarget = {
  bundleId: string
  app: string
  role: string
  subrole?: string
}

export type PasteAction = 'paste' | 'paste-shift' | 'paste-shift-insert' | 'copy-only'

export type FocusClassification = {
  action: PasteAction
  reason: 'text-or-app' | 'terminal' | 'non-text-focus' | 'user-copy-only'
}

export type ClipboardSnapshot = {
  items: unknown[]
  textFallback: string
}

export interface ClipboardAdapter {
  readText(): Promise<string> | string
  writeText(text: string): Promise<void> | void
  clear(): Promise<void> | void
  readItems?(): Promise<unknown[]> | unknown[]
  writeItems?(items: unknown[]): Promise<void> | void
}

const NON_TEXT_ROLES = new Set([
  'button',
  'menuitem',
  'menu',
  'menubar',
  'menubaritem',
  'checkbox',
  'radiobutton',
  'popupbutton',
  'tab',
  'tabitem',
  'toolbar',
  'link',
  'scrollbar',
  'slider',
  'splitbutton',
  'disclosuretriangle',
  'menubutton',
])

const MODERN_WIN_TERMINALS = new Set([
  'windowsterminal.exe',
  'alacritty.exe',
  'wezterm-gui.exe',
  'wezterm.exe',
  'mintty.exe',
  'kitty.exe',
  'hyper.exe',
  'tabby.exe',
  'rio.exe',
])

const CONSOLE_WIN_TERMINALS = new Set([
  'cmd.exe',
  'powershell.exe',
  'pwsh.exe',
  'conhost.exe',
  'openconsole.exe',
])

const LINUX_TERMINALS = new Set([
  'gnome-terminal',
  'konsole',
  'alacritty',
  'kitty',
  'wezterm',
  'xterm',
  'tilix',
  'terminator',
  'foot',
])

function normalizeRole(role: string | undefined): string {
  return (role ?? '')
    .trim()
    .toLowerCase()
    .replace(/^ax/, '')
    .replace(/^uia_/, '')
    .replace(/controltypeid$/, '')
}

function isNonEditableControl(focus: FocusedTarget | null | undefined): boolean {
  if (!focus) return false
  const role = normalizeRole(focus.role)
  if (NON_TEXT_ROLES.has(role)) return true
  const subrole = normalizeRole(focus.subrole)
  return NON_TEXT_ROLES.has(subrole)
}

/**
 * Classifies how dictated text should be delivered to the currently focused application:
 * - Non-text controls (buttons, menus, checkboxes, tabs) always fall back to copy-only.
 * - Windows terminals use Ctrl+Shift+V (modern) or Shift+Insert (conhost/cmd/pwsh).
 * - Electron apps (Claude, Obsidian, Cursor, VS Code) and macOS terminals receive direct Cmd+V / Ctrl+V.
 */
export function classifyFocusTarget(
  focus: FocusedTarget | null | undefined,
  os: string,
  pasteMode: DictationPasteMode,
): FocusClassification {
  if (pasteMode === 'copy-only') {
    return { action: 'copy-only', reason: 'user-copy-only' }
  }
  if (isNonEditableControl(focus)) {
    return { action: 'copy-only', reason: 'non-text-focus' }
  }

  const bundle = (focus?.bundleId ?? '').trim().toLowerCase()
  const appName = (focus?.app ?? '').trim().toLowerCase()

  if (os === 'win32') {
    if (CONSOLE_WIN_TERMINALS.has(bundle) || /\b(?:command prompt|windows powershell)\b/i.test(appName)) {
      return { action: 'paste-shift-insert', reason: 'terminal' }
    }
    if (MODERN_WIN_TERMINALS.has(bundle)) {
      return { action: 'paste-shift', reason: 'terminal' }
    }
  } else if (os === 'linux') {
    if (LINUX_TERMINALS.has(bundle) || /\bterminal\b/i.test(appName)) {
      return { action: 'paste-shift', reason: 'terminal' }
    }
  } else if (os === 'darwin') {
    if (
      bundle === 'com.apple.terminal' ||
      bundle === 'com.googlecode.iterm2' ||
      bundle === 'dev.warp.warp-stable' ||
      bundle === 'com.mitchellh.ghostty' ||
      bundle === 'com.github.wez.wezterm' ||
      bundle === 'org.alacritty'
    ) {
      return { action: 'paste', reason: 'terminal' }
    }
  }

  return { action: 'paste', reason: 'text-or-app' }
}

export async function saveClipboardSnapshot(clip: ClipboardAdapter): Promise<ClipboardSnapshot> {
  const [items, textFallback] = await Promise.all([
    clip.readItems ? Promise.resolve(clip.readItems()).catch(() => []) : Promise.resolve([]),
    Promise.resolve(clip.readText()).catch(() => ''),
  ])
  return { items, textFallback }
}

export async function restoreClipboardSnapshot(clip: ClipboardAdapter, snap: ClipboardSnapshot): Promise<void> {
  if (snap.items.length > 0 && clip.writeItems) {
    await clip.writeItems(snap.items)
    return
  }
  if (snap.textFallback) {
    await clip.writeText(snap.textFallback)
    return
  }
  await clip.clear()
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Fallback Windows paste via PowerShell + Win32 SendInput when the native cakapp-system.exe
 * binary has not yet been rebuilt with `dictation-paste`. Clears held modifiers first.
 */
export function runWindowsPowerShellPaste(action: Exclude<PasteAction, 'copy-only'>): Promise<boolean> {
  const key = action === 'paste-shift-insert' ? '+{INSERT}' : action === 'paste-shift' ? '^+v' : '^v'
  const script = [
    "$sig = '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);'",
    '$u = Add-Type -MemberDefinition $sig -Name Kbd -Namespace W32 -PassThru;',
    // Release Shift / Ctrl / Alt keys cleanly before SendKeys so held dictation hotkeys don't interfere
    'foreach ($vk in @(0x10,0xA0,0xA1,0x11,0xA2,0xA3,0x12,0xA4,0xA5)) { $u::keybd_event($vk, 0, 2, [UIntPtr]::Zero) };',
    'Start-Sleep -Milliseconds 20;',
    'Add-Type -AssemblyName System.Windows.Forms;',
    `[System.Windows.Forms.SendKeys]::SendWait('${key}')`,
  ].join(' ')
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 2500, windowsHide: true },
      (err) => resolve(!err),
    )
  })
}

export type PasteResult = {
  pasted: boolean
  copiedOnly: boolean
  restored: boolean
  reason: FocusClassification['reason'] | 'paste-failed'
}

export async function pasteDictatedText(
  text: string,
  opts: {
    os: string
    pasteMode: DictationPasteMode
    clipboard: ClipboardAdapter
    detectFocus?: () => Promise<FocusedTarget | null>
    triggerPaste: (action: Exclude<PasteAction, 'copy-only'>) => Promise<boolean>
    writeSettleMs?: number
    restoreDelayMs?: number
  },
): Promise<PasteResult> {
  const focus = opts.detectFocus ? await opts.detectFocus().catch(() => null) : null
  const classified = classifyFocusTarget(focus, opts.os, opts.pasteMode)

  if (classified.action === 'copy-only') {
    await opts.clipboard.writeText(text)
    return {
      pasted: false,
      copiedOnly: true,
      restored: false,
      reason: classified.reason,
    }
  }

  const shouldRestore = opts.pasteMode === 'paste-restore'
  const snapshot = shouldRestore ? await saveClipboardSnapshot(opts.clipboard) : null

  await opts.clipboard.writeText(text)
  const writeSettleMs = opts.writeSettleMs ?? (opts.os === 'win32' ? 40 : 15)
  if (writeSettleMs > 0) await sleep(writeSettleMs)

  const ok = await opts.triggerPaste(classified.action).catch(() => false)
  if (!ok) {
    // Keep text on clipboard so the user never loses what they spoke when paste cannot be sent.
    return {
      pasted: false,
      copiedOnly: true,
      restored: false,
      reason: 'paste-failed',
    }
  }

  let restored = false
  if (shouldRestore && snapshot) {
    const restoreDelayMs = opts.restoreDelayMs ?? (opts.os === 'win32' ? 300 : 180)
    if (restoreDelayMs > 0) await sleep(restoreDelayMs)
    // Only restore if the user didn't overwrite the clipboard in the meantime.
    if ((await opts.clipboard.readText()) === text) {
      await restoreClipboardSnapshot(opts.clipboard, snapshot)
      restored = true
    }
  }

  return {
    pasted: true,
    copiedOnly: false,
    restored,
    reason: classified.reason,
  }
}
