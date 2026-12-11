import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Windows releases verify vc_redist.x64.exe Authenticode signature and native helper binaries; code signing awaits secrets.
const root = join(__dirname, '../..')
const release = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8')

describe('Windows signing', () => {
  it('release.yml verifies native helpers and Microsoft Authenticode signature on vc_redist.x64.exe', () => {
    expect(release).toContain('Verify the native helpers are real binaries')
    expect(release).toContain('Get-AuthenticodeSignature')
    expect(release).toContain('*Microsoft Corporation*')
    expect(release).toContain("CSC_IDENTITY_AUTO_DISCOVERY: 'false'")
  })
  it("keeps native library signing extensions configured in electron-builder.yml", () => {
    const builder = readFileSync(join(root, 'app/electron-builder.yml'), 'utf8')
    expect(builder).toMatch(/signExts: \[".dll", ".node"\]/)
  })
})
