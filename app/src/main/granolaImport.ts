import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { NOTES_MAX } from './notes'
import { PEOPLE_MAX, TITLE_MAX } from './meeting'
import type { Person, Segment, Store } from './store'

export type GranolaUtterance = {
  text: string
  startMs?: number
  endMs?: number
  speaker?: string | null
  track?: 'me' | 'them'
}

export type GranolaMeetingInput = {
  sourceId: string
  title: string
  startedAt: number
  endedAt?: number | null
  attendees: Person[]
  summary?: string | null
  myNotes?: string
  transcript?: GranolaUtterance[]
}

export type GranolaImportResult = {
  ok: boolean
  added: number
  skipped: number
  total: number
  error?: string
}

function parseTimeMs(v: unknown, fallback = Date.now()): number {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return v > 1e12 ? v : v * 1000
  }
  if (typeof v === 'string' && v.trim()) {
    const num = Number(v)
    if (Number.isFinite(num) && /^\d+(\.\d+)?$/.test(v.trim())) {
      return num > 1e12 ? num : num * 1000
    }
    const ms = Date.parse(v)
    if (Number.isFinite(ms)) return ms
  }
  return fallback
}

function normalizeAttendees(raw: unknown): Person[] {
  if (!Array.isArray(raw)) return []
  const out: Person[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (out.length >= PEOPLE_MAX) break
    let name = ''
    let email: string | null = null
    if (typeof item === 'string') {
      const s = item.trim()
      if (!s) continue
      if (s.includes('@') && !s.includes(' ')) {
        email = s.toLowerCase()
        name = s
      } else {
        name = s
      }
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>
      const rawEmail = typeof rec.email === 'string' ? rec.email.trim().toLowerCase() : ''
      const rawName =
        (typeof rec.name === 'string' && rec.name.trim()) ||
        (typeof rec.displayName === 'string' && rec.displayName.trim()) ||
        (typeof rec.fullName === 'string' && rec.fullName.trim()) ||
        rawEmail
      if (!rawName) continue
      name = rawName.slice(0, 120)
      email = rawEmail || null
    }
    const key = (email || name).toLowerCase()
    if (!name || seen.has(key)) continue
    seen.add(key)
    out.push({ name, email })
  }
  return out
}

function normalizeUtterances(raw: unknown, startedAt: number): GranolaUtterance[] {
  if (!Array.isArray(raw)) return []
  const out: GranolaUtterance[] = []
  let cursor = 0
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const text =
      (typeof rec.text === 'string' && rec.text.trim()) ||
      (typeof rec.content === 'string' && rec.content.trim()) ||
      (typeof rec.transcript === 'string' && rec.transcript.trim()) ||
      ''
    if (!text) continue

    const startRaw = rec.startMs ?? rec.start_ms ?? rec.start_timestamp ?? rec.start
    const endRaw = rec.endMs ?? rec.end_ms ?? rec.end_timestamp ?? rec.end
    let startMs = typeof startRaw === 'number' ? Math.max(0, Math.round(startRaw)) : cursor
    if (typeof startRaw === 'string') {
      const parsed = Date.parse(startRaw)
      if (Number.isFinite(parsed)) startMs = Math.max(0, parsed - startedAt)
    }
    let endMs = typeof endRaw === 'number' ? Math.max(startMs + 500, Math.round(endRaw)) : startMs + 3000
    if (typeof endRaw === 'string') {
      const parsed = Date.parse(endRaw)
      if (Number.isFinite(parsed)) endMs = Math.max(startMs + 500, parsed - startedAt)
    }
    cursor = Math.max(cursor, endMs + 200)

    const source = typeof rec.source === 'string' ? rec.source.toLowerCase() : ''
    const speakerRaw =
      typeof rec.speaker === 'string'
        ? rec.speaker.trim()
        : typeof rec.speaker_name === 'string'
          ? rec.speaker_name.trim()
          : null
    const track: 'me' | 'them' =
      rec.track === 'me' || source === 'microphone' || source === 'me' || speakerRaw === 'You' ? 'me' : 'them'
    const speaker = track === 'me' ? null : speakerRaw || null

    out.push({ text, startMs, endMs, speaker, track })
  }
  return out
}

function tiptapOrMarkdownToText(node: unknown): string {
  if (typeof node === 'string') return node
  if (!node || typeof node !== 'object') return ''
  const rec = node as Record<string, unknown>
  if (typeof rec.markdown === 'string') return rec.markdown
  if (typeof rec.text === 'string') return rec.text
  if (Array.isArray(rec.content)) {
    return rec.content
      .map((child) => tiptapOrMarkdownToText(child))
      .filter(Boolean)
      .join(rec.type === 'doc' ? '\n\n' : '')
  }
  return ''
}

