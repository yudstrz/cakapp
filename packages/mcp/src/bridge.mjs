import { existsSync, readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Resolves Cakapp's profile directory where mcp.sock / mcp.pipe / mcp-launch are published.
 */
export function resolveProfileDir(env = process.env, platform = process.platform, home = homedir()) {
  if (env.CAKAPP_USER_DATA) return env.CAKAPP_USER_DATA
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Cakapp')
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Cakapp')
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Cakapp')
}

export function resolveMcpEndpoint(profileDir, platform = process.platform) {
  if (platform === 'win32') {
    const pipeFile = join(profileDir, 'mcp.pipe')
    if (existsSync(pipeFile)) {
      const pipe = readFileSync(pipeFile, 'utf8').trim()
      if (pipe) return pipe
    }
    return null
  }
  const sock = join(profileDir, 'mcp.sock')
  return existsSync(sock) ? sock : null
}

function launchCakappHidden(profileDir, platform = process.platform) {
  if (platform === 'darwin') {
    const child = spawn('open', ['-g', '-a', 'Cakapp', '--args', '--hidden'], {
      detached: true,
      stdio: 'ignore',
    })
    child.unref()
    return true
  }
  const launchFile = join(profileDir, 'mcp-launch')
  if (!existsSync(launchFile)) return false
  const cmd = readFileSync(launchFile, 'utf8').trim()
  if (!cmd) return false
  const child = spawn(cmd, ['--hidden'], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  })
  child.unref()
  return true
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Resilient stdio <-> Unix socket / Windows named pipe bridge:
 * launches Cakapp in the background when closed and reconnects transparently across restarts/updates.
 */
export function createMcpStdioBridge(opts = {}) {
  const platform = opts.platform ?? process.platform
  const profileDir = opts.profileDir ?? resolveProfileDir(process.env, platform)
  const stdin = opts.stdin ?? process.stdin
  const stdout = opts.stdout ?? process.stdout

  let socket = null
  let connecting = false
  let stopped = false
  let launched = false
  const pendingOut = []

  const connect = async () => {
    if (connecting || stopped || socket) return
    connecting = true
    try {
      for (let attempt = 0; attempt < 30 && !stopped; attempt++) {
        const endpoint = resolveMcpEndpoint(profileDir, platform)
        if (endpoint) {
          const connected = await new Promise((resolve) => {
            const s = createConnection(endpoint)
            s.setEncoding('utf8')
            const onErr = () => {
              s.destroy()
              resolve(null)
            }
            s.once('error', onErr)
            s.once('connect', () => {
              s.off('error', onErr)
              resolve(s)
            })
          })
          if (connected) {
            socket = connected
            connected.on('data', (chunk) => stdout.write(chunk))
            connected.on('close', () => {
              if (socket === connected) socket = null
              if (!stopped) setTimeout(() => void connect(), 600).unref?.()
            })
            connected.on('error', () => {
              if (socket === connected) socket = null
            })
            while (pendingOut.length && socket && !socket.destroyed) {
              socket.write(pendingOut.shift())
            }
            return
          }
        }
        if (!launched) {
          launched = launchCakappHidden(profileDir, platform)
        }
        await sleep(300)
      }
    } finally {
      connecting = false
    }
  }

  return {
    start() {
      stdin.setEncoding('utf8')
      let buf = ''
      stdin.on('data', (chunk) => {
        buf += chunk
        let idx
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx + 1)
          buf = buf.slice(idx + 1)
          if (socket && !socket.destroyed) socket.write(line)
          else {
            pendingOut.push(line)
            void connect()
          }
        }
      })
      stdin.on('end', () => {
        stopped = true
        socket?.end()
      })
      void connect()
    },
    stop() {
      stopped = true
      socket?.destroy()
      socket = null
    },
  }
}
