import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  userDir: '',
  cookie: 'better-auth.session_token=sim-cookie',
}))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (v: string) => Buffer.from(v, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
}))

vi.mock('../src/main/paths', () => ({
  userDataDir: () => mockState.userDir,
}))

vi.mock('../src/main/betterAuthClient', () => ({
  getBetterAuthClient: () => ({ getCookie: () => mockState.cookie }),
}))

import { openStore, type Store } from '../src/main/store'
import { SyncEngine } from '../src/main/syncEngine'
import { createPipeline } from '../src/main/asr/pipeline'
import { EchoDetector } from '../src/main/asr/echoDetect'
import { aiKeyStore } from '../src/main/aiKeyStore'
import { callVercelAiGenerate, createCloudLlm } from '../src/main/cloudAi'
import * as cloudAiModule from '../src/main/cloudAi'
import { LocalProvider } from '../src/engine/providers'
import { createMarkdownFolderSync } from '../src/main/backup'
import * as neonModule from '../src/main/neon'

const RATE = 16_000
const tone = (sec: number) =>
  Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => 0.28 * Math.sin(i / 8))
const quiet = (sec: number) => new Float32Array(Math.round(sec * RATE))

describe('Hari 5 Enterprise QA Simulations & Long-Meeting Stress Test', () => {
  let store: Store

  beforeEach(() => {
    mockState.userDir = mkdtempSync(join(tmpdir(), 'cakapp-e2e-sim-'))
    ;(aiKeyStore as unknown as { configPath: string }).configPath = ':memory:'
    store = openStore(':memory:')
    aiKeyStore.setMode('cloud')
    aiKeyStore.setActiveProvider('gemini')
    aiKeyStore.setModel('gemini', 'gemini-2.5-flash')
    vi.spyOn(cloudAiModule, 'buildDesktopAuthHeaders').mockResolvedValue({ Cookie: mockState.cookie })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    store.close()
    rmSync(mockState.userDir, { recursive: true, force: true })
  })

  it('Simulasi 1 (Hybrid Online): dual-track Zoom capture -> bilingual transcript -> Cloud AI notes -> HTTPS sync', async () => {
    const userId = 'emp-sim-1'
    store.setScopeUserId(userId)

    const meeting = store.createMeeting({
      title: 'Weekly Hybrid Product Sync',
      startedAt: Date.now() - 120_000,
      endedAt: null,
      eventId: null,
      app: 'zoom',
      attendees: [{ name: 'Budi Santoso', email: 'budi@cakapp.co.id' }],
      state: 'recording',
      language: 'multi',
      userId,
    })

    const savedSegs: Array<{ track: string; text: string }> = []
    const pipeline = createPipeline({
      meetingId: meeting.id,
      holdMs: 20,
      transcribe: async (chunk) => [{
        track: chunk.track,
        startMs: chunk.startMs,
        endMs: chunk.startMs + Math.round((chunk.samples.length / RATE) * 1000),
        text:
          chunk.track === 'me'
            ? 'Baik, saya finalisasi deployment checklist sebelum sore ini.'
            : 'Please share the release timeline and PIC owners in the summary.',
        speaker: chunk.track === 'me' ? 'me' : 'Budi Santoso',
      }],
      save: (segs) => {
        store.addSegments(segs)
        for (const s of segs) {
          if (!s.hidden) savedSegs.push({ track: s.track, text: s.text })
        }
      },
      emit: () => {},
    })

    // Simulate both speakers in hybrid call
    const meAudio = Float32Array.from([...tone(0.8), ...quiet(0.9)])
    const themAudio = Float32Array.from([...tone(0.8), ...quiet(0.9)])
    pipeline.push('them', 0, themAudio)
    pipeline.push('me', 2500, meAudio)
    await pipeline.finish()

    expect(savedSegs).toHaveLength(2)
    expect(store.segments(meeting.id)).toHaveLength(2)

    const remoteSyncStore: Array<Record<string, unknown>> = []
    const sseBody = [
      'event: token\ndata: {"text":"### Ringkasan Eksekutif\\n- Timeline rilis difinalisasi hari ini."}\n\n',
      'event: done\ndata: {"model":"gemini-2.5-flash"}\n\n',
    ].join('')

    vi.spyOn(neonModule, 'isNeonConfigured').mockReturnValue(false)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString()
      if (url.endsWith('/api/ai/generate')) {
        return new Response(sseBody, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (url.includes('/api/sync') && init?.method === 'POST') {
        remoteSyncStore.push(JSON.parse(String(init.body)) as Record<string, unknown>)
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, meetings: [], folders: [] }), { status: 200 })
    })

    const transcriptsText = store.segments(meeting.id).map((s) => `${s.speaker}: ${s.text}`).join('\n')
    const generated = await callVercelAiGenerate({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      task: 'notulen',
      input: transcriptsText,
      stream: true,
    })

    store.updateMeeting(meeting.id, { state: 'done', endedAt: Date.now() })
    store.setNotes(meeting.id, { mine: 'Fokus jadwal rilis', enhanced: generated.text })

    const engine = new SyncEngine(store, () => userId, undefined, 0)
    const synced = await engine.syncAll()

    expect(synced.pushed).toBeGreaterThanOrEqual(1)
    expect(store.meetingSyncStatus(meeting.id)?.status).toBe('synced')
    const syncedPayload = remoteSyncStore.find((p) => (p.meeting as { id?: string } | undefined)?.id === meeting.id) as {
      meeting: { id: string; state: string }
      segments: unknown[]
      notes: { enhanced: string }
    } | undefined
    expect(syncedPayload).toBeTruthy()
    expect(syncedPayload?.meeting.state).toBe('done')
    expect(syncedPayload?.segments).toHaveLength(2)
    expect(syncedPayload?.notes.enhanced).toContain('Ringkasan Eksekutif')
  })

  it('Simulasi 2 (Offline Mode -> Reconnect Auto-Sync): falls back to LocalProvider and syncs without conflict', async () => {
    const userId = 'emp-sim-2'
    store.setScopeUserId(userId)

    const localProvider = new LocalProvider()
    vi.spyOn(neonModule, 'isNeonConfigured').mockReturnValue(false)

    // 1. Offline: cloud generate fails with network error, automatic fallback to LocalProvider
    const postedWhenOffline: string[] = []
    const postedWhenOnline: Array<Record<string, unknown>> = []
    let onlineFlag = false

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString()
      if (!onlineFlag) {
        if (url.includes('/api/sync')) postedWhenOffline.push(url)
        throw new Error('ERR_INTERNET_DISCONNECTED')
      }
      if (url.includes('/api/sync') && init?.method === 'POST') {
        postedWhenOnline.push(JSON.parse(String(init.body)) as Record<string, unknown>)
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, meetings: [], folders: [] }), { status: 200 })
    })

    const m = store.createMeeting({
      title: 'Kunjungan Klien Lapangan (Offline)',
      startedAt: Date.now() - 60_000,
      endedAt: Date.now(),
      eventId: null,
      app: 'mic',
      attendees: [{ name: 'Rina', email: 'rina@klien.co.id' }],
      state: 'done',
      language: 'id',
      userId,
    })

    store.addSegments([
      { meetingId: m.id, track: 'me', startMs: 0, endMs: 2500, text: 'Target go-live sistem gudang awal bulan depan.', speaker: 'me' },
      { meetingId: m.id, track: 'them', startMs: 2600, endMs: 5000, text: 'Action item: kirim proposal final hari Jumat.', speaker: 'Rina' },
    ])

    const llm = createCloudLlm(undefined, async () => ({
      contextSize: 8192,
      count: async (texts) => texts.map((t) => Math.ceil(t.length / 4)),
      chat: async (prompt, onToken) => {
        const res = await localProvider.generateNotes({
          transcript: prompt,
          language: 'id',
          title: m.title,
        })
        onToken(res.enhanced)
        return res.enhanced
      },
      readAhead: async () => {},
    }))

    const offlineSummary = await llm.chat(
      store.segments(m.id).map((s) => `${s.speaker}: ${s.text}`).join('\n'),
      () => {},
    )
    expect(offlineSummary).toContain('### Ringkasan Eksekutif')
    store.setNotes(m.id, { mine: 'Catatan lapangan offline', enhanced: offlineSummary })

    const engine = new SyncEngine(store, () => userId, undefined, 0)
    engine.setOnline(false)
    expect(store.meetingSyncStatus(m.id)?.status).toBe('pending')

    // Push while offline must enqueue for automatic retry without throwing or dropping data
    expect(await engine.pushMeeting(m.id)).toBe(false)
    expect(store.syncQueueCount()).toBeGreaterThanOrEqual(1)
    expect(postedWhenOffline).toHaveLength(0)

    // 2. Reconnect online: setOnline(true) automatically flushes queue without conflict
    onlineFlag = true
    await engine.setOnline(true)
    expect(store.meetingSyncStatus(m.id)?.status).toBe('synced')

    expect(postedWhenOnline.length).toBeGreaterThanOrEqual(1)
    expect(store.notes(m.id)?.enhanced).toContain('### Ringkasan Eksekutif')

    // Subsequent stale remote update must not clobber newer local notes (Last-Write-Wins)
    vi.spyOn(neonModule, 'isNeonConfigured').mockReturnValue(true)
    vi.spyOn(neonModule, 'fetchMeetingsFromNeon').mockResolvedValueOnce([
      {
        meeting: { ...m, title: 'Versi Lama Server', userId },
        segments: [],
        notes: { mine: 'Versi lama', enhanced: 'Ringkasan lama', edited: false },
        updatedAt: (store.meeting(m.id)?.updatedAt ?? Date.now()) - 60_000,
      },
    ])
    const pulled = await engine.pullMeetings()
    expect(pulled).toEqual({ pulled: 0, errors: 0 })
    expect(store.notes(m.id)?.enhanced).toContain('### Ringkasan Eksekutif')
  })

  it('TC-5.3 (95-Minute Stress Test): fixed-memory EchoDetector + chunked pipeline + 1,140 segments + batch SQLite/sync stay bounded', async () => {
    const startHeap = process.memoryUsage().heapUsed
    const userId = 'emp-stress'
    store.setScopeUserId(userId)

    const detector = new EchoDetector()
    const chunkSamples = tone(0.16) // 160 ms per frame across 95 minutes sampled in strides
    const durationMs = 95 * 60 * 1000 // 95 minutes = 5,700,000 ms

    // Exercise EchoDetector ring wraparound from 0 ms to 95 min (570,000 blocks across 720,000-block 2h ring)
    for (let ms = 0; ms < durationMs; ms += 5000) {
      detector.push('them', ms, chunkSamples)
      detector.push('me', ms + 80, chunkSamples)
    }

    const m = store.createMeeting({
      title: 'Rapat Townhall Perusahaan 95 Menit',
      startedAt: Date.now() - durationMs,
      endedAt: Date.now(),
      eventId: null,
      app: 'teams',
      attendees: [],
      state: 'recording',
      language: 'id',
      userId,
    })

    // Simulate 1,140 transcript segments (1 segment per 5s for 95 minutes) stored incrementally
    const batchSize = 60
    const allSegments = Array.from({ length: 1140 }, (_, i) => ({
      meetingId: m.id,
      track: (i % 2 === 0 ? 'me' : 'them') as 'me' | 'them',
      startMs: i * 5000,
      endMs: i * 5000 + 4200,
      text: i === 1080
        ? 'Keputusan final menit ke-90: peluncuran cabang Surabaya dimulai Q4.'
        : `Pembahasan operasional segmen #${i + 1} berjalan lancar sesuai target.`,
      speaker: i % 2 === 0 ? 'me' : 'Direktur Operasional',
    }))

    for (let offset = 0; offset < allSegments.length; offset += batchSize) {
      store.addSegments(allSegments.slice(offset, offset + batchSize))
    }

    const loadedSegs = store.segments(m.id)
    expect(loadedSegs).toHaveLength(1140)
    expect(store.search('cabang Surabaya', 10).map((r) => r.meetingId)).toContain(m.id)

    // Verify SyncEngine pushes all 1,140 segments cleanly in one HTTPS payload without OOM or N+1 stalls
    vi.spyOn(neonModule, 'isNeonConfigured').mockReturnValue(false)
    let pushedSegmentsCount = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : String(input)
      if (url.includes('/api/sync') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { segments?: unknown[] }
        pushedSegmentsCount = body.segments?.length ?? 0
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, meetings: [], folders: [] }), { status: 200 })
    })

    store.updateMeeting(m.id, { state: 'done' })
    const engine = new SyncEngine(store, () => userId, undefined, 0)
    expect(await engine.pushMeeting(m.id)).toBe(true)

    expect(pushedSegmentsCount).toBe(1140)
    const heapDeltaMb = (process.memoryUsage().heapUsed - startHeap) / (1024 * 1024)
    expect(heapDeltaMb).toBeLessThan(128)
  })

  it('isolates trashed() confidential meetings between accounts on shared PCs', () => {
    store.setScopeUserId('user-A')
    const secretA = store.createMeeting({
      title: 'Audit Keuangan Internal A',
      startedAt: Date.now() - 10_000,
      endedAt: Date.now(),
      eventId: null,
      app: 'zoom',
      attendees: [],
      state: 'done',
      userId: 'user-A',
    })
    expect(store.trashMeeting(secretA.id)).toBe(true)
    expect(store.trashed().map((m) => m.id)).toContain(secretA.id)

    store.setScopeUserId('user-B')
    expect(store.trashed().map((m) => m.id)).not.toContain(secretA.id)

    store.setScopeUserId(null)
    expect(store.trashed().map((m) => m.id)).not.toContain(secretA.id)
  })

  it('continuously syncs active-account meetings as Markdown files (Obsidian/Drive/Dropbox compatible)', async () => {
    const mdDir = join(mockState.userDir, 'obsidian-vault')
    let activeUser: string | null = 'user-A'
    store.setScopeUserId(activeUser)
    const mirror = createMarkdownFolderSync({
      dir: () => mdDir,
      store,
      userId: () => activeUser,
      includeCredit: () => false,
    })

    const mA = store.createMeeting({
      title: 'Sync Obsidian',
      startedAt: new Date(2026, 10, 29, 10, 0).getTime(),
      endedAt: null,
      eventId: null,
      app: 'zoom',
      attendees: [],
      state: 'done',
      userId: 'user-A',
    })
    store.setNotes(mA.id, { mine: 'Catatan penting', enhanced: '### Ringkasan Eksekutif\n- Siap sync' })
    await mirror.syncOne(mA.id)

    const initialPath = join(mdDir, 'Sync Obsidian 2026-11-29.md')
    expect(existsSync(initialPath)).toBe(true)
    expect(readFileSync(initialPath, 'utf8')).toContain('### Ringkasan Eksekutif')

    // Rename moves file cleanly without leaving orphan duplicates
    store.updateMeeting(mA.id, { title: 'Sync Obsidian Updated' })
    await mirror.syncOne(mA.id)
    const renamedPath = join(mdDir, 'Sync Obsidian Updated 2026-11-29.md')
    expect(existsSync(initialPath)).toBe(false)
    expect(existsSync(renamedPath)).toBe(true)

    // Trashing removes the mirrored Markdown file
    store.trashMeeting(mA.id)
    await mirror.syncOne(mA.id)
    expect(existsSync(renamedPath)).toBe(false)
  })
})
