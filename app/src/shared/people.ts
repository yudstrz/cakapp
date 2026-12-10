import type { Person } from './types'
export const ownAddress = (value: unknown): string | null => typeof value === 'string' && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value.trim()) ? value.trim().toLowerCase() : null
/** Only an address already identified as ours can fill an unlinked note's self row. */
export function matchingOwnEmail(people: Person[], emails: string[]): string | null {
  const domains = new Set(people.map(p => ownAddress(p.email)?.split('@')[1]).filter(Boolean))
  return emails.map(ownAddress).filter((email): email is string => !!email).sort().find(email => domains.has(email.split('@')[1])) ?? null
}

export const personEmail = (email: string) => email.trim().toLowerCase()
export const attendeePrivacy = (focused: boolean, text: string) => focused || text.includes('@')
export const attendeeMembership = (people: Person[]) => 'members:' + JSON.stringify(people.map(p => p.email ? `email:${personEmail(p.email)}` : `name:${p.name}`).sort())
export function emailName(email: string): string {
  const local = email.split('@')[0], name = local.replace(/[._-]+/g, ' ').trim() || local
  return name.charAt(0).toUpperCase() + name.slice(1)
}
// A seen name only echoes the address when it matches the fallback and has no real capitalization of its own.
const echoesEmail = (n: string, fallback: string) => n.toLowerCase() === fallback.toLowerCase() && (n === fallback || n === n.toLowerCase() || n === n.toUpperCase())
export function resolvedPersonName(email: string, display: string | null, seen: string[]): string {
  if (display) return display
  const fallback = emailName(email)
  const names = seen.filter(n => n.trim() && !n.includes('@') && !echoesEmail(n, fallback))
  // Prefer full names, then a longer name; ties keep the first observation.
  names.sort((a, b) => b.trim().split(/\s+/).length - a.trim().split(/\s+/).length || b.length - a.length)
  return names[0] || fallback
}

// shortcut: company labels use domain text, use verified organization metadata when available.
export function groupPeople<Row extends { p: Person }>(rows: Row[]) {
  const groups = new Map<string, { domain: string; label: string; people: Row[] }>()
  const personal = new Set(['gmail.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'yahoo.com', 'proton.me', 'protonmail.com', 'mail.example'])
  for (const row of rows) {
    const email = row.p.email?.trim().toLowerCase() ?? ''
    const match = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/.exec(email)
    const domain = match && !personal.has(match[1]) ? match[1] : ''
    const label = domain ? domain.split('.')[0].replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : ''
    if (!groups.has(domain)) groups.set(domain, { domain, label, people: [] })
    groups.get(domain)!.people.push(row)
  }
  return [...groups.values()].sort((a, b) => !a.domain ? 1 : !b.domain ? -1 : a.label.localeCompare(b.label))
}

export function initials(name: string): string {
  return name.trim().split(/\s+/).filter(Boolean).filter((_, i, a) => i === 0 || i === a.length - 1).map(s => Array.from(s)[0]).join('').toLocaleUpperCase()
}

const canonicalPersonName = (raw: string): string => {
  const n = raw.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase()
  const comma = n.split(',').map((p) => p.trim()).filter(Boolean)
  return comma.length === 2 ? `${comma[1]} ${comma[0]}` : n
}

const emailLocalTokens = (email: string | null | undefined): string[] => {
  const addr = ownAddress(email)
  if (!addr) return []
  return addr.split('@')[0].split(/[._-]+/).map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 2)
}

/**
 * Merges newly observed call participant names with existing calendar-invite attendees so that someone
 * appearing by invite email (e.g. riley.okafor@acme.com or "Okafor, Riley") and by display name
 * ("Riley Okafor") in the call appears only once while retaining their invite email.
 */
export function mergeCallAndInviteAttendees(existing: readonly Person[], callNames: readonly string[]): Person[] {
  const merged = existing.map((a) => ({ ...a }))
  for (const callName of callNames) {
    const clean = callName.trim()
    if (!clean) continue
    const key = canonicalPersonName(clean)
    const callTokens = key.split(/\s+/).filter((t) => t.length >= 2)

    const matchIdx = merged.findIndex((a) => {
      if (canonicalPersonName(a.name) === key) return true
      const localTokens = emailLocalTokens(a.email ?? (a.name.includes('@') ? a.name : null))
      if (!localTokens.length || !callTokens.length) return false
      return callTokens.every((t) => localTokens.some((lt) => lt === t || (t.length >= 3 && lt.startsWith(t))))
    })

    if (matchIdx >= 0) {
      const target = merged[matchIdx]
      // Upgrade raw email / "Last, First" fallback to the cleaner live call display name.
      if (target.name.includes('@') || target.name.includes(',')) {
        merged[matchIdx] = { ...target, name: clean }
      }
    } else {
      merged.push({ name: clean, email: null })
    }
  }
  return merged
}
