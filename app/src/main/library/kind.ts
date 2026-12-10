import type { Filters } from './filters'

/**
 * What a question across meetings wants, by simple rules (swappable for something smarter later):
 * - find: where or what someone said: the best chunks of transcript;
 * - across: something gathered over many meetings (to-dos, decisions, a recap): each matching meeting's notes,
 *   which already sum it up;
 * - overview: how a meeting went, or what to make of it: a judgement of the whole meeting, so its notes and its best
 *   moments, not loose pieces (retrieve treats it as find when nothing narrows the meetings).
 */
export type Kind = 'find' | 'across' | 'overview'

const GATHER = /\b(?:action items?|to-?dos?|tasks|next steps|follow[- ]?ups?|decisions?|takeaways?|tindak lanjut|langkah selanjutnya|daftar tugas|tugas|keputusan|kesepakatan|poin penting)\b/i
const ALL = /\b(?:all|every|each|across|any|semua|seluruh|tiap|setiap)\b/i
const MINE = /\b(?:my|our)\s+(?:open\s+)?(?:action items?|to-?dos?|tasks|next steps|follow[- ]?ups?)\b|\b(?:tugas|daftar tugas|langkah(?: selanjutnya)?|tindak lanjut|action items?)\s+(?:saya|aku|kita|kami)\b/i
const DECIDED = /\bwhat\s+(?:did|have|has)\s+(?:we|they|i|the team)\s+(?:decide|decided|agree|agreed)\b|\bapa\s+(?:yang\s+)?(?:diputuskan|disepakati)\b/i
const RECAP = /\b(?:summari[sz]e|sum up|recap|overview|catch me up|what happened|r[ae]ngk[au]{1,2}[man]{1,4}|ringkas(?:an)?|ikhtisar|notulen|kesimpulan|intisari)\b|\b(?:bahas|membahas|bicarakan|diskusikan)\s+apa\b|\bapa\s+(?:yang|saja|aja)\s+(?:kita\s+|kami\s+|mereka\s+)?(?:bahas|bicarakan|diskusikan)\b|\bwhat\s+(?:did|was)\b.*\b(?:cover|covered|discuss|discussed|talk\s+about|talked\s+about)\b/i
const WENT = /\bhow\s+(?:did|do|does)\b.*\b(?:go|went)\b|\bhow\s+(?:was|were)\b|\bwhat\s+(?:did|do)\s+\p{L}+\s+(?:think|make)\s+of\b|\b(?:vibe|impression|gist)s?\b|\b(?:bagaimana|gimana)\s+(?:jalannya\s+|hasil\s+)?(?:rapat|meeting|diskusi|panggilan)\b/iu

export function questionKind(question: string, f: Filters): Kind {
  const dated = f.from !== undefined
  if (MINE.test(question) || DECIDED.test(question)) return 'across'
  if (GATHER.test(question) && (ALL.test(question) || dated)) return 'across'
  if ((RECAP.test(question) || WENT.test(question)) && (dated || /\b(?:meetings|rapat-rapat|semua rapat)\b/i.test(question))) return 'across'
  if (RECAP.test(question) || WENT.test(question)) return 'overview'
  return 'find'
}