export function parseGranolaDocument(doc: Record<string, unknown>, transcriptsByDocId?: Record<string, unknown>): GranolaMeetingInput | null {
  const id = String(doc.id ?? doc.document_id ?? doc.uuid ?? '').trim()
  if (!id) return null
  if (doc.deleted_at) return null

  const title = String(doc.title ?? doc.name ?? 'Untitled meeting').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX) || 'Untitled meeting'
  const startedAt = parseTimeMs(doc.created_at ?? doc.started_at ?? doc.start_time ?? doc.date)
  const endedAtRaw = doc.ended_at ?? doc.end_time
  const endedAt = endedAtRaw ? parseTimeMs(endedAtRaw, startedAt) : null

  const calendarEvent = doc.google_calendar_event && typeof doc.google_calendar_event === 'object'
    ? (doc.google_calendar_event as Record<string, unknown>)
    : null
  const attendees = normalizeAttendees(
    doc.attendees ?? doc.people ?? calendarEvent?.attendees ?? [],
  )

  const summary =
    (typeof doc.summary === 'string' && doc.summary.trim()) ||
    (typeof doc.notes_markdown === 'string' && doc.notes_markdown.trim()) ||
    tiptapOrMarkdownToText(doc.last_viewed_panel && typeof doc.last_viewed_panel === 'object'
      ? (doc.last_viewed_panel as Record<string, unknown>).content
      : null).trim() ||
    null

  const myNotes =
    (typeof doc.notes_plain === 'string' && doc.notes_plain.trim()) ||
    (typeof doc.my_notes === 'string' && doc.my_notes.trim()) ||
    tiptapOrMarkdownToText(doc.notes).trim() ||
    ''

  const rawTranscript =
    doc.transcript ??
    doc.utterances ??
    (transcriptsByDocId ? transcriptsByDocId[id] : undefined)
  const transcript = normalizeUtterances(rawTranscript, startedAt)

  // Allow notes-only meetings as well as meetings with transcripts or summaries.
  if (!summary && !myNotes && transcript.length === 0) return null

  return {
    sourceId: id,
    title,
    startedAt,
    endedAt,
    attendees,
    summary: summary ? summary.slice(0, NOTES_MAX) : null,
    myNotes: myNotes.slice(0, NOTES_MAX),
    transcript,
  }
}

export function parseGranolaFolder(folderPath: string): GranolaMeetingInput[] {
  if (!existsSync(folderPath)) return []
  const stat = statSync(folderPath)
  const files: string[] = []
  if (stat.isFile()) {
    files.push(folderPath)
  } else {
    const walk = (dir: string, depth = 0) => {
      if (depth > 3) return
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full, depth + 1)
        else if (entry.isFile() && /\.(json|md)$/i.test(entry.name)) files.push(full)
      }
    }
    walk(folderPath)
  }

  const parsed: GranolaMeetingInput[] = []
  const seen = new Set<string>()

  for (const file of files) {
    if (file.endsWith('.json')) {
      let data: unknown
      try {
        data = JSON.parse(readFileSync(file, 'utf8'))
      } catch {
        continue
      }
      // Handle Granola cache-v*.json wrapper `{ cache: string }`
      if (data && typeof data === 'object' && typeof (data as Record<string, unknown>).cache === 'string') {
        try {
          data = JSON.parse(String((data as Record<string, unknown>).cache))
        } catch {
          continue
        }
      }
      const root = (data && typeof data === 'object' ? (data as Record<string, unknown>).state ?? data : null) as
        | Record<string, unknown>
        | unknown[]
        | null
      if (!root) continue

      if (Array.isArray(root)) {
        for (const item of root) {
          if (!item || typeof item !== 'object') continue
          const m = parseGranolaDocument(item as Record<string, unknown>)
          if (m && !seen.has(m.sourceId)) {
            seen.add(m.sourceId)
            parsed.push(m)
          }
        }
      } else {
        const transcriptsMap =
          root.transcripts && typeof root.transcripts === 'object'
            ? (root.transcripts as Record<string, unknown>)
            : undefined
        const docsObj = root.documents ?? root.meetings
        const docList = Array.isArray(docsObj)
          ? docsObj
          : docsObj && typeof docsObj === 'object'
            ? Object.values(docsObj as Record<string, unknown>)
            : [root]
        for (const item of docList) {
          if (!item || typeof item !== 'object') continue
          const m = parseGranolaDocument(item as Record<string, unknown>, transcriptsMap)
          if (m && !seen.has(m.sourceId)) {
            seen.add(m.sourceId)
            parsed.push(m)
          }
        }
      }
    } else if (file.endsWith('.md')) {
      const text = readFileSync(file, 'utf8').trim()
      if (!text) continue
      const titleMatch = /^#\s+(.+)$/m.exec(text)
      const title = (titleMatch?.[1] ?? file.split(/[\\/]/).pop()!.replace(/\.md$/i, '')).trim()
      const sourceId = `md:${file}`
      if (!seen.has(sourceId)) {
        seen.add(sourceId)
        parsed.push({
          sourceId,
          title: title.slice(0, TITLE_MAX) || 'Imported note',
          startedAt: statSync(file).birthtimeMs || statSync(file).mtimeMs || Date.now(),
          attendees: [],
          myNotes: text.slice(0, NOTES_MAX),
          summary: null,
          transcript: [],
        })
      }
    }
  }
  return parsed
}

