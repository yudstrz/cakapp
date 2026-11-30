import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  userDir: '',
  cookie: 'better-auth.session_token=test-session-cookie',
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
  userDataDir: () => state.userDir,
}))

vi.mock('../src/main/betterAuthClient', () => ({
  getBetterAuthClient: () => ({ getCookie: () => state.cookie }),
  getDesktopAuthCookie: () => state.cookie,
}))

import { aiKeyStore } from '../src/main/aiKeyStore'
import {
  buildDesktopAuthHeaders,
  callVercelAiGenerate,
  createCloudLlm,
  isCloudAiAvailable,
  testCloudHealth,
} from '../src/main/cloudAi'

describe('cloudAi intelligence engine', () => {
  beforeEach(() => {
    state.userDir = mkdtempSync(join(tmpdir(), 'cakapp-cloudai-'))
    ;(aiKeyStore as unknown as { configPath: string }).configPath = ':memory:'
    aiKeyStore.setMode('cloud')
    aiKeyStore.setActiveProvider('gemini')
    aiKeyStore.setModel('gemini', 'gemini-2.5-flash')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(state.userDir, { recursive: true, force: true })
  })

  it('reports cloud availability from aiKeyStore mode and builds auth headers', async () => {
    expect(isCloudAiAvailable()).toBe(true)
    aiKeyStore.setMode('local')
    expect(isCloudAiAvailable()).toBe(false)

    const headers = await buildDesktopAuthHeaders()
    expect(headers.Cookie).toBe(state.cookie)
  })

  it('streams tokens from /api/ai/generate SSE response', async () => {
    const sseBody = [
      'event: token\ndata: {"text":"Ringkasan "}\n\n',
      'event: token\ndata: {"text":"siap."}\n\n',
      'event: done\ndata: {"model":"gemini-2.5-flash"}\n\n',
    ].join('')

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(sseBody, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    )

    const receivedTokens: string[] = []
    const res = await callVercelAiGenerate({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      task: 'ringkasan',
      input: 'Rapat sprint mingguan selesai.',
      stream: true,
      onToken: (t) => receivedTokens.push(t),
    })

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(res.text).toBe('Ringkasan siap.')
    expect(res.model).toBe('gemini-2.5-flash')
    expect(receivedTokens).toEqual(['Ringkasan ', 'siap.'])
  })

  it('checks cloud provider health and reports network errors safely', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          providers: {
            gemini: { configured: true, defaultModel: 'gemini-2.5-flash', defaultModelReady: true, availableModels: 2 },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const okHealth = await testCloudHealth('gemini')
    expect(okHealth.ok).toBe(true)
    expect(okHealth.message).toContain('gemini-2.5-flash')

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network down'))
    const failHealth = await testCloudHealth('gemini')
    expect(failHealth.ok).toBe(false)
    expect(failHealth.error).toBeTruthy()
  })

  it('falls back to local LLM automatically when cloud requests fail', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'PROVIDER_ERROR', message: 'Upstream busy' } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    const llm = createCloudLlm(undefined, async () => ({
      contextSize: 8192,
      count: async (texts) => texts.map((t) => Math.ceil(t.length / 4)),
      chat: async (_prompt, onToken) => {
        onToken('Offline fallback ready')
        return 'Offline fallback ready'
      },
      readAhead: async () => {},
    }))

    expect(llm.contextSize).toBeGreaterThanOrEqual(32_768)
    const tokenCounts = await llm.count(['halo dunia'])
    expect(tokenCounts[0]).toBeGreaterThan(0)

    let streamed = ''
    const answer = await llm.chat('Buat notulen singkat.', (t) => {
      streamed += t
    })

    expect(answer).toBe('Offline fallback ready')
    expect(streamed).toBe('Offline fallback ready')
  })
})
