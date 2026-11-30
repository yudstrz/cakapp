'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

interface WorkspaceOption {
  id: string;
  name: string;
}

interface MeetingInviteItem {
  email: string;
  role: 'viewer' | 'editor';
  created_at?: string | null;
}

export default function ShareMeetingPanel({
  meetingId,
  initialMode,
  initialToken,
  initialWorkspaceId,
}: {
  meetingId: string;
  initialMode: 'private' | 'workspace' | 'public';
  initialToken: string | null;
  initialWorkspaceId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'private' | 'workspace' | 'public'>(initialMode);
  const [token, setToken] = useState<string | null>(initialToken);
  const [workspaceId, setWorkspaceId] = useState<string>(initialWorkspaceId || '');
  const [workspaces, setWorkspaces] = useState<WorkspaceOption[]>([]);
  const [invites, setInvites] = useState<MeetingInviteItem[]>([]);
  const [loadingPanel, setLoadingPanel] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'viewer' | 'editor'>('viewer');
  const [inviting, setInviting] = useState(false);
  const [removingEmail, setRemovingEmail] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'public' | 'invite' | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const modalRef = useRef<HTMLDivElement | null>(null);

  const loadShareState = useCallback(async () => {
    setLoadingPanel(true);
    setError('');
    try {
      const resp = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}/share`, { cache: 'no-store' });
      const data = (await resp.json().catch(() => null)) as {
        shareMode?: 'private' | 'workspace' | 'public';
        shareToken?: string | null;
        workspaceId?: string | null;
        workspaces?: WorkspaceOption[];
        invites?: MeetingInviteItem[];
        error?: { message?: string };
      } | null;
      if (!resp.ok || !data) {
        setError(data?.error?.message || 'Gagal memuat pengaturan berbagi.');
        return;
      }
      if (data.shareMode) setMode(data.shareMode);
      setToken(data.shareToken ?? null);
      if (data.workspaceId) setWorkspaceId(data.workspaceId);
      if (data.workspaces) {
        setWorkspaces(data.workspaces);
        if (!data.workspaceId && !workspaceId && data.workspaces.length > 0) {
          setWorkspaceId(data.workspaces[0].id);
        }
      }
      if (data.invites) setInvites(data.invites);
    } catch {
      setError('Kendala jaringan saat memuat pengaturan berbagi.');
    } finally {
      setLoadingPanel(false);
    }
  }, [meetingId, workspaceId]);

  useEffect(() => {
    if (!open) return;
    void loadShareState();
  }, [open, loadShareState]);

  // Handle ESC and click outside to close modal
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  const fullShareUrl =
    typeof window !== 'undefined' && mode === 'public' && token
      ? `${window.location.origin}/share/${token}`
      : mode === 'public' && token
        ? `/share/${token}`
        : '';

  const directMeetingUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/dashboard/meetings/${encodeURIComponent(meetingId)}`
      : `/dashboard/meetings/${encodeURIComponent(meetingId)}`;

  async function saveShare(nextMode: 'private' | 'workspace' | 'public', rotate = false) {
    setSaving(true);
    setError('');
    setStatus('');
    try {
      const resp = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shareMode: nextMode,
          workspaceId: nextMode === 'workspace' ? workspaceId || null : null,
          rotateToken: rotate,
        }),
      });
      const data = (await resp.json()) as {
        shareMode?: 'private' | 'workspace' | 'public';
        shareToken?: string | null;
        error?: { message?: string };
      };
      if (!resp.ok) {
        setError(data.error?.message || 'Gagal menyimpan pengaturan berbagi.');
        return;
      }
      setMode(data.shareMode ?? nextMode);
      setToken(data.shareToken ?? null);
      setStatus(
        nextMode === 'public'
          ? 'Tautan publik aktif. Siapa pun yang memiliki tautan dapat membuka ringkasan rapat ini.'
          : nextMode === 'workspace'
            ? 'Rapat berhasil dibagikan ke seluruh anggota workspace tim.'
            : 'Rapat disetel Private (hanya Anda dan email yang diundang).',
      );
    } catch {
      setError('Kendala jaringan saat memperbarui tautan berbagi.');
    } finally {
      setSaving(false);
    }
  }

  async function handleInviteSubmit(e: React.FormEvent) {
    e.preventDefault();
    const email = inviteEmail.trim().toLowerCase();
    if (!email) {
      setError('Masukkan alamat email penerima terlebih dahulu.');
      return;
    }
    setInviting(true);
    setError('');
    setStatus('');
    try {
      const resp = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}/invites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, role: inviteRole }),
      });
      const data = (await resp.json().catch(() => null)) as {
        invites?: MeetingInviteItem[];
        emailSent?: boolean;
        error?: { message?: string };
      } | null;
      if (!resp.ok || !data) {
        setError(data?.error?.message || 'Gagal mengundang peserta.');
        return;
      }
      if (data.invites) setInvites(data.invites);
      setInviteEmail('');
      setStatus(
        data.emailSent
          ? `Akses diberikan dan email undangan dikirim ke ${email}.`
          : `Akses berhasil diberikan untuk ${email}. Salin tautan rapat di bawah untuk membagikannya.`,
      );
    } catch {
      setError('Kendala jaringan saat mengirim undangan.');
    } finally {
      setInviting(false);
    }
  }

  async function handleRemoveInvite(email: string) {
    setRemovingEmail(email);
    setError('');
    setStatus('');
    try {
      const resp = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}/invites`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = (await resp.json().catch(() => null)) as {
        invites?: MeetingInviteItem[];
        error?: { message?: string };
      } | null;
      if (!resp.ok || !data) {
        setError(data?.error?.message || 'Gagal menghapus akses undangan.');
        return;
      }
      if (data.invites) setInvites(data.invites);
      setStatus(`Akses untuk ${email} telah dicabut.`);
    } catch {
      setError('Kendala jaringan saat menghapus undangan.');
    } finally {
      setRemovingEmail(null);
    }
  }

  async function copyText(url: string, key: 'public' | 'invite') {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      setError('Gagal menyalin tautan ke clipboard.');
    }
  }

  return (
    <>
      {/* Trigger Button */}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-ink shadow-sm hover:opacity-90 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
      >
        <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
        </svg>
        <span>
          {mode === 'public'
            ? 'Bagikan (Tautan Publik Aktif)'
            : mode === 'workspace'
              ? 'Bagikan (Tim Workspace)'
              : invites.length > 0
                ? `Bagikan (${invites.length} Diundang)`
                : 'Bagikan Rapat'}
        </span>
      </button>

      {/* Floating Modal Backdrop */}
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div
            ref={modalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="share-dialog-title"
            className="relative w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-line bg-card shadow-2xl p-5 sm:p-7 space-y-5 animate-in zoom-in-95 duration-200"
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3 border-b border-line">
              <div className="space-y-0.5">
                <h3 id="share-dialog-title" className="font-display text-base sm:text-lg font-semibold text-ink">
                  Pengaturan Akses & Tautan Berbagi
                </h3>
                <p className="text-xs text-muted">
                  Atur siapa saja yang dapat mengakses dan melihat notulen rapat ini.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Tutup dialog"
                className="rounded-lg p-1.5 text-muted hover:text-ink hover:bg-chrome transition-colors"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {loadingPanel ? (
              <div className="py-10 text-center space-y-2">
                <div className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-accent border-r-transparent" />
                <p className="text-xs text-muted">Memuat pengaturan akses rapat...</p>
              </div>
            ) : (
              <div className="space-y-5 text-xs">
                {/* 3 Share Mode Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {([
                    ['private', 'Private', 'Hanya Anda dan email yang diundang.', '🔒'],
                    ['workspace', 'Team Workspace', 'Dapat diakses rekan satu workspace.', '🏢'],
                    ['public', 'Public Web Link', 'Tautan langsung tanpa harus login.', '🌐'],
                  ] as const).map(([key, title, desc, icon]) => (
                    <button
                      key={key}
                      type="button"
                      disabled={saving}
                      aria-pressed={mode === key}
                      onClick={() => {
                        setMode(key);
                        if (key !== 'workspace') void saveShare(key);
                      }}
                      className={`text-left rounded-xl border p-3 transition-all relative flex flex-col justify-between ${
                        mode === key
                          ? 'border-accent bg-accent/10 text-ink shadow-sm ring-1 ring-accent'
                          : 'border-line bg-paper text-written hover:bg-chrome hover:border-control'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-sm">{icon}</span>
                          {mode === key && (
                            <span className="h-2 w-2 rounded-full bg-accent" />
                          )}
                        </div>
                        <p className="font-semibold text-ink">{title}</p>
                        <p className="mt-1 text-[11px] text-muted leading-tight">{desc}</p>
                      </div>
                    </button>
                  ))}
                </div>

                {/* Mode: Workspace dropdown */}
                {mode === 'workspace' && (
                  <div className="rounded-xl border border-line bg-float p-3.5 space-y-2">
                    <p className="font-semibold text-ink">Pilih Workspace Tim</p>
                    {workspaces.length === 0 ? (
                      <p className="text-written">
                        Belum ada workspace tim. Anda dapat membuat workspace baru di dashboard.
                      </p>
                    ) : (
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <select
                          value={workspaceId}
                          onChange={(e) => setWorkspaceId(e.target.value)}
                          aria-label="Pilih workspace"
                          className="flex-1 min-h-[38px] rounded-lg border border-control bg-paper px-3 py-1.5 text-xs text-ink focus:outline-none focus:border-accent"
                        >
                          {workspaces.map((ws) => (
                            <option key={ws.id} value={ws.id}>
                              {ws.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={saving || !workspaceId}
                          onClick={() => void saveShare('workspace')}
                          className="min-h-[38px] rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-ink hover:opacity-90 disabled:opacity-50 transition-opacity"
                        >
                          Simpan ke Workspace
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Mode: Public Link Box */}
                {mode === 'public' && token && (
                  <div className="rounded-xl border border-line bg-float p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-ink">Tautan Publik Rapat</span>
                      <span className="rounded-full bg-accent/20 px-2 py-0.5 text-[10px] font-semibold text-accent">
                        Siap Dibagikan
                      </span>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        readOnly
                        value={fullShareUrl}
                        aria-label="Tautan berbagi publik"
                        className="flex-1 min-h-[38px] rounded-lg border border-control bg-paper px-3 py-1.5 font-mono text-xs text-ink focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void copyText(fullShareUrl, 'public')}
                        className="min-h-[38px] rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-ink hover:opacity-90 transition-opacity shrink-0"
                      >
                        {copiedKey === 'public' ? '✓ Link Tersalin' : 'Salin Link'}
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void saveShare('public', true)}
                        className="min-h-[38px] rounded-lg border border-control bg-paper px-3 py-1.5 text-xs font-medium text-ink hover:bg-chrome transition-colors shrink-0"
                      >
                        Reset Token
                      </button>
                    </div>

                    <p className="text-[11px] text-muted leading-relaxed">
                      Penerima tautan dapat membaca notulen dan memutar rekaman audio rapat ini tanpa perlu login. Rapat Anda yang lain tetap aman terlindungi.
                    </p>
                  </div>
                )}

                {/* Direct Meeting Link & Email Invites */}
                <div className="border-t border-line pt-4 space-y-3.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h4 className="font-semibold text-ink">Undang Per Orang via Email</h4>
                      <p className="text-[11px] text-muted">
                        Penerima wajib masuk memakai email yang diundang untuk membuka rapat ini.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void copyText(directMeetingUrl, 'invite')}
                      className="self-start sm:self-auto min-h-[32px] rounded-lg border border-control bg-float px-3 py-1 text-xs font-medium text-ink hover:bg-chrome transition-colors shrink-0"
                    >
                      {copiedKey === 'invite' ? '✓ Tautan Tersalin' : 'Salin Tautan Rapat'}
                    </button>
                  </div>

                  <form onSubmit={handleInviteSubmit} className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="nama@perusahaan.com"
                      aria-label="Email penerima undangan"
                      className="flex-1 min-h-[38px] rounded-lg border border-control bg-paper px-3 py-1.5 text-xs text-ink placeholder:text-muted focus:outline-none focus:border-accent"
                    />
                    <select
                      value={inviteRole}
                      onChange={(e) => setInviteRole(e.target.value === 'editor' ? 'editor' : 'viewer')}
                      aria-label="Peran penerima"
                      className="min-h-[38px] rounded-lg border border-control bg-paper px-3 py-1.5 text-xs text-ink focus:outline-none shrink-0"
                    >
                      <option value="viewer">Bisa Lihat</option>
                      <option value="editor">Bisa Edit</option>
                    </select>
                    <button
                      type="submit"
                      disabled={inviting}
                      className="min-h-[38px] rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-ink hover:opacity-90 disabled:opacity-50 transition-opacity shrink-0"
                    >
                      {inviting ? 'Mengundang...' : 'Undang'}
                    </button>
                  </form>

                  {invites.length === 0 ? (
                    <p className="text-[11px] text-muted py-1">
                      Belum ada email yang diundang secara langsung untuk rapat ini.
                    </p>
                  ) : (
                    <ul className="divide-y divide-line rounded-xl border border-line bg-paper max-h-40 overflow-y-auto">
                      {invites.map((inv) => (
                        <li
                          key={inv.email}
                          className="flex items-center justify-between gap-2 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-ink truncate">{inv.email}</p>
                            <p className="text-[10px] text-muted">
                              {inv.role === 'editor' ? 'Bisa Edit' : 'Bisa Lihat'}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={removingEmail === inv.email}
                            onClick={() => void handleRemoveInvite(inv.email)}
                            className="rounded px-2 py-1 text-[11px] font-medium text-accent hover:bg-accent/10 disabled:opacity-50 transition-colors"
                          >
                            {removingEmail === inv.email ? 'Menghapus...' : 'Hapus'}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Notifications */}
                {status && (
                  <div className="rounded-lg bg-accent/10 border border-accent/20 p-2.5 text-xs text-ink flex items-center gap-2">
                    <span className="text-accent font-bold">✓</span>
                    <span>{status}</span>
                  </div>
                )}
                {error && (
                  <div className="rounded-lg bg-red-500/10 border border-red-500/20 p-2.5 text-xs text-red-400 flex items-center gap-2">
                    <span className="font-bold">⚠</span>
                    <span>{error}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