export function importGranolaMeetings(
  store: Pick<Store, 'meetingFromSource' | 'createMeeting' | 'setNotes' | 'addSegments' | 'updateMeeting'>,
  items: readonly GranolaMeetingInput[],
): GranolaImportResult {
  let added = 0
  let skipped = 0

  for (const item of items) {
    if (store.meetingFromSource('granola', item.sourceId)) {
      skipped++
      continue
    }
    const lastEndMs = item.transcript?.reduce((max, u) => Math.max(max, u.endMs ?? u.startMs ?? 0), 0) ?? 0
    const created = store.createMeeting({
      title: item.title,
      titleSource: 'user',
      startedAt: item.startedAt,
      endedAt: item.endedAt ?? item.startedAt + lastEndMs,
      eventId: null,
      app: null,
      attendees: item.attendees,
      keepAttendees: true,
      state: 'done',
      source: 'granola',
      sourceId: item.sourceId,
    })

    if (item.myNotes || item.summary) {
      store.setNotes(created.id, {
        mine: item.myNotes ?? '',
        enhanced: item.summary ?? null,
        edited: !!item.summary,
      })
    }

    if (item.transcript && item.transcript.length > 0) {
      const segs: Array<Omit<Segment, 'id'>> = item.transcript.map((u, idx) => ({
        meetingId: created.id,
        track: u.track ?? 'them',
        speaker: u.speaker ?? null,
        startMs: u.startMs ?? idx * 3000,
        endMs: u.endMs ?? (u.startMs ?? idx * 3000) + 2500,
        text: u.text,
      }))
      store.addSegments(segs)
      store.updateMeeting(created.id, { transcriptionPending: false, transcriptionState: 'done' })
    } else {
      store.updateMeeting(created.id, { transcriptionPending: false, transcriptionState: 'done' })
    }

    added++
  }

  return { ok: true, added, skipped, total: items.length }
}

/**
 * Fetches full Granola meeting history via Granola Connect API token (notes, attendees, transcripts).
 */
export async function fetchGranolaConnectMeetings(
  token: string,
  fetchFn: typeof fetch = fetch,
): Promise<GranolaMeetingInput[]> {
  const clean = token.trim()
  if (!clean) throw new Error('Granola API token is required')

  const resp = await fetchFn('https://api.granola.ai/v2/get-documents', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${clean}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ limit: 500, include_last_viewed_panel: true }),
  })
  if (!resp.ok) {
    throw new Error(`Granola Connect returned HTTP ${resp.status}`)
  }
  const data = (await resp.json()) as { docs?: unknown[] }
  const docs = Array.isArray(data?.docs) ? data.docs : []
  const out: GranolaMeetingInput[] = []

  for (const rawDoc of docs) {
    if (!rawDoc || typeof rawDoc !== 'object') continue
    const rec = rawDoc as Record<string, unknown>
    const docId = String(rec.id ?? '').trim()
    let transcriptPayload: Record<string, unknown> | undefined
    if (docId) {
      try {
        const tResp = await fetchFn('https://api.granola.ai/v1/get-document-transcript', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${clean}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ document_id: docId }),
        })
        if (tResp.ok) {
          const tData = await tResp.json()
          transcriptPayload = { [docId]: tData }
        }
      } catch {
        // Keep notes-only meeting when transcript endpoint is empty or unavailable.
      }
    }
    const parsed = parseGranolaDocument(rec, transcriptPayload)
    if (parsed) out.push(parsed)
  }

  return out
}
