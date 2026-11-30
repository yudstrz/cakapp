'use client';

import React, { useCallback, useEffect, useState } from 'react';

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
          ? 'Tautan publik aktif. Siapa pun yang memiliki tautan dapat melihat notulen dan audio rapat ini.'
          : nextMode === 'workspace'
            ? 'Rapat dibagikan ke anggota workspace tim terpilih.'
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
          : `Akses diberikan untuk ${email}. Salin tautan rapat di bawah untuk mengirimnya langsung.`,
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
    <div className="space-y-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-[44px] sm:min-h-[38px] items-center justify-center rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-ink hover:opacity-90 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
      >
        {mode === 'public'
          ? 'Bagikan (Tautan Publik Aktif)'
          : mode === 'workspace'
            ? 'Bagikan (Tim Workspace)'
            : invites.length > 0
              ? `Bagikan (${invites.length} Diundang)`
              : 'Bagikan Rapat'}
      </button>

      {open && (
        <div
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
          }}
          className="rounded-2xl border border-line bg-card p-4 sm:p-5 space-y-4 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-ink">
              Pengaturan Akses & Tautan Berbagi
            </h3>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="min-h-[36px] rounded-lg border border-control bg-float px-2.5 text-xs font-medium text-ink hover:bg-chrome"
            >
              Tutup
            </button>
          </div>

          {loadingPanel ? (
            <p className="text-muted py-2">Memuat pengaturan akses...</p>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {([
                  ['private', 'Private', 'Hanya Anda dan email yang diundang.'],
                  ['workspace', 'Team Workspace', 'Dapat diakses rekan satu workspace.'],
                  ['public', 'Public Web Link', 'Tautan read-only tanpa login.'],
                ] as const).map(([key, title, desc]) => (
                  <button
                    key={key}
                    type="button"
                    disabled={saving}
                    aria-pressed={mode === key}
                    onClick={() => {
                      setMode(key);
                      if (key !== 'workspace') void saveShare(key);
                    }}
                    className={`text-left rounded-xl border p-3 transition-colors min-h-[44px] ${
                      mode === key
                        ? 'border-accent bg-float text-ink'
                        : 'border-line bg-paper text-written hover:bg-chrome'
                    }`}
                  >
                    <p className="font-semibold text-ink">{title}</p>
                    <p className="mt-0.5 text-[11px] text-muted">{desc}</p>
                  </button>
                ))}
              </div>

              {mode === 'workspace' && (
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                  {workspaces.length === 0 ? (
                    <p className="text-written">
                      Belum ada workspace tim. Buat workspace terlebih dahulu di halaman Dashboard.
                    </p>
                  ) : (
                    <>
                      <select
                        value={workspaceId}
                        onChange={(e) => setWorkspaceId(e.target.value)}
                        aria-label="Pilih workspace"
                        className="flex-1 min-h-[44px] sm:min-h-[36px] rounded-lg border border-control bg-float px-3 py-1.5 text-xs text-ink"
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
                        className="min-h-[44px] sm:min-h-[36px] rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-ink hover:opacity-90"
                      >
                        Simpan ke Workspace
                      </button>
                    </>
                  )}
                </div>
              )}

              {mode === 'public' && token && (
                <div className="space-y-2 pt-1">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      readOnly
                      value={fullShareUrl}
                      aria-label="Tautan berbagi publik"
                      className="flex-1 min-h-[44px] sm:min-h-[36px] rounded-lg border border-control bg-float px-3 py-1.5 font-mono text-xs text-ink"
                    />
                    <button
                      type="button"
                      onClick={() => void copyText(fullShareUrl, 'public')}
                      className="min-h-[44px] sm:min-h-[36px] rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-ink hover:opacity-90"
                    >
                      {copiedKey === 'public' ? 'Link Tersalin' : 'Salin Link'}
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void saveShare('public', true)}
                      className="min-h-[44px] sm:min-h-[36px] rounded-lg border border-control bg-float px-3 py-1.5 text-xs font-medium text-ink hover:bg-chrome"
                    >
                      Reset Link
                    </button>
                  </div>
                  <p className="text-[11px] text-muted">
                    Penerima tautan hanya dapat melihat rapat ini saja dan tidak dapat membuka rapat Anda yang lain.
                  </p>
                </div>
              )}

              <div className="border-t border-line pt-4 space-y-3">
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
                    className="self-start sm:self-auto min-h-[36px] rounded-lg border border-control bg-float px-3 py-1 text-[11px] font-medium text-ink hover:bg-chrome"
                  >
                    {copiedKey === 'invite' ? 'Tautan Rapat Tersalin' : 'Salin Tautan Rapat'}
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
                    className="flex-1 min-h-[44px] sm:min-h-[36px] rounded-lg border border-control bg-float px-3 py-1.5 text-xs text-ink placeholder:text-muted"
                  />
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value === 'editor' ? 'editor' : 'viewer')}
                    aria-label="Peran penerima"
                    className="min-h-[44px] sm:min-h-[36px] rounded-lg border border-control bg-float px-3 py-1.5 text-xs text-ink"
                  >
                    <option value="viewer">Bisa Lihat</option>
                    <option value="editor">Bisa Edit</option>
                  </select>
                  <button
                    type="submit"
                    disabled={inviting}
                    className="min-h-[44px] sm:min-h-[36px] rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-ink hover:opacity-90 disabled:opacity-50"
                  >
                    {inviting ? 'Mengundang...' : 'Undang'}
                  </button>
                </form>

                {invites.length === 0 ? (
                  <p className="text-[11px] text-muted">
                    Belum ada email yang diundang secara langsung untuk rapat ini.
                  </p>
                ) : (
                  <ul className="divide-y divide-line rounded-xl border border-line bg-paper">
                    {invites.map((inv) => (
                      <li
                        key={inv.email}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-ink truncate">{inv.email}</p>
                          <p className="text-[11px] text-muted">
                            {inv.role === 'editor' ? 'Bisa Edit' : 'Bisa Lihat'}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={removingEmail === inv.email}
                          onClick={() => void handleRemoveInvite(inv.email)}
                          className="self-start sm:self-auto min-h-[36px] rounded-lg border border-control bg-float px-2.5 py-1 text-[11px] font-medium text-ink hover:bg-chrome disabled:opacity-50"
                        >
                          {removingEmail === inv.email ? 'Menghapus...' : 'Hapus'}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}

          {status && <p role="status" className="text-ink font-medium">{status}</p>}
          {error && <p role="alert" className="text-accent font-medium">{error}</p>}
        </div>
      )}
    </div>
  );
}
