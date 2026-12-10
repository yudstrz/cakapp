import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import os from 'node:os'
import { dirname } from 'node:path'

export type PairedIphoneDevice = {
  id: string
  name: string
  model: string
  pairedAt: number
  lastSeen: number
}

export type IphonePairingState = {
  pairingId: string
  hostName: string
  pairingCode: string
  networkKey: string
  devices: PairedIphoneDevice[]
  localNetworkBlocked: boolean
  errorMessage?: string
  port?: number
}

type PersistedPairing = {
  pairingId: string
  pairingCode: string
  devices: PairedIphoneDevice[]
}

/**
 * Resolves the user-facing Mac/PC name (preferring Computer Name over router/network `.local` hostnames).
 */
export function realHostDisplayName(realComputerName: string, rawHostname = os.hostname()): string {
  const cleanReal = realComputerName.replace(/\s+/g, ' ').trim()
  if (cleanReal && !/\.local$/i.test(cleanReal)) return cleanReal
  const cleanHost = rawHostname
    .replace(/\.local\.?$/i, '')
    .replace(/-\d+$/, '')
    .replace(/-/g, ' ')
    .trim()
  return cleanReal.replace(/\.local\.?$/i, '') || cleanHost || 'My Computer'
}

/**
 * Classifies network bind / reachability errors to identify when macOS Local Network permission
 * is blocking iPhone discovery after an app update or fresh install.
 */
export function classifyLocalNetworkError(err: unknown): { blocked: boolean; message?: string } {
  const code = err && typeof err === 'object' ? String((err as { code?: unknown }).code ?? '') : ''
  const msg = err instanceof Error ? err.message : String(err ?? '')
  if (
    code === 'EPERM' ||
    code === 'EACCES' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'ENETDOWN' ||
    /local network|operation not permitted/i.test(msg)
  ) {
    return {
      blocked: true,
      message:
        'Local Network permission is blocking iPhone pairing. Allow Cakapp in System Settings → Privacy & Security → Local Network.',
    }
  }
  return { blocked: false, message: msg || undefined }
}

/**
 * Produces a stable fingerprint of active non-internal IPv4/IPv6 network interfaces
 * so Wi-Fi switches trigger automatic re-advertisement.
 */
export function networkSignature(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string {
  const addrs: string[] = []
  for (const [name, list] of Object.entries(interfaces)) {
    if (!list) continue
    for (const info of list) {
      if (info.internal) continue
      addrs.push(`${name}:${info.family}:${info.address}`)
    }
  }
  addrs.sort()
  return createHash('sha1').update(addrs.join('|')).digest('hex').slice(0, 12)
}

function makeCode(seed: string): string {
  const hash = createHash('sha256').update(seed).digest()
  const num = (hash.readUInt32BE(0) % 900000) + 100000
  return String(num)
}

export function createIphonePairingService(deps: {
  file: string
  hostName: () => string
  os: string
  fake?: boolean
  onStateChange?: (state: IphonePairingState) => void
  onTrashRecording?: (id: string) => boolean | 'trashed' | 'missing' | string
}) {
  let persisted: PersistedPairing
  try {
    const raw = existsSync(deps.file) ? (JSON.parse(readFileSync(deps.file, 'utf8')) as Partial<PersistedPairing>) : null
    if (raw?.pairingId && raw?.pairingCode) {
      persisted = {
        pairingId: raw.pairingId,
        pairingCode: raw.pairingCode,
        devices: Array.isArray(raw.devices) ? raw.devices : [],
      }
    } else {
      throw new Error('init')
    }
  } catch {
    const pairingId = randomBytes(12).toString('hex')
    persisted = { pairingId, pairingCode: makeCode(pairingId), devices: [] }
  }

  const save = () => {
    try {
      mkdirSync(dirname(deps.file), { recursive: true })
      const tmp = `${deps.file}.tmp`
      writeFileSync(tmp, JSON.stringify(persisted, null, 2))
      renameSync(tmp, deps.file)
    } catch {
      /* ignore write races */
    }
  }

  let networkKey = deps.fake ? 'fake-wifi' : networkSignature()
  let localNetworkBlocked = false
  let errorMessage: string | undefined
  let server: Server | undefined
  let port: number | undefined
  let pollTimer: NodeJS.Timeout | undefined

  const getState = (): IphonePairingState => ({
    pairingId: persisted.pairingId,
    hostName: realHostDisplayName(deps.hostName()),
    pairingCode: persisted.pairingCode,
    networkKey,
    devices: persisted.devices,
    localNetworkBlocked,
    ...(errorMessage ? { errorMessage } : {}),
    ...(port !== undefined ? { port } : {}),
  })

  const notify = () => deps.onStateChange?.(getState())

  const startServer = async () => {
    if (deps.fake) return
    if (server) {
      await new Promise<void>((r) => server!.close(() => r()))
      server = undefined
      port = undefined
    }
    try {
      const s = createServer((req, res) => {
        if (req.url === '/pair/info') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              pairingId: persisted.pairingId,
              hostName: realHostDisplayName(deps.hostName()),
              networkKey,
            }),
          )
          return
        }
        res.writeHead(404)
        res.end()
      })
      await new Promise<void>((resolve, reject) => {
        s.once('error', reject)
        s.listen(0, '0.0.0.0', () => {
          s.off('error', reject)
          const addr = s.address()
          port = typeof addr === 'object' && addr ? addr.port : undefined
          resolve()
        })
      })
      server = s
      localNetworkBlocked = false
      errorMessage = undefined
    } catch (err) {
      const classified = classifyLocalNetworkError(err)
      localNetworkBlocked = classified.blocked
      errorMessage = classified.message
    }
    notify()
  }

  const refreshNetwork = async (force = false) => {
    const nextKey = deps.fake ? networkKey : networkSignature()
    if (!force && nextKey === networkKey && server) return getState()
    networkKey = nextKey
    await startServer()
    return getState()
  }

  const pairDevice = (device: { id?: string; name: string; model: string }): PairedIphoneDevice => {
    const now = Date.now()
    const cleanName = device.name.trim() || 'iPhone'
    const cleanModel = device.model.trim() || 'iPhone'
    const id = device.id?.trim() || randomBytes(8).toString('hex')
    const idx = persisted.devices.findIndex((d) => d.id === id)
    const entry: PairedIphoneDevice = {
      id,
      name: cleanName,
      model: cleanModel,
      pairedAt: idx >= 0 ? persisted.devices[idx].pairedAt : now,
      lastSeen: now,
    }
    if (idx >= 0) persisted.devices[idx] = entry
    else persisted.devices.push(entry)
    save()
    notify()
    return entry
  }

  const unpairDevice = (id: string): boolean => {
    const before = persisted.devices.length
    persisted.devices = persisted.devices.filter((d) => d.id !== id)
    if (persisted.devices.length === before) return false
    save()
    notify()
    return true
  }

  const start = () => {
    save()
    if (!deps.fake) {
      void startServer()
      pollTimer = setInterval(() => {
        const next = networkSignature()
        if (next !== networkKey) {
          void refreshNetwork(true)
        }
      }, 15_000)
      pollTimer.unref?.()
    }
  }

  const stop = () => {
    clearInterval(pollTimer)
    pollTimer = undefined
    server?.close()
    server = undefined
    port = undefined
  }

  return {
    start,
    stop,
    getState,
    refreshNetwork,
    pairDevice,
    unpairDevice,
    trashRecording(meetingId: string) {
      return deps.onTrashRecording?.(meetingId) ?? false
    },
  }
}
