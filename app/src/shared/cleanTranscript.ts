/**
 * Cleans spoken disfluencies ("um", "uh", stutters, immediate repeated words) for the default
 * readable transcript view, while preserving the raw verbatim transcript for one-click Verbatim mode.
 */

const FILLER_RE = /(?:^|(?<=[\s,;:\-—]))(?:u+m+h*|u+h+|e+r+m*|a+h+|h+m+)(?:[,.;:!?]+(?=\s|$)|(?=\s|$))/gi
const STUTTER_RE = /\b(\p{L}{1,3})-\s+(\1\p{L}*)\b/giu
const REPEAT_RE = /\b([\p{L}\p{N}']{1,24})(?:\s*,\s*|\s+)\1\b/giu

export function cleanDisfluencies(raw: string): string {
  if (!raw) return raw
  let out = raw
  // Remove hyphenated partial-word stutters: "w- we", "th- the", "I- I"
  out = out.replace(STUTTER_RE, '$2')
  // Collapse immediate repeated words ("the the", "and and", "we, we") up to two passes for triples
  for (let i = 0; i < 2; i++) {
    out = out.replace(REPEAT_RE, '$1')
  }
  // Remove standalone hesitation fillers ("um", "uh", "erm", "uhh", etc.)
  const stripped = out.replace(FILLER_RE, '')
  // Clean orphaned punctuation/whitespace created by filler removal
  const cleaned = stripped
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/(^|\s)[,;:]+\s+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,.;:]+/, '')
    .trim()
  if (!cleaned) return raw.trim()
  // Preserve leading sentence capitalization if removing a leading filler exposed a lowercase word
  return /^[A-Z]/.test(raw.trimStart()) && /^[a-z]/.test(cleaned)
    ? cleaned[0].toUpperCase() + cleaned.slice(1)
    : cleaned
}
