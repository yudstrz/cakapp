import { app, clipboard, ClipboardItem, dialog, ipcMain, ShareMenu, type BrowserWindow } from 'electron'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileNameFor, toClipboard, toMarkdownFile, transcriptClipboard } from '../shared/exportNotes'
import type { Store } from './store'
import { isFake } from './paths'
import { t } from '../shared/i18n'
import { projectWebsite } from '../shared/project'
import type { OnlineInviteActionResult, OnlineShareInvite, OnlineShareMode, OnlineShareState, OnlineShareWorkspace } from '../shared/types'

/** the notes on the side shown, falling back to the person's own when the enhanced ones are not there */
function notesOf(store: Pick<Store, 'notes'>, id: string, side: unknown) {
  const { mine, enhanced } = store.notes(id)
  return side === 'enhanced' && enhanced != null ? { md: enhanced, summary: true } : { md: mine, summary: false }
}

type ShareFetchResult<T> =
  | { ok: true; baseUrl: string; data: T }
  | { ok: false; reason: 'unauthenticated' | 'error'; message?: string }

async function onlineShareFetch<T>(path: string, init?: RequestInit): Promise<ShareFetchResult<T>> {
  const [{ buildDesktopAuthHeaders }, { getAiApiBaseUrl }] = await Promise.all([
    import('./cloudAi'),
    import('./aiKeyStore'),
  ])
  const authHeaders = await buildDesktopAuthHeaders()
  if (!authHeaders.Cookie && !authHeaders.Authorization) {
    return { ok: false, reason: 'unauthenticated' }
  }
  const baseUrl = getAiApiBaseUrl()
  try {
    const resp = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...authHeaders,
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers as Record<string, string> | undefined),
      },
    })
    const payload = (await resp.json().catch(() => null)) as (T & { error?: { message?: string } }) | null
    if (resp.status === 401) {
      return { ok: false, reason: 'unauthenticated' }
    }
    if (!resp.ok || !payload) {
      return { ok: false, reason: 'error', message: payload?.error?.message }
    }
    return { ok: true, baseUrl, data: payload }
  } catch (err) {
    return { ok: false, reason: 'error', message: err instanceof Error ? err.message : undefined }
  }
}

/**
 * Copy and export. The window only says which meeting and which side; the text is built here from what is saved,
 * and the file goes where the save dialog says, never to a path the window made up.
 */
