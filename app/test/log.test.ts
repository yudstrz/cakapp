import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { logLine, writeLog } from '../src/main/log'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

it('a log line has the time, the level and the error with its stack', () => {
  const line = logLine('error', ['web search failed', new Error('connect ECONNREFUSED')], new Date('2026-10-22T20:00:00Z'))
  expect(line).toMatch(/^2026-10-22T20:00:00.000Z error web search failed Error: connect ECONNREFUSED\n\s+at /)
})

it('moves main.log to main.old.log when crossing maxBytes so morning logs stay intact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'Cakapp-log-')); dirs.push(dir)
  const file = join(dir, 'main.log')
  const oldFile = join(dir, 'main.old.log')

  writeFileSync(file, 'morning-entry-'.repeat(20))
  writeLog(file, 'afternoon-entry\n', 100)

  expect(existsSync(oldFile)).toBe(true)
  expect(readFileSync(oldFile, 'utf8')).toContain('morning-entry-')
  expect(readFileSync(file, 'utf8')).toBe('afternoon-entry\n')
})

it('strips bearer tokens, API keys, cookies, Postgres URLs, and deep-link tokens before logging', () => {
  const dir = mkdtempSync(join(tmpdir(), 'Cakapp-log-redact-')); dirs.push(dir)
  const file = join(dir, 'main.log')
  const line = logLine('warn', [
    'Auth debug: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secret_payload',
    'Cookie: better-auth.session_token=s3cr3t_cookie_val; theme=dark',
    'db=postgresql://neondb_owner:npg_superSecretPass@ep-example.neon.tech/neondb?sslmode=require',
    'key=AIzaSyDummyKeyValue1234567890abcd sk-ant-api03-secret123456',
    'uri=com.cakapp.app://auth#token=top_secret_dl_token&access_token=tok2',
  ], new Date('2026-11-29T10:00:00Z'))

  writeLog(file, line, 1024 * 1024)
  const written = readFileSync(file, 'utf8')
  expect(written).not.toContain('secret_payload')
  expect(written).not.toContain('s3cr3t_cookie_val')
  expect(written).not.toContain('npg_superSecretPass')
  expect(written).not.toContain('AIzaSyDummyKeyValue1234567890abcd')
  expect(written).not.toContain('sk-ant-api03-secret123456')
  expect(written).not.toContain('top_secret_dl_token')
  expect(written).not.toContain('tok2')
  expect(written).toContain('[REDACTED]')
})
