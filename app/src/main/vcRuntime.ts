import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** DLLs dynamically linked by node-llama-cpp on Windows (vcruntime140, vcruntime140_1, msvcp140). */
export const VC_RUNTIME_DLLS = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'] as const
export const VC_REDIST_URL = 'https://aka.ms/vs/17/release/vc_redist.x64.exe'

/**
 * Returns any required Visual C++ 2015-2022 Redistributable (x64) DLLs missing from Windows
 * system directories or next to the executable. Always empty on non-Windows unless dirs are given.
 */
export function findMissingVcRuntimeDlls(searchDirs?: string[]): string[] {
  if (!searchDirs && process.platform !== 'win32') return []
  const dirs = searchDirs ?? [
    dirname(process.execPath),
    join(process.env.SystemRoot || 'C:\\Windows', 'System32'),
  ]
  return VC_RUNTIME_DLLS.filter((dll) => !dirs.some((d) => existsSync(join(d, dll))))
}
