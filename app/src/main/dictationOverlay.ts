import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import type { DictationState } from '../shared/dictation'
import { floatingType, floatOverFullScreen } from './float'

const PILL_W = 248
const PILL_H = 54
const BACKGROUND = process.env.CAKAPP_BACKGROUND === '1'

/**
 * Floating non-activating overlay pill for Dictation:
 * displays spinner while loading speech model, live mic waveform while listening,
 * and brief feedback when copied-only or failed, without stealing focus from the target app.
 */
export function createDictationOverlay(opts: { os: string }) {
  let win: BrowserWindow | undefined
  let hideTimer: NodeJS.Timeout | undefined
  let shown = false

  const positionWindow = (w: BrowserWindow) => {
    const cursor = screen.getCursorScreenPoint()
    const { workArea } = screen.getDisplayNearestPoint(cursor)
    const x = Math.round(workArea.x + (workArea.width - PILL_W) / 2)
    const y = Math.round(workArea.y + workArea.height - PILL_H - 28)
    w.setBounds({ x, y, width: PILL_W, height: PILL_H })
  }

  const ensureWindow = (): BrowserWindow => {
    if (win && !win.isDestroyed()) return win
    const w = new BrowserWindow({
      width: PILL_W,
      height: PILL_H,
      type: floatingType(opts.os, 'panel'),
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
      acceptFirstMouse: false,
      show: false,
      webPreferences: {
        preload: join(__dirname, '../preload/index.cjs'),
        sandbox: false,
        backgroundThrottling: false,
      },
    })
    floatOverFullScreen(w)
    w.setIgnoreMouseEvents(true, { forward: true })
    const hash = 'dictation'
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

  const hideNow = () => {
    clearTimeout(hideTimer)
    hideTimer = undefined
    if (win && !win.isDestroyed() && shown) {
      shown = false
      win.hide()
    }
  }

  return {
    update(state: DictationState) {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('dictation:state', state)
      }
      if (BACKGROUND) return

      clearTimeout(hideTimer)
      hideTimer = undefined

      if (state.phase === 'idle') {
        hideNow()
        return
      }

      if (state.phase === 'done') {
        // Brief flash or hide immediately once text has been pasted seamlessly.
        hideNow()
        return
      }

      const w = ensureWindow()
      positionWindow(w)
      if (!shown) {
        shown = true
        w.showInactive()
      }

      if (state.phase === 'copied' || state.phase === 'error') {
        hideTimer = setTimeout(hideNow, 2200)
      }
    },
    destroy() {
      clearTimeout(hideTimer)
      hideTimer = undefined
      if (win && !win.isDestroyed()) win.destroy()
      win = undefined
      shown = false
    },
  }
}
