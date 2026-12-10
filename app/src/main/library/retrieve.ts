import type { Store } from '../store'
import { meetingWords, respell } from '../vocab'
import type { Library } from './store'
import type { Indexer } from './indexer'
import type { Embedder } from './embedder'
import { parseFilters, type Filters } from './filters'
import { questionKind, type Kind } from './kind'
import { fuse } from './vectors'

/** chunks given to the model for a "find" question */
export const FIND_CHUNKS = 12
/** meetings whose notes go to the model for an "across" question (newest first when dated, best first otherwise) */
export const ACROSS_MEETINGS = 12
const UNDATED_MEETINGS = 8
/** meetings given for an "overview" question (how one went), best first, each with its notes and best chunks */
export const OVERVIEW_MEETINGS = 3
const OVERVIEW_CHUNKS = 4
/** each search's list before fusing */
const EACH = 50

/** a piece the answer can use and cite: a chunk of transcript (atMs: where it starts) or a meeting's notes (atMs null) */
export type Item = { meetingId: string; title: string; startedAt: number; atMs: number | null; text: string; transcriptRange?: { startMs: number; endMs: number } }
export type Retrieved = { kind: Kind; filters: Filters; items: Item[]; searched?: { meetingsChecked: number; terms: string[] } }

/** words that say nothing about what to find (English and Indonesian) */
const STOP = new Set(('what when where which while who whom whose why how did does doing done the and for about say said says tell told was were are is that this these those with from have has had having our ours my mine you your yours they them their there here been being will would could should can may might any all some also into just like then than out get got its it us we he she me do so no to of in on at by an as or be go am if is up ' +
  'his her hers him one two from please give show list want need know meeting meetings call calls talk talked talking mention mentioned think thought anything something everything really very much many more most other others same such only own over under again further once ' +
  'did not yes went going goes gone felt feel ' +
  'apa apakah yang untuk buat dengan dan atau dari dalam pada ini itu saya aku kita kami mereka kamu anda dia nya rapat hari kemarin minggu pekan bulan tahun tadi baru sudah udah belum bisa dapat tolong coba jelaskan kasih tahu beri tentang mengenai soal bagaimana gimana kenapa mengapa siapa kapan mana dimana sebutkan daftar berikan ringkas rangkuman ringkasan notulen semua seluruh bahas membahas dibahas bicarakan diskusikan di ke ya yg dg dr').split(' '))
const wordsOf = (q: string) => [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w)))]
const scanTermsOf = (q: string) => [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2 && !STOP.has(w)))]
const hasTerm = (hay: string, term: string) => {
  const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(term.length < 4 ? `(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])` : `(?<![\\p{L}\\p{N}])${esc}`, 'iu').test(hay)
}

type Deps = { store: Pick<Store, 'meeting' | 'notes'>; library: Library; indexer: Pick<Indexer, 'ensure' | 'vectors'>; embedder: Pick<Embedder, 'query' | 'ready'> }

/**
 * What to answer from, for a question across meetings: dates and people (and a scope, say a folder) narrow the
 * meetings; then words (the transcript's search index) and meaning (the embedding model, once it is in) each rank
 * chunks, fused by reciprocal rank. A "find" question gets the best chunks; an "across" one each matching meeting's
 * notes; an "overview" one (how a meeting went) the few best meetings, each with its notes and best chunks.
 * context: the question before, so a follow-up ("and the price?") is searched for what it follows on from.
 * follow: the meetings the answer before used, searched instead of all when the question narrows nothing itself.
 */
