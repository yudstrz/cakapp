import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findMissingVcRuntimeDlls, VC_RUNTIME_DLLS } from '../src/main/vcRuntime'

describe('vcRuntime', () => {
  it('detects missing VC++ runtime DLLs and passes when all are present', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cakapp-vcr-'))
    try {
      expect(findMissingVcRuntimeDlls([dir])).toEqual([...VC_RUNTIME_DLLS])
      for (const dll of VC_RUNTIME_DLLS) writeFileSync(join(dir, dll), '')
      expect(findMissingVcRuntimeDlls([dir])).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
