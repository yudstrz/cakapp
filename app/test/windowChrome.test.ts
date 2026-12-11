import { expect, it } from 'vitest'
import { titleBarOverlay, windowChrome } from '../src/main/windowChrome'

it('a Mac keeps its inset traffic lights and native glass, exactly as before', () => {
  expect(windowChrome('darwin', false)).toEqual({ titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 20 }, backgroundColor: '#F6F8FB', vibrancy: 'under-window', visualEffectState: 'active' })
  expect(windowChrome('darwin', true)).toMatchObject({ backgroundColor: '#0B111A' })
})

it('Windows and Linux: no title or menu bar; the system draws its window buttons over the top right, in the sidebar colours', () => {
  for (const os of ['win32', 'linux']) {
    expect(windowChrome(os, false)).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: { color: '#EDF2F8', symbolColor: '#0F172A', height: 52 }, autoHideMenuBar: true, backgroundColor: '#EDF2F8' })
    expect(windowChrome(os, true)).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: { color: '#111824', symbolColor: '#F1F5F9', height: 52 }, autoHideMenuBar: true, backgroundColor: '#111824' })
  }
  expect(titleBarOverlay(true)).toEqual({ color: '#111824', symbolColor: '#F1F5F9', height: 52 })
})
