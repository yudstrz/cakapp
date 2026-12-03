'use client';

import React, { useEffect, useState } from 'react';

export type VisitorOs = 'windows' | 'mac' | 'mac-intel' | 'linux';

export const WINDOWS_INSTALLER_URL = 'https://github.com/yudstrz/cakapp/releases/latest/download/Cakapp-windows-x64.exe';
export const RELEASES_PAGE_URL = 'https://github.com/yudstrz/cakapp/releases';

export function detectVisitorOs(userAgent: string): VisitorOs {
  const ua = userAgent.toLowerCase();
  if (ua.includes('mac os') || ua.includes('macintosh')) return ua.includes('intel') ? 'mac-intel' : 'mac';
  if (ua.includes('linux') && !ua.includes('android')) return 'linux';
  return 'windows';
}

const OS_META: Record<
  VisitorOs,
  {
    name: string;
    subtitle: string;
    fileLabel: string;
    primaryUrl: string;
    primaryLabel: string;
    chipLabel: string;
  }
> = {
  windows: {
    name: 'Windows 10 / 11 (x64)',
    subtitle: 'Perekam audio sistem WASAPI tanpa bot, Whisper & LLM lokal + sinkronisasi cloud.',
    fileLabel: 'Cakapp-windows-x64.exe',
    primaryUrl: WINDOWS_INSTALLER_URL,
    primaryLabel: 'Unduh Cakapp untuk Windows (.exe)',
    chipLabel: 'Windows (.exe)',
  },
  mac: {
    name: 'macOS (Apple Silicon)',
    subtitle: 'CoreAudio process tap + Apple SpeechAnalyzer untuk Mac M1/M2/M3/M4 (macOS 14.4+).',
    fileLabel: 'Cakapp-macos-arm64.dmg',
    primaryUrl: 'https://github.com/yudstrz/cakapp/releases/latest/download/Cakapp-macos-arm64.dmg',
    primaryLabel: 'Unduh untuk Mac Apple Silicon (.dmg)',
    chipLabel: 'macOS Apple Silicon',
  },
  'mac-intel': {
    name: 'macOS (Intel x64)',
    subtitle: 'CoreAudio process tap + Whisper lokal untuk Mac prosesor Intel (macOS 14.4+).',
    fileLabel: 'Cakapp-macos-x64.dmg',
    primaryUrl: 'https://github.com/yudstrz/cakapp/releases/latest/download/Cakapp-macos-x64.dmg',
    primaryLabel: 'Unduh untuk Mac Intel (.dmg)',
    chipLabel: 'macOS Intel',
  },
  linux: {
    name: 'Linux (x64 AppImage / .deb)',
    subtitle: 'PipeWire/ALSA native audio capture untuk Ubuntu 22.04+, tersedia sebagai AppImage & .deb.',
    fileLabel: 'Cakapp-linux-x64.AppImage',
    primaryUrl: 'https://github.com/yudstrz/cakapp/releases/latest/download/Cakapp-linux-x64.AppImage',
    primaryLabel: 'Unduh Cakapp untuk Linux (.AppImage)',
    chipLabel: 'Linux (.AppImage)',
  },
};

export default function DesktopDownloadHub({ compact = false }: { compact?: boolean }) {
  const [os, setOs] = useState<VisitorOs>('windows');

  useEffect(() => {
    setOs(detectVisitorOs(navigator.userAgent || ''));
  }, []);

  const current = OS_META[os];

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-line bg-card p-5 sm:p-7">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-2 max-w-xl">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span>Platform:</span>
              <span className="font-semibold text-ink">{current.name}</span>
              <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary-soft px-2 py-0.5 text-[11px] font-semibold text-secondary">
                <span className="h-1.5 w-1.5 rounded-full bg-secondary-solid" aria-hidden="true" />
                Siap Diunduh
              </span>
            </div>
            <h2 className="font-display text-xl sm:text-2xl font-semibold text-ink">
              {current.fileLabel}
            </h2>
            <p className="text-xs sm:text-sm text-written leading-relaxed">
              {current.subtitle}
            </p>
          </div>

          <div className="flex flex-col gap-2.5 shrink-0">
            <a
              href={current.primaryUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-primary px-6 py-3 text-sm font-semibold text-primary-ink hover:opacity-90 transition-opacity text-center"
            >
              {current.primaryLabel}
            </a>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-line flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Pilih Sistem Operasi">
            <span className="text-xs text-muted mr-1">Format lain:</span>
            {(['windows', 'mac', 'mac-intel', 'linux'] as const).map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={os === item}
                onClick={() => setOs(item)}
                className={`min-h-[44px] sm:min-h-[34px] rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  os === item
                    ? 'bg-primary text-primary-ink border border-primary'
                    : 'border border-control bg-float text-ink hover:bg-chrome'
                }`}
              >
                {OS_META[item].chipLabel}
              </button>
            ))}
          </div>

          <a
            href={RELEASES_PAGE_URL}
            target="_blank"
            rel="noreferrer"
            className="text-xs font-medium text-accent hover:underline py-2"
          >
            Semua rilis di GitHub
          </a>
        </div>
      </div>

      {!compact && (
        <div className="rounded-2xl border border-line bg-float p-5 sm:p-7">
          <h3 className="font-display text-base sm:text-lg font-semibold text-ink mb-4">
            Cara Mulai Menggunakan
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs sm:text-sm">
            <div className="rounded-xl border border-line bg-paper p-4 space-y-1">
              <p className="font-semibold text-ink">1. Pasang &amp; Masuk Akun</p>
              <p className="text-written leading-relaxed">
                Jalankan installer untuk Windows, macOS (Apple Silicon atau Intel), atau Linux. Masuk sekali agar notulen tersinkron ke web portal dan dapat memakai Cloud AI bersama.
              </p>
            </div>
            <div className="rounded-xl border border-line bg-paper p-4 space-y-1">
              <p className="font-semibold text-ink">2. Rekam Rapat Tanpa Bot</p>
              <p className="text-written leading-relaxed">
                Buka Zoom, Google Meet, atau Microsoft Teams seperti biasa. Cakapp merekam audio langsung dari sistem tanpa mengirim peserta bot ke ruang rapat.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