export async function retrieve(d: Deps, question: string, o: { now: number; scope?: string[]; context?: string; follow?: string[] }): Promise<Retrieved> {
  let meetings = d.library.finished(!!o.scope)
  if (o.scope) { const s = new Set(o.scope); meetings = meetings.filter((m) => s.has(m.id)) }
  const people = new Map(d.library.people().map((p) => [p.meetingId, p.people]))
  const whoOf = (m: typeof meetings[number]) => new Set([...m.attendees, ...(people.get(m.id) ?? [])])
  const filters = parseFilters(question, { now: o.now, names: [...new Set(meetings.flatMap((m) => [...whoOf(m)]))] })
  if (filters.from !== undefined) meetings = meetings.filter((m) => m.startedAt >= filters.from! && m.startedAt < filters.to!)
  if (filters.people.length) {
    // all the people named; any of them when no meeting has them all
    const all = meetings.filter((m) => filters.people.every((p) => whoOf(m).has(p)))
    meetings = all.length ? all : meetings.filter((m) => filters.people.some((p) => whoOf(m).has(p)))
  }
  // "how did you think it went?" is about the meeting just discussed, unless its words are found only elsewhere (a new subject)
  let followed = false
  if (!o.scope && filters.from === undefined && !filters.people.length && o.follow?.length) {
    const before = new Set(o.follow)
    const kept = meetings.filter((m) => before.has(m.id))
    const hits = d.library.chunks(d.library.wordHits(wordsOf(filters.rest), undefined, EACH)).map((c) => c.meetingId)
    if (kept.length && (!hits.length || hits.some((id) => before.has(id)))) { meetings = kept; followed = true }
  }
  const queryWords = wordsOf(filters.rest)
  const scanTerms = scanTermsOf(filters.rest)
  const titleMatchIds = new Set(
    scanTerms.length
      ? meetings
          .filter((m) => scanTerms.some((t) => hasTerm(m.title, t)))
          .map((m) => m.id)
      : [],
  )
  const narrowed = !!o.scope || filters.from !== undefined || filters.people.length > 0 || followed || titleMatchIds.size > 0
  const orderedMeetings = titleMatchIds.size
    ? [...meetings.filter((m) => titleMatchIds.has(m.id)), ...meetings.filter((m) => !titleMatchIds.has(m.id))]
    : meetings
  const ids = orderedMeetings.map((m) => m.id)
  const byId = new Map(orderedMeetings.map((m) => [m.id, m]))
  const searched = { meetingsChecked: orderedMeetings.length, terms: scanTerms }
  let kind = questionKind(question, filters)
  // how "it" went needs to know which meeting: with nothing narrowing them, search like any question
  if (kind === 'overview' && !narrowed) kind = 'find'
  if (!orderedMeetings.length) return { kind, filters, items: [], searched }
  d.indexer.ensure(ids)

  const lineAt = new Map<number, number>()
  const scopeIds = o.scope || filters.from !== undefined || filters.people.length > 0 || followed ? ids : undefined
  const words = d.library.wordHits(queryWords, scopeIds, 300, lineAt).slice(0, EACH)
  // Single-mention or substring/short-token fallback: catch topics mentioned once that FTS tokenization missed.
  const directIds: number[] = []
  if (scanTerms.length && words.length < 5) {
    const seen = new Set(words)
    for (const id of ids.slice(0, 40)) {
      for (const chunk of d.library.chunksOf(id)) {
        if (seen.has(chunk.id)) continue
        if (scanTerms.some((term) => hasTerm(chunk.text, term))) {
          seen.add(chunk.id)
          directIds.push(chunk.id)
        }
      }
      if (directIds.length >= EACH) break
    }
  }
  const combinedWords = [...words, ...directIds].slice(0, EACH)
  const q = d.embedder.ready() ? await d.embedder.query(o.context ? `${o.context}\n${question}` : question) : undefined
  const near = q ? d.indexer.vectors().top(q, EACH, scopeIds ? new Set(scopeIds) : undefined) : []
  let ranked = d.library.chunks(fuse([combinedWords, near])).filter((c) => byId.has(c.meetingId))
  if (titleMatchIds.size) {
    ranked = [...ranked.filter((c) => titleMatchIds.has(c.meetingId)), ...ranked.filter((c) => !titleMatchIds.has(c.meetingId))]
  }
  // questions about a speaker: their own words first
  if (filters.people.length) ranked = [...ranked.filter((c) => c.speakers.some((s) => filters.people.includes(s))), ...ranked.filter((c) => !c.speakers.some((s) => filters.people.includes(s)))]
  // narrowed to a few meetings and nothing matched the words: what was said in them
  if (!ranked.length && narrowed) ranked = ids.slice(0, FIND_CHUNKS).flatMap((id) => d.library.chunksOf(id)).slice(0, FIND_CHUNKS)

  const spelled = (meetingId: string, text: string) => { const m = d.store.meeting(meetingId); return m ? respell(text, meetingWords(m)) : text }
  const chunkItem = (c: typeof ranked[number]): Item => {
    const m = byId.get(c.meetingId)!
    // the line its words were found on, else where it starts
    return { meetingId: c.meetingId, title: m.title, startedAt: m.startedAt, atMs: lineAt.get(c.id) ?? c.startMs, text: spelled(c.meetingId, c.text), transcriptRange: { startMs: c.startMs, endMs: c.endMs } }
  }
  const notesOf = (id: string) => { const n = d.store.notes(id); return (n.enhanced?.trim() || n.mine.trim()).replace(/<\/?mine>/g, '') }
  if (kind === 'overview') {
    // a judgement of the whole meeting: its notes say what it came to, its best chunks how it was said
    const order = [...new Set([...(titleMatchIds.size ? [...titleMatchIds] : []), ...ranked.map((c) => c.meetingId), ...ids])].slice(0, OVERVIEW_MEETINGS)
    const items = order.flatMap((id): Item[] => {
      const m = byId.get(id)!, notes = notesOf(id)
      const best = ranked.filter((c) => c.meetingId === id)
      const chunks = [...best, ...d.library.chunksOf(id).filter((c) => !best.some((b) => b.id === c.id))].slice(0, OVERVIEW_CHUNKS)
      return [...(notes ? [{ meetingId: id, title: m.title, startedAt: m.startedAt, atMs: null, text: spelled(id, notes) }] : []), ...chunks.map(chunkItem)]
    })
    return { kind, filters, items, searched }
  }
  if (kind === 'find') {
    const items = ranked.slice(0, FIND_CHUNKS).map(chunkItem)
    // A prepared note or summary can match even when raw speech transcripts did not contain the exact words.
    const noteMatches = orderedMeetings
      .filter((m) => !items.some((i) => i.meetingId === m.id))
      .map((m) => {
        const text = notesOf(m.id)
        if (!text) return null
        const hay = `${m.title} ${text}`.toLowerCase()
        const score = scanTerms.reduce((acc, w) => acc + (hay.includes(w) ? 1 : 0), 0)
        return { meeting: m, text, score }
      })
      .filter((x): x is { meeting: typeof orderedMeetings[number]; text: string; score: number } => x !== null && (x.score > 0 || items.length === 0))
      .sort((a, b) => b.score - a.score)

    if (items.length === 0) {
      // When neither FTS nor vectors hit (e.g., typo, broad question, or no local embeddings), fall back to matching/recent notes & chunks instead of returning zero context.
      for (const hit of noteMatches.slice(0, OVERVIEW_MEETINGS)) {
        items.push({ meetingId: hit.meeting.id, title: hit.meeting.title, startedAt: hit.meeting.startedAt, atMs: null, text: spelled(hit.meeting.id, hit.text) })
      }
      if (items.length === 0) {
        const fallbackChunks = ids.slice(0, OVERVIEW_MEETINGS).flatMap((id) => d.library.chunksOf(id).slice(0, 2))
        items.push(...fallbackChunks.map(chunkItem))
      }
    } else if (o.scope) {
      for (const m of orderedMeetings) {
        if (items.some((i) => i.meetingId === m.id)) continue
        const text = notesOf(m.id)
        if (text) items.push({ meetingId: m.id, title: m.title, startedAt: m.startedAt, atMs: null, text: spelled(m.id, text) })
      }
    } else if (noteMatches.some((x) => x.score > 0)) {
      for (const hit of noteMatches.filter((x) => x.score > 0).slice(0, 2)) {
        items.push({ meetingId: hit.meeting.id, title: hit.meeting.title, startedAt: hit.meeting.startedAt, atMs: null, text: spelled(hit.meeting.id, hit.text) })
      }
    }
    return { kind, filters, items: items.slice(0, FIND_CHUNKS), searched }
  }

  // across: dated or narrowed, every matching meeting newest first; otherwise the best matches, or the latest
  const order = narrowed ? ids.slice(0, ACROSS_MEETINGS)
    : [...new Set(ranked.map((c) => c.meetingId))].concat(ids).filter((id, i, a) => a.indexOf(id) === i).slice(0, UNDATED_MEETINGS)
  if (!narrowed && !words.length) order.splice(0, order.length, ...ids.slice(0, UNDATED_MEETINGS))
  const items = order.map((id): Item => {
    const m = byId.get(id)!
    const notes = notesOf(id)
    if (notes) return { meetingId: id, title: m.title, startedAt: m.startedAt, atMs: null, text: spelled(id, notes) }
    // no notes yet: its best chunk
    const c = ranked.find((x) => x.meetingId === id) ?? d.library.chunksOf(id)[0]
    return c ? chunkItem(c) : { meetingId: id, title: m.title, startedAt: m.startedAt, atMs: null, text: '' }
  }).filter((i) => i.text)
  return { kind, filters, items, searched }
}
