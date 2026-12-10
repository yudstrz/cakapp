import { BrowserWindow, screen, type Display } from 'electron'
import { join } from 'node:path'
import { floatOverFullScreen } from './float'

const NOTCH_W = 240
const NOTCH_H = 34
const BACKGROUND = process.env.CAKAPP_BACKGROUND === '1'

/**
 * Returns true on notched macOS displays where the menu bar sits beside a hardware notch
 * (`workArea.y - bounds.y >= 30`).
 */
export function hasMacNotch(display: Pick<Display, 'bounds' | 'workArea'>, os: string): boolean {
  if (os !== 'darwin') return false
  const menuInset = display.workArea.y - display.bounds.y
  return menuInset >= 30 && display.bounds.width >= 1440
}

/**
 * Positions the compact background recording indicator centered around the Mac notch.
 */
export function notchIndicatorBounds(display: Pick<Display, 'bounds'>): Electron.Rectangle {
  return {
    x: Math.round(display.bounds.x + (display.bounds.width - NOTCH_W) / 2),
    y: Math.round(display.bounds.y + 3),
    width: NOTCH_W,
    height: NOTCH_H,
  }
}

export function createNotchIndicator(opts: { os: string }) {
  let win: BrowserWindow | undefined
  let shown = false

  const ensureWindow = (): BrowserWindow => {
    if (win && !win.isDestroyed()) return win
    const primary = screen.getPrimaryDisplay()
    const w = new BrowserWindow({
      ...notchIndicatorBounds(primary),
      type: 'panel',
      frame: false,
      transparent: true,
      roundedCorners: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      show: false,
      webPreferences: {
        preload: join(__dirname, '../preload/index.cjs'),
        sandbox: false,
        backgroundThrottling: false,
      },
    })
    floatOverFullScreen(w)
    w.setIgnoreMouseEvents(true, { forward: true })
    const hash = 'notch'
    if (process.env.ELECTRON_RENDERER_URL) void w.loadURL(`${process.env.ELECTRON_RENDERER_URL}#${hash}`)
    else void w.loadFile(join(__dirname, '../renderer/index.html'), { hash })
    w.on('closed', () => {
      if (win === w) {
        win = undefined
        shown = false
      }
    })
    win = w
    return w
  }

  return {
    sync(activeBackgroundRecording: boolean) {
      if (BACKGROUND || opts.os !== 'darwin') return
      const primary = screen.getPrimaryDisplay()
      if (!activeBackgroundRecording || !hasMacNotch(primary, opts.os)) {
        if (win && !win.isDestroyed() && shown) {
          shown = false
          win.hide()
        }
        return
      }
      const w = ensureWindow()
      w.setBounds(notchIndicatorBounds(primary))
      if (!shown) {
        shown = true
        w.showInactive()
      }
    },
    destroy() {
      if (win && !win.isDestroyed()) win.destroy()
      win = undefined
      shown = false
    },
  }
}
