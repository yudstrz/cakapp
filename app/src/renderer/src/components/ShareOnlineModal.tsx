import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Modal } from './Modal'
import { Check, Copy, ExternalLink, RotateCw, X } from './Icons'
import { t } from '../../../shared/i18n'
import type { OnlineShareMode, OnlineShareState } from '../../../shared/types'

export function ShareOnlineModal({
  id,
  beforeUse,
  onClose,
}: {
  id: string
  beforeUse: () => Promise<boolean>
  onClose: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [state, setState] = useState<OnlineShareState | null>(null)
  const [workspaceId, setWorkspaceId] = useState('')
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<'viewer' | 'editor'>('viewer')
  const [statusMsg, setStatusMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [copiedKey, setCopiedKey] = useState<'public' | 'meeting' | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setErrorMsg('')
    try {
      await beforeUse()
      const res = await window.yogurt.share.getOnline(id)
      setState(res)
      if (res.ok) {
        setWorkspaceId(res.workspaceId || res.workspaces[0]?.id || '')
      }
    } catch {
      setState({ ok: false, reason: 'error' })
    } finally {
      setLoading(false)
    }
  }, [id, beforeUse])

  useEffect(() => {
    void load()
  }, [load])

  async function updateMode(nextMode: OnlineShareMode, rotate = false) {
    setBusy(true)
    setErrorMsg('')
    setStatusMsg('')
    try {
      const res = await window.yogurt.share.setOnline(id, {
        shareMode: nextMode,
        workspaceId: nextMode === 'workspace' ? workspaceId || null : null,
        rotateToken: rotate,
      })
      if (!res.ok) {
        setErrorMsg(res.message || t("Cakapp couldn't update sharing settings. Try again."))
        return
      }
      setState(res)
    } catch {
      setErrorMsg(t("Cakapp couldn't update sharing settings. Try again."))
    } finally {
      setBusy(false)
    }
  }

  async function submitInvite(e: FormEvent) {
    e.preventDefault()
    const clean = inviteEmail.trim().toLowerCase()
    if (!clean) return
    setBusy(true)
    setErrorMsg('')
    setStatusMsg('')
    try {
      const res = await window.yogurt.share.inviteEmail(id, clean, inviteRole)
      if (!res.ok) {
        setErrorMsg(res.message || t("Cakapp couldn't update sharing settings. Try again."))
        return
      }
      setInviteEmail('')
      setState((prev) => (prev && prev.ok ? { ...prev, invites: res.invites, meetingUrl: res.meetingUrl } : prev))
      setStatusMsg(res.emailSent ? t('Invitation email sent.') : t('Invitation saved. Copy the meeting link below to send it.'))
    } catch {
      setErrorMsg(t("Cakapp couldn't update sharing settings. Try again."))
    } finally {
      setBusy(false)
    }
  }

  async function removeInvite(email: string) {
    setBusy(true)
    setErrorMsg('')
    setStatusMsg('')
    try {
      const res = await window.yogurt.share.removeInvite(id, email)
      if (!res.ok) {
        setErrorMsg(res.message || t("Cakapp couldn't update sharing settings. Try again."))
        return
      }
      setState((prev) => (prev && prev.ok ? { ...prev, invites: res.invites } : prev))
    } catch {
      setErrorMsg(t("Cakapp couldn't update sharing settings. Try again."))
    } finally {
      setBusy(false)
    }
  }

  async function copyUrl(url: string, key: 'public' | 'meeting') {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey(null), 2000)
    } catch {
      setErrorMsg(t("Couldn't copy. Try again."))
    }
  }

  return (
    <Modal title={t('Share meeting')} testId="share-online-modal" onCancel={onClose} busy={busy}>
      <button
        type="button"
        data-dialog-cancel
        onClick={onClose}
        aria-label={t('Close')}
        className="ghost-btn workspace-icon share-modal-close"
      >
        <X size={14} aria-hidden="true" />
      </button>

      <div className="share-modal-body">
        {loading ? (
          <p className="text-xs text-muted py-2">{t('Syncing and loading sharing settings…')}</p>
        ) : !state || !state.ok ? (
          <div className="space-y-3">
            {state?.reason === 'unauthenticated' ? (
              <>
                <p className="text-xs text-written leading-relaxed">
                  {t('Sign in to share this meeting online and invite people by email.')}
                </p>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={onClose} className="workspace-button">
                    {t('Cancel')}
                  </button>
                  <button
                    type="button"
                    data-dialog-focus
                    onClick={() => {
                      void window.yogurt.auth.signInWithBrowser()
                      onClose()
                    }}
                    className="workspace-button share-modal-primary"
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    {t('auth-sign-in')}
                  </button>
                </div>
              </>
            ) : (
              <div className="inline-error">
                <span>
                  {state?.reason === 'sync_failed'
                    ? t("Cakapp couldn't sync this meeting. Check your connection and try again.")
                    : state?.message || t("Cakapp couldn't update sharing settings. Try again.")}
                </span>
                <div className="inline-error-actions">
                  <button type="button" data-dialog-focus onClick={() => void load()} className="workspace-button">
                    {t('Try again')}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="share-mode-grid" role="group" aria-label={t('Share meeting')}>
              {([
                ['private', t('Private'), t('Only you and invited people')],
                ['workspace', t('Workspace'), t('Workspace')],
                ['public', t('Public'), t('Anyone with the link')],
              ] as const).map(([key, label, desc]) => (
                <button
                  key={key}
                  type="button"
                  disabled={busy}
                  aria-pressed={state.shareMode === key}
                  onClick={() => {
                    if (key === 'workspace') {
                      setState({ ...state, shareMode: 'workspace' })
                      if (workspaceId) void updateMode('workspace')
                    } else {
                      void updateMode(key)
                    }
                  }}
                  className="share-mode-card"
                >
                  <span className="share-mode-title">{label}</span>
                  <span className="share-mode-desc">{desc}</span>
                </button>
              ))}
            </div>

            {state.shareMode === 'workspace' && (
              <div className="flex items-center gap-2">
                {state.workspaces.length === 0 ? (
                  <p className="text-xs text-muted">{t('No workspaces yet.')}</p>
                ) : (
                  <select
                    value={workspaceId}
                    disabled={busy}
                    onChange={(e) => {
                      setWorkspaceId(e.target.value)
                      setState({ ...state, workspaceId: e.target.value })
                    }}
                    className="share-input flex-1"
                    aria-label={t('Workspace')}
                  >
                    {state.workspaces.map((ws) => (
                      <option key={ws.id} value={ws.id}>{ws.name}</option>
                    ))}
                  </select>
                )}
                {state.workspaces.length > 0 && (
                  <button
                    type="button"
                    disabled={busy || !workspaceId}
                    onClick={() => void updateMode('workspace')}
                    className="workspace-button share-modal-primary"
                  >
                    {t('Share')}
                  </button>
                )}
              </div>
            )}

            {state.shareMode === 'public' && state.shareUrl && (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  readOnly
                  value={state.shareUrl}
                  aria-label={t('Public')}
                  className="share-input flex-1 font-mono text-[11px]"
                />
                <button
                  type="button"
                  onClick={() => void copyUrl(state.shareUrl!, 'public')}
                  className="workspace-button share-modal-primary"
                >
                  {copiedKey === 'public' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  {copiedKey === 'public' ? t('Link copied') : t('Copy link')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void updateMode('public', true)}
                  title={t('Reset link')}
                  aria-label={t('Reset link')}
                  className="workspace-button workspace-icon"
                >
                  <RotateCw size={13} aria-hidden="true" />
                </button>
              </div>
            )}

            <div className="share-invite-section">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">{t('Invite by email')}</span>
                <button
                  type="button"
                  onClick={() => void copyUrl(state.meetingUrl, 'meeting')}
                  className="text-action text-[11px]"
                >
                  {copiedKey === 'meeting' ? t('Link copied') : t('Copy link')}
                </button>
              </div>

              <form onSubmit={(e) => void submitInvite(e)} className="flex items-center gap-1.5">
                <input
                  type="email"
                  required
                  data-dialog-focus
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="name@company.com"
                  aria-label={t('auth-email')}
                  className="share-input flex-1"
                />
                <select
                  value={inviteRole}
                  disabled={busy}
                  onChange={(e) => setInviteRole(e.target.value === 'editor' ? 'editor' : 'viewer')}
                  aria-label={t('Invite')}
                  className="share-input share-role-select"
                >
                  <option value="viewer">{t('Viewer')}</option>
                  <option value="editor">{t('Editor')}</option>
                </select>
                <button type="submit" disabled={busy} className="workspace-button share-modal-primary">
                  {t('Invite')}
                </button>
              </form>

              {state.invites.length === 0 ? (
                <p className="text-[11px] text-muted">{t('No one invited by email yet.')}</p>
              ) : (
                <ul className="share-invite-list">
                  {state.invites.map((inv) => (
                    <li key={inv.email} className="share-invite-row">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs text-ink">{inv.email}</div>
                        <div className="text-[11px] text-muted">
                          {inv.role === 'editor' ? t('Editor') : t('Viewer')}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void removeInvite(inv.email)}
                        className="text-action text-[11px]"
                      >
                        {t('Remove')}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {statusMsg && <p role="status" className="text-[11px] text-ink">{statusMsg}</p>}
            {errorMsg && <p role="alert" className="text-[11px] text-danger">{errorMsg}</p>}
          </div>
        )}
      </div>
    </Modal>
  )
}
