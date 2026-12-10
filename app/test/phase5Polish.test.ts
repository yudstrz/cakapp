import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  classifyLocalNetworkError,
  createIphonePairingService,
  networkSignature,
  realHostDisplayName,
} from '../src/main/iphonePairing'
import { hasMacNotch, notchIndicatorBounds } from '../src/main/notch'
import { writeLog } from '../src/main/log'
import { IphoneSettings } from '../src/renderer/src/components/IphoneSettings'
import { NotchIndicator } from '../src/renderer/src/windows/NotchIndicator'

const dirs: string[] = []
const makeDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'cakapp-p5-'))
  dirs.push(d)
  return d
}

afterEach(() => {
  vi.unstubAllGlobals()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Phase 5: iPhone Pairing & Local Network', () => {
  it('persists paired iPhones across restarts, strips .local from Mac name, and trashes iPhone recordings', () => {
    const dir = makeDir()
    const file = join(dir, 'iphone-pairing.json')
    const trashed: string[] = []

    const svc1 = createIphonePairingService({
      file,
      hostName: () => 'Yuda-MacBook-Pro.local',
      os: 'darwin',
      fake: true,
      onTrashRecording: (id) => {
        trashed.push(id)
        return 'trashed'
      },
    })
    svc1.start()
    const paired = svc1.pairDevice({ id: 'iphone-1', name: "Yuda's iPhone", model: 'iPhone 16 Pro' })
    expect(paired.model).toBe('iPhone 16 Pro')
    const firstId = svc1.getState().pairingId

    // Simulate app update / restart loading same persisted file:
    const svc2 = createIphonePairingService({
      file,
      hostName: () => "Yuda's MacBook Pro",
      os: 'darwin',
      fake: true,
      onTrashRecording: (id) => {
        trashed.push(id)
        return 'trashed'
      },
    })
    expect(svc2.getState().pairingId).toBe(firstId)
    expect(svc2.getState().devices[0].model).toBe('iPhone 16 Pro')
    expect(realHostDisplayName('MacBook-Pro.local', 'MacBook-Pro.local')).toBe('MacBook-Pro')
    expect(svc2.trashRecording('iphone-rec-99')).toBe('trashed')
    expect(trashed).toEqual(['iphone-rec-99'])
  })

  it('detects Local Network permission blocks and Wi-Fi interface changes', () => {
    const perm = classifyLocalNetworkError(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }))
    expect(perm.blocked).toBe(true)
    expect(perm.message).toContain('Local Network')

    const wifiA = networkSignature({
      en0: [{ address: '192.168.1.42', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '192.168.1.42/24' }],
    })
    const wifiB = networkSignature({
      en0: [{ address: '10.0.4.19', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '10.0.4.19/24' }],
    })
    expect(wifiA).not.toBe(wifiB)
  })

  it('renders IphoneSettings and NotchIndicator components safely', () => {
    vi.stubGlobal('window', { cakapp: { iphone: undefined, widget: undefined } })
    expect(renderToStaticMarkup(createElement(IphoneSettings))).toBe('')
    expect(renderToStaticMarkup(createElement(NotchIndicator))).toContain('notch-indicator-idle')
  })
})

describe('Phase 5: Mac notch indicator & resilient logging', () => {
  it('identifies Mac notched displays and computes top-center bounds', () => {
    const notched = {
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      workArea: { x: 0, y: 38, width: 1512, height: 944 },
    }
    const standard = {
      bounds: { x: 0, y: 0, width: 1280, height: 800 },
      workArea: { x: 0, y: 25, width: 1280, height: 775 },
    }
    expect(hasMacNotch(notched, 'darwin')).toBe(true)
    expect(hasMacNotch(notched, 'win32')).toBe(false)
    expect(hasMacNotch(standard, 'darwin')).toBe(false)

    const b = notchIndicatorBounds(notched)
    expect(b.y).toBe(3)
    expect(b.x).toBeGreaterThan(600)
  })

  it('keeps writing to main.log cleanly when cap is reached without throwing on rotation', () => {
    const dir = makeDir()
    const logFile = join(dir, 'main.log')
    writeFileSync(logFile, 'x'.repeat(200))
    writeLog(logFile, 'new line\n', 100)
    expect(existsSync(logFile)).toBe(true)
    expect(readFileSync(logFile, 'utf8')).toContain('new line')
  })
})
