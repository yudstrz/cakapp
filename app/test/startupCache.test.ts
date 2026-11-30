import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cachedGpuProbe, clearStaleCachesOnUpdate } from '../src/main/startupCache'

const dirs: string[] = []
const makeDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cakapp-startup-cache-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('clearStaleCachesOnUpdate', () => {
  it('clears Chromium caches and gpu-probe.json when version changes, then skips same version', () => {
    const dir = makeDir()
    for (const sub of ['Cache', 'Code Cache', 'GPUCache', 'DawnWebGPUCache', 'meetings']) {
      mkdirSync(join(dir, sub), { recursive: true })
      writeFileSync(join(dir, sub, 'data.bin'), 'x')
    }
    writeFileSync(join(dir, 'gpu-probe.json'), '{}')
    writeFileSync(join(dir, 'app-version.txt'), '1.0.11')

    expect(clearStaleCachesOnUpdate(dir, '1.0.12')).toBe(true)
    expect(existsSync(join(dir, 'Cache'))).toBe(false)
    expect(existsSync(join(dir, 'Code Cache'))).toBe(false)
    expect(existsSync(join(dir, 'GPUCache'))).toBe(false)
    expect(existsSync(join(dir, 'DawnWebGPUCache'))).toBe(false)
    expect(existsSync(join(dir, 'gpu-probe.json'))).toBe(false)
    // User data folders must never be touched.
    expect(existsSync(join(dir, 'meetings', 'data.bin'))).toBe(true)
    expect(readFileSync(join(dir, 'app-version.txt'), 'utf8')).toBe('1.0.12')

    // Re-create Cache and verify same version does not purge it.
    mkdirSync(join(dir, 'GPUCache'), { recursive: true })
    expect(clearStaleCachesOnUpdate(dir, '1.0.12')).toBe(false)
    expect(existsSync(join(dir, 'GPUCache'))).toBe(true)
  })
})

describe('cachedGpuProbe', () => {
  it('caches non-null probe results per version and hardware key', async () => {
    const dir = makeDir()
    const file = join(dir, 'gpu-probe.json')
    const probe = { gpuType: 'vulkan', vramTotalGB: 8, unifiedGB: 0, gpuNames: ['GTX 1650'] }
    const probeFn = vi.fn(async () => probe)

    expect(await cachedGpuProbe(file, '1.0.12', 'ryzen:16', probeFn)).toEqual(probe)
    expect(probeFn).toHaveBeenCalledTimes(1)

    // Second launch with same version and hardware skips spawning probeFn.
    expect(await cachedGpuProbe(file, '1.0.12', 'ryzen:16', probeFn)).toEqual(probe)
    expect(probeFn).toHaveBeenCalledTimes(1)

    // Different version re-probes.
    expect(await cachedGpuProbe(file, '1.0.13', 'ryzen:16', probeFn)).toEqual(probe)
    expect(probeFn).toHaveBeenCalledTimes(2)
  })
})
