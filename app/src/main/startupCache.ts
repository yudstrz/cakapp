import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { GpuProbe } from './hardware'

const STALE_CACHE_DIRS = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'ShaderCache',
  'GrShaderCache',
  'GPUPersistentCache',
] as const

const VERSION_FILE = 'app-version.txt'

/**
 * Purge Chromium GPU/shader/code caches and cached GPU probe results whenever the app version changes
 * so updating Electron/Cakapp builds never boots with stale shader or bytecode caches.
 */
export function clearStaleCachesOnUpdate(userDir: string, currentVersion: string): boolean {
  const version = currentVersion.trim()
  if (!version) return false
  const marker = join(userDir, VERSION_FILE)
  let previous = ''
  try {
    if (existsSync(marker)) previous = readFileSync(marker, 'utf8').trim()
  } catch {}
  if (previous === version) return false

  for (const dir of STALE_CACHE_DIRS) {
    try {
      rmSync(join(userDir, dir), { recursive: true, force: true })
    } catch {}
  }
  try {
    rmSync(join(userDir, 'gpu-probe.json'), { force: true })
  } catch {}
  try {
    mkdirSync(userDir, { recursive: true })
    writeFileSync(marker, version)
  } catch {}
  return true
}

type CachedProbeEntry = {
  version: string
  hardwareKey: string
  probe: GpuProbe
}

/**
 * Reuse the last successful GPU probe for the same app version and hardware signature so subsequent
 * launches reach ready immediately without spawning the Vulkan probe child process every time.
 */
export async function cachedGpuProbe(
  file: string,
  version: string,
  hardwareKey: string,
  probeFn: () => Promise<GpuProbe | null>,
): Promise<GpuProbe | null> {
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<CachedProbeEntry>
      if (
        parsed.version === version &&
        parsed.hardwareKey === hardwareKey &&
        parsed.probe &&
        typeof parsed.probe === 'object'
      ) {
        return parsed.probe
      }
    }
  } catch {}

  const fresh = await probeFn()
  if (fresh) {
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify({ version, hardwareKey, probe: fresh }))
    } catch {}
  }
  return fresh
}
