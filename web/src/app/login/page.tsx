'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { authClient } from '@/lib/auth-client';
import { extractElectronQuery } from '@/lib/desktop-scheme';

export default function LoginPage() {
  const router = useRouter();
  const [electronQuery, setElectronQuery] = useState<Record<string, string>>({});
  const [rawSearch, setRawSearch] = useState('');
  const [existingUser, setExistingUser] = useState<{ email: string; full_name: string } | null>(null);
  const isElectronFlow = Boolean(electronQuery.client_id && electronQuery.code_challenge);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [handoffDone, setHandoffDone] = useState(false);

  const rawNext = rawSearch ? new URLSearchParams(rawSearch).get('next') : null;
  const nextPath = rawNext && rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/dashboard';

  useEffect(() => {
    const search = window.location.search;
    setRawSearch(search);
    const parsed = extractElectronQuery(search);
    setElectronQuery(parsed);
    if (!parsed.client_id || !parsed.code_challenge) return;
    let active = true;
    void fetch('/api/auth/me', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; user?: { email: string; full_name: string } } | null) => {
        if (active && d?.ok && d.user) setExistingUser(d.user);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  async function handleTransferExisting() {
    setError('');
    setLoading(true);
    try {
      const qs = new URLSearchParams(electronQuery).toString();
      const res = await fetch(`/api/auth/electron/transfer-user?${qs}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ callbackURL: '/dashboard' }),
      });
      if (!res.ok) {
        setError('Sesi portal belum valid. Silakan masuk ulang di bawah.');
        setExistingUser(null);
        return;
      }
      setHandoffDone(true);
      window.dispatchEvent(new Event('cakapp:electron-handoff'));
    } catch {
      setError('Gagal menyambungkan sesi ke Cakapp Desktop.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await authClient.signIn.email({
        email: email.trim().toLowerCase(),
        password,
        ...(isElectronFlow ? { fetchOptions: { query: electronQuery } } : {}),
      });
      if (res.error) {
        setError(res.error.message || 'Gagal masuk. Periksa kembali email dan password Anda.');
        return;
      }
      if (isElectronFlow) {
        setHandoffDone(true);
        window.dispatchEvent(new Event('cakapp:electron-handoff'));
        return;
      }
      router.push(nextPath);
      router.refresh();
    } catch {
      setError('Terjadi kendala jaringan. Coba lagi dalam beberapa saat.');
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogle() {
    setError('');
    setLoading(true);
    try {
      const res = await authClient.signIn.social({
        provider: 'google',
        callbackURL: nextPath,
        ...(isElectronFlow ? { fetchOptions: { query: electronQuery } } : {}),
      });
      if (res?.error) {
        setError(res.error.message || 'Login Google belum tersedia atau gagal.');
      }
    } catch {
      setError('Gagal memulai login Google.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:py-20">
      <div className="rounded-2xl border border-line bg-card p-6 sm:p-8">
        <div className="text-center mb-6">
          <h1 className="font-display text-2xl font-semibold text-ink tracking-tight">
            Masuk ke Cakapp Portal
          </h1>
          <p className="mt-2 text-xs sm:text-sm text-written">
            {isElectronFlow
              ? 'Masuk di browser untuk mengaktifkan sesi aplikasi desktop Cakapp Anda.'
              : 'Akses seluruh transkrip dan notulen rapat Anda dari mana saja.'}
          </p>
        </div>

        {isElectronFlow && existingUser && !handoffDone && (
          <div className="mb-5 rounded-xl border border-secondary-solid/30 bg-secondary-soft/70 p-4 space-y-3">
            <div className="text-xs text-ink">
              <p className="font-semibold">Akun sudah masuk di browser</p>
              <p className="mt-0.5 text-written">{existingUser.full_name || existingUser.email} ({existingUser.email})</p>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={handleTransferExisting}
              className="w-full min-h-[42px] rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-ink hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              {loading ? 'Menyambungkan...' : 'Sambungkan ke Cakapp Desktop Sekarang'}
            </button>
          </div>
        )}

        {handoffDone && (
          <div role="status" className="mb-4 rounded-lg border border-emerald-700/40 bg-emerald-500/10 p-3 text-xs text-ink">
            Login berhasil. Anda sedang dialihkan kembali ke aplikasi desktop Cakapp.
          </div>
        )}

        {error && (
          <div role="alert" className="mb-4 rounded-lg border border-red-700/40 bg-red-500/10 p-3 text-xs text-ink">
            {error}
          </div>
        )}

        <button
          type="button"
          disabled={loading}
          onClick={handleGoogle}
          className="mb-4 flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-xl border border-control bg-float py-2.5 text-xs font-semibold text-ink transition-colors hover:bg-chrome disabled:opacity-50"
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
            <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z" />
            <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z" />
            <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z" />
          </svg>
          Lanjutkan dengan Google
        </button>

        <div className="relative my-4 flex items-center">
          <div className="flex-grow border-t border-line" />
          <span className="mx-3 text-xs text-muted">atau email</span>
          <div className="flex-grow border-t border-line" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-ink mb-1.5" htmlFor="email">
              Email Kantor / Pribadi
            </label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="email@perusahaan.com"
              className="w-full min-h-[44px] rounded-xl border border-control bg-float px-3.5 py-2 text-sm text-ink placeholder:text-muted"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-ink mb-1.5" htmlFor="password">
              Password
            </label>
            <input
              id="password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimal 8 karakter"
              className="w-full min-h-[44px] rounded-xl border border-control bg-float px-3.5 py-2 text-sm text-ink placeholder:text-muted"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[44px] rounded-xl bg-primary py-2.5 text-sm font-semibold text-primary-ink hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            {loading ? 'Memproses...' : 'Masuk ke Akun'}
          </button>
        </form>

        <div className="mt-6 border-t border-line pt-5 text-center text-xs text-written">
          Belum memiliki akun?{' '}
          <a href={`/register${isElectronFlow ? rawSearch : ''}`} className="font-semibold text-accent hover:underline">
            Daftar sekarang
          </a>
        </div>
      </div>
    </div>
  );
}
