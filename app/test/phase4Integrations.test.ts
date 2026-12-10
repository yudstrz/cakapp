import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openStore } from '../src/main/store'
import {
  fetchGranolaConnectMeetings,
  importGranolaMeetings,
  parseGranolaFolder,
} from '../src/main/granolaImport'
import { mergePreservedFrontmatter } from '../src/shared/frontmatter'
import CakappSyncPlugin, { mergeObsidianFrontmatter } from '../../packages/obsidian-plugin/src/main'
// @ts-expect-error ESM workspace helper module
import { resolveProfileDir } from '../../packages/mcp/src/bridge.mjs'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Phase 4: Granola import (folder & Connect)', () => {
  it('imports Granola export folders including attendees, transcripts, and notes-only meetings without duplicates', () => {
    const dir = makeTempDir('cakapp-granola-')
    writeFileSync(
      join(dir, 'cache-v3.json'),
      JSON.stringify({
        cache: JSON.stringify({
          state: {
            documents: {
              'doc-1': {
                id: 'doc-1',
                title: 'Weekly Product Sync',
                created_at: '2026-12-01T09:00:00Z',
                attendees: [{ name: 'Riley Okafor', email: 'riley@acme.com' }],
                notes_markdown: '### Decisions\n- Launch Friday',
              },
              'doc-2': {
                id: 'doc-2',
                title: 'Notes Only 1:1',
                created_at: '2026-12-02T11:00:00Z',
                attendees: ['alex@acme.com'],
                notes_plain: 'Quick check-in notes with no audio transcript.',
              },
            },
            transcripts: {
              'doc-1': [
                { text: 'Let us launch on Friday.', source: 'system', speaker: 'Riley Okafor', start_ms: 0, end_ms: 2500 },
              ],
            },
          },
        }),
      }),
    )

    const items = parseGranolaFolder(dir)
    expect(items).toHaveLength(2)

    const store = openStore(':memory:')
    const first = importGranolaMeetings(store, items)
    expect(first).toEqual({ ok: true, added: 2, skipped: 0, total: 2 })

    // Re-importing the same folder skips duplicates idempotently.
    const second = importGranolaMeetings(store, items)
    expect(second).toEqual({ ok: true, added: 0, skipped: 2, total: 2 })

    const imported = store.meetingFromSource('granola', 'doc-1')
    expect(imported?.title).toBe('Weekly Product Sync')
    expect(store.segments(imported!.id)).toHaveLength(1)
    expect(store.meetingFromSource('granola', 'doc-2')?.title).toBe('Notes Only 1:1')
  })

  it('fetches full history and transcripts from Granola Connect API', async () => {
    const fakeFetch: typeof fetch = (async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes('get-documents')) {
        return new Response(
          JSON.stringify({
            docs: [
              {
                id: 'api-doc-1',
                title: 'Architecture Review',
                created_at: '2026-12-03T15:00:00Z',
                notes_markdown: 'Confirmed migration plan.',
              },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify([{ text: 'Migration starts Monday.', speaker: 'Sam', start_ms: 0, end_ms: 2000 }]),
        { status: 200 },
      )
    }) as typeof fetch

    const items = await fetchGranolaConnectMeetings('tok_secret', fakeFetch)
    expect(items).toHaveLength(1)
    expect(items[0].sourceId).toBe('api-doc-1')
    expect(items[0].transcript?.[0]?.text).toBe('Migration starts Monday.')
  })
})

describe('Phase 4: Obsidian frontmatter preservation, Obsidian plugin & npx MCP bridge', () => {
  it('preserves user-added YAML frontmatter properties across Markdown updates', () => {
    const existing = [
      '---',
      'tags:',
      '  - meeting',
      '  - roadmap',
      'project: Apollo',
      'reviewed: true',
      '---',
      '',
      '# Old heading',
    ].join('\n')

    const generated = '# Weekly Product Sync\n\n### Summary\n- Ready to launch.\n'
    const merged = mergePreservedFrontmatter(generated, existing)
    expect(merged).toContain('project: Apollo')
    expect(merged).toContain('reviewed: true')
    expect(merged).toContain('  - roadmap')
    expect(merged).toContain('# Weekly Product Sync')

    expect(mergeObsidianFrontmatter('---\nsource: cakapp\n---\n\n# Note', existing)).toContain('project: Apollo')
  })

  it('syncs Markdown notes and playable audio files into Obsidian vault preserving properties', async () => {
    const src = makeTempDir('cakapp-obsidian-src-')
    mkdirSync(join(src, 'audio'), { recursive: true })
    writeFileSync(join(src, 'Standup.md'), '---\ntitle: Standup\n---\n\n# Standup\n\n[mic](audio/Standup-me.m4a)\n')
    writeFileSync(join(src, 'audio', 'Standup-me.m4a'), Buffer.from('fake-audio'))

    const files = new Map<string, string | ArrayBuffer>([
      ['Cakapp Meetings/Standup.md', '---\nproject: Core\nstatus: reviewed\n---\n\n# Standup'],
    ])
    const plugin = new CakappSyncPlugin()
    plugin.settings.sourceFolder = src
    plugin.app = {
      vault: {
        createFolder: async () => {},
        adapter: {
          exists: async (p: string) => files.has(p),
          read: async (p: string) => String(files.get(p) ?? ''),
          write: async (p: string, data: string) => { files.set(p, data) },
          writeBinary: async (p: string, data: ArrayBuffer) => { files.set(p, data) },
        },
      },
    }

    const res = await plugin.syncMeetings()
    expect(res.synced).toBe(1)
    const syncedMd = String(files.get('Cakapp Meetings/Standup.md'))
    expect(syncedMd).toContain('project: Core')
    expect(syncedMd).toContain('status: reviewed')
    expect(syncedMd).toContain('[mic](audio/Standup-me.m4a)')
    expect(files.has('Cakapp Meetings/audio/Standup-me.m4a')).toBe(true)
  })

  it('resolves MCP profile dirs consistently for Mac, Windows, and Linux', () => {
    expect(resolveProfileDir({}, 'darwin', '/Users/test')).toBe(join('/Users/test', 'Library', 'Application Support', 'Cakapp'))
    expect(resolveProfileDir({ APPDATA: 'C:\\Users\\test\\AppData\\Roaming' }, 'win32', 'C:\\Users\\test')).toBe(
      join('C:\\Users\\test\\AppData\\Roaming', 'Cakapp'),
    )
    expect(resolveProfileDir({ XDG_CONFIG_HOME: '/home/test/.config' }, 'linux', '/home/test')).toBe(
      join('/home/test/.config', 'Cakapp'),
    )
  })
})
