/**
 * Obsidian plugin for syncing Cakapp meetings (notes, transcripts, and audio recordings)
 * into a vault folder while preserving user-added YAML frontmatter properties.
 */

export interface ObsidianPluginSettings {
  sourceFolder: string
  targetVaultFolder: string
  includeAudio: boolean
  preserveUserProperties: boolean
}

export const DEFAULT_OBSIDIAN_SETTINGS: ObsidianPluginSettings = {
  sourceFolder: '',
  targetVaultFolder: 'Cakapp Meetings',
  includeAudio: true,
  preserveUserProperties: true,
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

export function mergeObsidianFrontmatter(incomingMarkdown: string, existingMarkdown?: string | null): string {
  if (!existingMarkdown) return incomingMarkdown
  const existingMatch = FRONTMATTER_RE.exec(existingMarkdown)
  if (!existingMatch) return incomingMarkdown

  const existingLines = existingMatch[1].split(/\r?\n/)
  const incomingMatch = FRONTMATTER_RE.exec(incomingMarkdown)
  const body = incomingMatch ? incomingMarkdown.replace(FRONTMATTER_RE, '') : incomingMarkdown

  const existingKeys = new Map<string, string[]>()
  let curKey = ''
  for (const line of existingLines) {
    const m = /^([A-Za-z0-9_.-]+)\s*:/.exec(line)
    if (m) {
      curKey = m[1]
      existingKeys.set(curKey, [line])
    } else if (curKey) {
      existingKeys.get(curKey)!.push(line)
    }
  }

  if (!incomingMatch) {
    return `---\n${existingLines.join('\n')}\n---\n\n${body.replace(/^\r?\n+/, '')}`
  }

  const incomingBlock = incomingMatch[1]
  const incomingKeyNames = new Set(
    incomingBlock
      .split(/\r?\n/)
      .map((l) => /^([A-Za-z0-9_.-]+)\s*:/.exec(l)?.[1]?.toLowerCase())
      .filter((k): k is string => !!k),
  )

  const preserved: string[] = []
  for (const [k, rawLines] of existingKeys) {
    if (!incomingKeyNames.has(k.toLowerCase())) {
      preserved.push(...rawLines)
    }
  }

  if (!preserved.length) return incomingMarkdown
  return `---\n${incomingBlock}\n${preserved.join('\n')}\n---\n\n${body.replace(/^\r?\n+/, '')}`
}

/**
 * Minimal runtime plugin class compatible with Obsidian's desktop Plugin host API.
 */
export default class CakappSyncPlugin {
  app: any
  settings: ObsidianPluginSettings = { ...DEFAULT_OBSIDIAN_SETTINGS }

  async onload(): Promise<void> {
    const saved = (await (this as any).loadData?.()) ?? {}
    this.settings = { ...DEFAULT_OBSIDIAN_SETTINGS, ...saved }

    ;(this as any).addCommand?.({
      id: 'sync-cakapp-meetings',
      name: 'Sync Cakapp meetings into vault',
      callback: () => { void this.syncMeetings() },
    })
  }

  async syncMeetings(): Promise<{ synced: number }> {
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const src = this.settings.sourceFolder.trim()
    if (!src) return { synced: 0 }

    let synced = 0
    const walk = async (dir: string, rel = '') => {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        const srcPath = path.join(dir, entry.name)
        const relPath = rel ? `${rel}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          if (entry.name === 'audio' && !this.settings.includeAudio) continue
          await walk(srcPath, relPath)
        } else if (entry.isFile() && /\.(md|m4a|ogg|wav|mp3|webm)$/i.test(entry.name)) {
          const vaultPath = path.posix.join(this.settings.targetVaultFolder, relPath)
          const folder = path.posix.dirname(vaultPath)
          if (folder && folder !== '.' && !(await this.app?.vault?.adapter?.exists?.(folder))) {
            await this.app?.vault?.createFolder?.(folder).catch(() => {})
          }
          if (entry.name.endsWith('.md')) {
            const incoming = await fs.readFile(srcPath, 'utf8')
            const existing = (await this.app?.vault?.adapter?.exists?.(vaultPath))
              ? await this.app?.vault?.adapter?.read?.(vaultPath)
              : null
            const merged = this.settings.preserveUserProperties
              ? mergeObsidianFrontmatter(incoming, existing)
              : incoming
            await this.app?.vault?.adapter?.write?.(vaultPath, merged)
            synced++
          } else {
            const buf = await fs.readFile(srcPath)
            await this.app?.vault?.adapter?.writeBinary?.(vaultPath, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
          }
        }
      }
    }

    await walk(src)
    return { synced }
  }
}
