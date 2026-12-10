import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { inspect } from 'node:util'
import { sanitizeLog } from './byokKey'

/** One line per message: time, level, then the sanitized message (errors with their stack). */
export function logLine(level: string, args: unknown[], at = new Date()): string {
  const body = args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.stack ?? String(a) : inspect(a, { depth: 3 }))).join(' ')
  return `${at.toISOString()} ${level} ${sanitizeLog(body)}\n`
}

/** Append, keeping the file under cap bytes: rotate previous log to *.old.log while tolerating file locks from other apps. */
export function writeLog(file: string, line: string, cap = 2_000_000) {
  mkdirSync(dirname(file), { recursive: true })
  if (existsSync(file) && statSync(file).size + line.length > cap) {
    const old = file.endsWith('.log') ? file.replace(/\.log$/, '.old.log') : join(dirname(file), 'main.old.log')
    try {
      renameSync(file, old)
    } catch {
      // Another process holds *.old.log or main.log; continue writing to main.log without dropping logs.
    }
  }
  appendFileSync(file, line)
}

/**
 * Warnings, errors and info (where a reply's time went) also go to a file in the profile (logs/main.log), so a problem
 * on someone's computer can be looked at afterwards; nothing leaves the computer.
 */
export function logToFile(file: string) {
  for (const level of ['info', 'warn', 'error'] as const) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      original(...args)
      try { writeLog(file, logLine(level, args)) } catch { /* never let logging break the app */ }
    }
  }
}