export function hookShare(d: {
  store: Pick<Store, 'meeting' | 'notes' | 'segments'>
  window: () => BrowserWindow | undefined
  includeRecordingCredit: () => boolean
  syncMeeting?: (id: string) => Promise<boolean>
}) {
  ipcMain.handle('share:app-link', (event, x: unknown, y: unknown) => {
    const win = d.window()
    if (process.platform !== 'darwin' || !win || win.isDestroyed() || win.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) return false
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return false
    const zoom = event.sender.getZoomFactor()
    const [width, height] = win.getContentSize()
    new ShareMenu({ urls: [projectWebsite] }).popup({
      window: win,
      x: Math.max(0, Math.min(width - 1, Math.round(x * zoom))),
      y: Math.max(0, Math.min(height - 1, Math.round(y * zoom))),
    })
    return true
  })
  ipcMain.handle('share:copy', async (_e, id: unknown, what: unknown, side: unknown): Promise<'copied' | 'nothing' | 'failed'> => {
    if (typeof id !== 'string' || (what !== 'notes' && what !== 'transcript')) return 'nothing'
    const notes = what === 'notes' ? notesOf(d.store, id, side) : null
    const m = notes?.summary ? d.store.meeting(id) : undefined
    const meta = m ? { title: m.title, startedAt: m.startedAt, attendees: m.attendees } : undefined
    const data = notes
      ? toClipboard(notes.md, notes.summary && d.includeRecordingCredit(), meta)
      : transcriptClipboard(d.store.segments(id))
    if (!data.text.trim()) return 'nothing'
    try {
      await clipboard.write([new ClipboardItem({ 'text/plain': data.text, 'text/html': data.html })])
      return 'copied'
    } catch (err) {
      console.error('copy failed', err)
      return 'failed'
    }
  })
  ipcMain.handle('share:save', async (_e, id: unknown, side: unknown): Promise<'saved' | 'cancelled' | 'failed'> => {
    const m = typeof id === 'string' ? d.store.meeting(id) : undefined
    if (!m) return 'failed'
    // tests name the file themselves; people get the Mac's save panel
    let path: string | undefined = isFake() ? process.env.CAKAPP_EXPORT_PATH : undefined
    if (!path) {
      const opts = { title: t('Export Markdown'), defaultPath: join(app.getPath('documents'), fileNameFor(m.title, m.startedAt)), filters: [{ name: 'Markdown', extensions: ['md'] }] }
      const win = d.window()
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      if (r.canceled || !r.filePath) return 'cancelled'
      path = r.filePath
    }
    let staging: string | undefined
    try {
      // Stage on the destination's filesystem: a failed write must not truncate an earlier export.
      staging = await mkdtemp(join(dirname(path), '.cakapp-export-'))
      const file = join(staging, 'notes.md')
      await writeFile(file, toMarkdownFile(m, notesOf(d.store, m.id, side).md, d.store.segments(m.id), d.includeRecordingCredit()), 'utf8')
      await rename(file, path)
      return 'saved'
    } catch (err) {
      console.error('export failed', err)
      return 'failed'
    } finally {
      if (staging) await rm(staging, { recursive: true, force: true }).catch((err) => console.warn('export cleanup failed', err))
    }
  })

  const buildOnlineState = (
    baseUrl: string,
    id: string,
    data: {
      shareMode?: OnlineShareMode
      workspaceId?: string | null
      shareToken?: string | null
      sharePath?: string | null
      workspaces?: OnlineShareWorkspace[]
      invites?: OnlineShareInvite[]
    },
  ): OnlineShareState => {
    const shareMode = data.shareMode ?? 'private'
    const shareToken = data.shareToken ?? null
    const sharePath = data.sharePath ?? (shareMode === 'public' && shareToken ? `/share/${shareToken}` : null)
    return {
      ok: true,
      shareMode,
      workspaceId: data.workspaceId ?? null,
      shareToken,
      shareUrl: sharePath ? `${baseUrl}${sharePath}` : null,
      meetingUrl: `${baseUrl}/dashboard/meetings/${encodeURIComponent(id)}`,
      workspaces: data.workspaces ?? [],
      invites: data.invites ?? [],
    }
  }

  ipcMain.handle('share:get-online', async (_e, id: unknown): Promise<OnlineShareState> => {
    if (typeof id !== 'string' || !id) return { ok: false, reason: 'error' }
    const { buildDesktopAuthHeaders } = await import('./cloudAi')
    const authHeaders = await buildDesktopAuthHeaders()
    if (!authHeaders.Cookie && !authHeaders.Authorization) {
      return { ok: false, reason: 'unauthenticated' }
    }
    if (d.syncMeeting) {
      const synced = await d.syncMeeting(id).catch(() => false)
      if (!synced) return { ok: false, reason: 'sync_failed' }
    }
    const res = await onlineShareFetch<{
      shareMode?: OnlineShareMode
      workspaceId?: string | null
      shareToken?: string | null
      sharePath?: string | null
      workspaces?: OnlineShareWorkspace[]
      invites?: OnlineShareInvite[]
    }>(`/api/meetings/${encodeURIComponent(id)}/share`)
    if (!res.ok) return res
    return buildOnlineState(res.baseUrl, id, res.data)
  })

  ipcMain.handle('share:set-online', async (_e, id: unknown, opts: unknown): Promise<OnlineShareState> => {
    if (typeof id !== 'string' || !id || !opts || typeof opts !== 'object') return { ok: false, reason: 'error' }
    const body = opts as { shareMode?: OnlineShareMode; workspaceId?: string | null; rotateToken?: boolean }
    const post = await onlineShareFetch<{
      shareMode?: OnlineShareMode
      workspaceId?: string | null
      shareToken?: string | null
      sharePath?: string | null
    }>(`/api/meetings/${encodeURIComponent(id)}/share`, {
      method: 'POST',
      body: JSON.stringify({
        shareMode: body.shareMode,
        workspaceId: body.workspaceId ?? null,
        rotateToken: Boolean(body.rotateToken),
      }),
    })
    if (!post.ok) return post
    const full = await onlineShareFetch<{
      shareMode?: OnlineShareMode
      workspaceId?: string | null
      shareToken?: string | null
      sharePath?: string | null
      workspaces?: OnlineShareWorkspace[]
      invites?: OnlineShareInvite[]
    }>(`/api/meetings/${encodeURIComponent(id)}/share`)
    if (!full.ok) return buildOnlineState(post.baseUrl, id, post.data)
    return buildOnlineState(full.baseUrl, id, full.data)
  })

  ipcMain.handle('share:invite-email', async (_e, id: unknown, email: unknown, role: unknown): Promise<OnlineInviteActionResult> => {
    if (typeof id !== 'string' || !id || typeof email !== 'string' || !email.trim()) {
      return { ok: false, reason: 'error' }
    }
    const safeRole = role === 'editor' ? 'editor' : 'viewer'
    const res = await onlineShareFetch<{
      invites?: OnlineShareInvite[]
      emailSent?: boolean
      meetingUrl?: string
    }>(`/api/meetings/${encodeURIComponent(id)}/invites`, {
      method: 'POST',
      body: JSON.stringify({ email: email.trim(), role: safeRole }),
    })
    if (!res.ok) return res
    return {
      ok: true,
      invites: res.data.invites ?? [],
      emailSent: res.data.emailSent,
      meetingUrl: res.data.meetingUrl ?? `${res.baseUrl}/dashboard/meetings/${encodeURIComponent(id)}`,
    }
  })

  ipcMain.handle('share:remove-invite', async (_e, id: unknown, email: unknown): Promise<OnlineInviteActionResult> => {
    if (typeof id !== 'string' || !id || typeof email !== 'string' || !email.trim()) {
      return { ok: false, reason: 'error' }
    }
    const res = await onlineShareFetch<{ invites?: OnlineShareInvite[] }>(
      `/api/meetings/${encodeURIComponent(id)}/invites`,
      { method: 'DELETE', body: JSON.stringify({ email: email.trim() }) },
    )
    if (!res.ok) return res
    return {
      ok: true,
      invites: res.data.invites ?? [],
      meetingUrl: `${res.baseUrl}/dashboard/meetings/${encodeURIComponent(id)}`,
    }
  })
}
