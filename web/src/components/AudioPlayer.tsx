'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { uploadAudioChunksToCloud } from '@/lib/audio-upload-client';

export type TranscriptItem = {
  id: number;
  speaker: string;
  role?: string;
  track: 'me' | 'them';
  start_ms: number;
  end_ms: number;
  text: string;
};

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export default function AudioPlayer({
  audioUrl,
  transcripts,
  durationMs,
  meetingId,
  canUploadCloudAudio = false,
  notesContent,
  defaultTab = 'notes',
}: {
  audioUrl: string | null;
  transcripts: TranscriptItem[];
  durationMs?: number | null;
  meetingId?: string;
  canUploadCloudAudio?: boolean;
  notesContent?: React.ReactNode;
  defaultTab?: 'notes' | 'transcript';
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeRowRef = useRef<HTMLDivElement | null>(null);
  const [effectiveUrl, setEffectiveUrl] = useState<string | null>(audioUrl);
  const [localObjectUrl, setLocalObjectUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState<number>(1);
  const [autoScroll, setAutoScroll] = useState(true);
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [audioMsg, setAudioMsg] = useState('');
  const [audioError, setAudioError] = useState('');

  // UX Navigation & Filtering
  const [activeTab, setActiveTab] = useState<'notes' | 'transcript'>(
    notesContent ? defaultTab : 'transcript',
  );
  const [isSplit, setIsSplit] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [speakerFilter, setSpeakerFilter] = useState<'all' | 'me' | 'them'>('all');

  useEffect(() => {
    setEffectiveUrl(audioUrl);
  }, [audioUrl]);

  useEffect(() => {
    return () => {
      if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
    };
  }, [localObjectUrl]);

  const fallbackDurationSec = useMemo(() => {
    if (durationMs && durationMs > 0) return durationMs / 1000;
    const lastEnd = transcripts.reduce((max, t) => Math.max(max, Number(t.end_ms) || 0), 0);
    return lastEnd > 0 ? lastEnd / 1000 : 0;
  }, [durationMs, transcripts]);

  const effectiveDuration = duration > 0 ? duration : fallbackDurationSec;
  const currentMs = currentTime * 1000;

  const activeTranscript = useMemo(
    () => transcripts.find((t) => currentMs >= t.start_ms && currentMs <= t.end_ms) ?? null,
    [transcripts, currentMs],
  );

  const filteredTranscripts = useMemo(() => {
    return transcripts.filter((t) => {
      if (speakerFilter !== 'all' && t.track !== speakerFilter) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const textMatch = t.text.toLowerCase().includes(q);
        const speakerMatch = (t.speaker || '').toLowerCase().includes(q);
        if (!textMatch && !speakerMatch) return false;
      }
      return true;
    });
  }, [transcripts, speakerFilter, searchQuery]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !effectiveUrl) return;

    const onTimeUpdate = () => setCurrentTime(audio.currentTime);
    const onLoadedMetadata = () => {
      if (audio.duration && Number.isFinite(audio.duration)) {
        setDuration(audio.duration);
      }
    };
    const onEnded = () => setIsPlaying(false);
    const onError = () => {
      setIsPlaying(false);
      setAudioError('File audio tidak dapat diputar di browser ini.');
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
  }, [effectiveUrl]);

  useEffect(() => {
    if (autoScroll && isPlaying && activeRowRef.current) {
      activeRowRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [activeTranscript?.id, autoScroll, isPlaying]);

  function togglePlay() {
    const audio = audioRef.current;
    if (!audio || !effectiveUrl) return;
    setAudioError('');
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      audio.playbackRate = speed;
      audio.play().then(() => setIsPlaying(true)).catch(() => setAudioError('Gagal memulai pemutaran audio.'));
    }
  }

  function handleSeek(e: React.ChangeEvent<HTMLInputElement>) {
    const audio = audioRef.current;
    if (!audio) return;
    const targetTime = Number(e.target.value);
    audio.currentTime = targetTime;
    setCurrentTime(targetTime);
  }

  function skipSeconds(delta: number) {
    const audio = audioRef.current;
    if (!audio) return;
    const next = Math.max(0, Math.min(effectiveDuration || audio.duration || 0, audio.currentTime + delta));
    audio.currentTime = next;
    setCurrentTime(next);
  }

  function seekTo(ms: number) {
    const audio = audioRef.current;
    if (!audio || !effectiveUrl) return;
    const targetSeconds = ms / 1000;
    audio.currentTime = targetSeconds;
    setCurrentTime(targetSeconds);
    audio.playbackRate = speed;
    if (!isPlaying) {
      audio.play().then(() => setIsPlaying(true)).catch(() => {});
    }
  }

  function cycleSpeed() {
    const speeds = [1, 1.25, 1.5, 2];
    const next = speeds[(speeds.indexOf(speed) + 1) % speeds.length];
    setSpeed(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  }

  async function copyTranscript() {
    const text = transcripts
      .map((tr) => `[${formatTime(tr.start_ms / 1000)}] ${tr.speaker || 'Peserta'}: ${tr.text}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTranscript(true);
      setTimeout(() => setCopiedTranscript(false), 2000);
    } catch {
      // Ignore clipboard permission failure.
    }
  }

  function handleLoadLocalAudio(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
    const url = URL.createObjectURL(file);
    setLocalObjectUrl(url);
    setEffectiveUrl(url);
    setAudioError('');
    setAudioMsg(`Memutar audio lokal: ${file.name}`);
  }

  async function handleUploadCloudAudio(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !meetingId) return;
    setUploadingAudio(true);
    setAudioError('');
    setAudioMsg('Mengunggah audio ke cloud...');
    try {
      const uploadedUrl = await uploadAudioChunksToCloud({
        meetingId,
        audio: file,
        mimeType: file.type,
        onProgress: (p, tot) => setAudioMsg(`Mengunggah bagian audio (${p}/${tot})...`),
      });
      setEffectiveUrl(`${uploadedUrl}?v=${Date.now()}`);
      setAudioMsg('Audio berhasil disimpan ke cloud dan siap diputar dari mana saja.');
    } catch (err) {
      setAudioMsg('');
      setAudioError(err instanceof Error ? err.message : 'Gagal mengunggah rekaman ke cloud.');
    } finally {
      setUploadingAudio(false);
    }
  }

  const renderTranscriptPanel = () => (
    <div className="rounded-2xl border border-line bg-float p-4 sm:p-6 space-y-4">
      {/* Header with Title and Search/Controls */}
      <div className="flex flex-col gap-3 pb-3 border-b border-line">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-base sm:text-lg font-semibold text-ink">
              Transkrip Percakapan
            </h2>
            <span className="rounded-full bg-card px-2.5 py-0.5 text-xs text-written border border-line font-medium">
              {filteredTranscripts.length}{filteredTranscripts.length !== transcripts.length ? ` / ${transcripts.length}` : ''} baris
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={autoScroll}
              onClick={() => setAutoScroll((v) => !v)}
              className="min-h-[36px] sm:min-h-[32px] rounded-lg border border-control bg-paper px-3 py-1 text-xs font-medium text-ink hover:bg-chrome transition-colors"
            >
              {autoScroll ? 'Auto-gulir: Aktif' : 'Auto-gulir: Mati'}
            </button>
            <button
              type="button"
              disabled={transcripts.length === 0}
              onClick={() => void copyTranscript()}
              className="min-h-[36px] sm:min-h-[32px] rounded-lg border border-control bg-paper px-3 py-1 text-xs font-semibold text-ink hover:bg-chrome disabled:opacity-50 transition-colors"
            >
              {copiedTranscript ? 'Transkrip Tersalin' : 'Salin Transkrip'}
            </button>
          </div>
        </div>

        {/* Filter and Search Bar */}
        <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center justify-between pt-1">
          <div className="relative flex-1 max-w-sm">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari kata dalam percakapan..."
              className="w-full rounded-lg border border-control bg-paper pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-muted focus:border-accent focus:outline-none transition-colors"
            />
            <svg
              className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted hover:text-ink"
              >
                ✕
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 text-xs bg-paper/60 p-1 rounded-lg border border-line shrink-0">
            <span className="text-[11px] text-muted px-2 font-medium">Pembicara:</span>
            <button
              type="button"
              onClick={() => setSpeakerFilter('all')}
              className={`px-2.5 py-1 rounded text-xs transition-colors ${
                speakerFilter === 'all'
                  ? 'bg-primary text-primary-ink font-semibold'
                  : 'text-muted hover:text-ink'
              }`}
            >
              Semua
            </button>
            <button
              type="button"
              onClick={() => setSpeakerFilter('me')}
              className={`px-2.5 py-1 rounded text-xs transition-colors ${
                speakerFilter === 'me'
                  ? 'bg-primary text-primary-ink font-semibold'
                  : 'text-muted hover:text-ink'
              }`}
            >
              Anda
            </button>
            <button
              type="button"
              onClick={() => setSpeakerFilter('them')}
              className={`px-2.5 py-1 rounded text-xs transition-colors ${
                speakerFilter === 'them'
                  ? 'bg-primary text-primary-ink font-semibold'
                  : 'text-muted hover:text-ink'
              }`}
            >
              Peserta
            </button>
          </div>
        </div>
      </div>

      {/* Transcript Scrollable Area */}
      {transcripts.length === 0 ? (
        <p className="py-8 text-center text-xs sm:text-sm text-muted">
          Belum ada baris transkrip untuk rapat ini.
        </p>
      ) : filteredTranscripts.length === 0 ? (
        <p className="py-8 text-center text-xs sm:text-sm text-muted">
          Tidak ada percakapan yang cocok dengan penyaringan &quot;{searchQuery}&quot;.
        </p>
      ) : (
        <div className="max-h-[600px] overflow-y-auto space-y-2.5 pr-1.5 focus:outline-none">
          {filteredTranscripts.map((tr) => {
            const isMe = tr.track === 'me';
            const isActive = activeTranscript?.id === tr.id;
            const words = tr.text.trim().split(/\s+/).filter(Boolean);
            const segSpan = Math.max(1, tr.end_ms - tr.start_ms);
            const progressRatio = isActive
              ? Math.max(0, Math.min(1, (currentMs - tr.start_ms) / segSpan))
              : 0;
            const activeWordIdx = isActive && words.length > 0
              ? Math.min(words.length - 1, Math.floor(progressRatio * words.length))
              : -1;

            return (
              <div
                key={tr.id}
                ref={isActive ? activeRowRef : undefined}
                className={`flex flex-col sm:flex-row gap-2 sm:gap-3 text-xs sm:text-sm p-3.5 rounded-xl border transition-colors ${
                  isActive
                    ? 'bg-card border-accent shadow-sm'
                    : 'bg-paper/40 border-transparent hover:border-line hover:bg-card/60'
                }`}
              >
                <div className="shrink-0">
                  <button
                    type="button"
                    disabled={!effectiveUrl}
                    onClick={() => seekTo(tr.start_ms)}
                    title={effectiveUrl ? `Putar mulai ${formatTime(tr.start_ms / 1000)}` : undefined}
                    className={`min-h-[36px] sm:min-h-[28px] rounded-md px-2 py-1 font-mono text-xs transition-colors ${
                      isActive
                        ? 'bg-primary text-primary-ink font-semibold'
                        : 'border border-line bg-float text-written hover:bg-chrome disabled:cursor-default'
                    }`}
                  >
                    {formatTime(tr.start_ms / 1000)}
                  </button>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="text-xs font-semibold text-ink">
                      {tr.speaker || (isMe ? 'Anda' : 'Peserta')}
                    </span>
                    {tr.role && <span className="text-xs text-muted">{tr.role}</span>}
                    <span className="text-[11px] text-muted">
                      ({isMe ? 'Mikrofon' : 'Audio Rapat'})
                    </span>
                  </div>

                  <p className="leading-relaxed text-written">
                    {words.map((word, wIdx) => {
                      const wordStartMs = tr.start_ms + Math.round((wIdx / Math.max(1, words.length)) * segSpan);
                      const wordHighlighted = isActive && wIdx <= activeWordIdx;
                      return (
                        <React.Fragment key={wIdx}>
                          {effectiveUrl ? (
                            <button
                              type="button"
                              onClick={() => seekTo(wordStartMs)}
                              className={`inline text-left rounded px-0.5 transition-colors hover:text-ink ${
                                wordHighlighted ? 'bg-accent/20 text-ink font-semibold' : ''
                              }`}
                            >
                              {word}
                            </button>
                          ) : (
                            <span>{word}</span>
                          )}
                          {wIdx < words.length - 1 ? ' ' : ''}
                        </React.Fragment>
                      );
                    })}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      {effectiveUrl && <audio ref={audioRef} src={effectiveUrl} preload="metadata" />}

      {/* Audio Player Bar */}
      <div className="rounded-2xl border border-line bg-card p-4 sm:p-5 space-y-3">
        {effectiveUrl ? (
          <>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={togglePlay}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-ink hover:opacity-90 transition-opacity"
                  aria-label={isPlaying ? 'Jeda audio' : 'Putar audio'}
                >
                  {isPlaying ? (
                    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="6" y="4" width="4" height="16" />
                      <rect x="14" y="4" width="4" height="16" />
                    </svg>
                  ) : (
                    <svg className="w-5 h-5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                  )}
                </button>

                <div>
                  <p className="text-xs sm:text-sm font-semibold text-ink">
                    Rekaman Audio Rapat
                  </p>
                  <p className="text-xs text-written mt-0.5">
                    Klik kalimat atau kata pada transkrip untuk melompat tepat ke detik pembicaraan.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 self-end sm:self-center">
                <button
                  type="button"
                  onClick={() => skipSeconds(-10)}
                  aria-label="Mundur 10 detik"
                  className="min-h-[44px] sm:min-h-[34px] rounded-lg border border-control bg-float px-2.5 text-xs font-medium text-ink hover:bg-chrome"
                >
                  -10d
                </button>
                <button
                  type="button"
                  onClick={cycleSpeed}
                  aria-label={`Kecepatan putar ${speed}x`}
                  className="min-h-[44px] sm:min-h-[34px] rounded-lg border border-control bg-float px-2.5 font-mono text-xs font-medium text-ink hover:bg-chrome"
                >
                  {speed}x
                </button>
                <button
                  type="button"
                  onClick={() => skipSeconds(10)}
                  aria-label="Maju 10 detik"
                  className="min-h-[44px] sm:min-h-[34px] rounded-lg border border-control bg-float px-2.5 text-xs font-medium text-ink hover:bg-chrome"
                >
                  +10d
                </button>
                <span className="font-mono text-xs text-written ml-1">
                  {formatTime(currentTime)} / {formatTime(effectiveDuration)}
                </span>
              </div>
            </div>

            <div>
              <input
                type="range"
                aria-label="Posisi pemutaran audio"
                min={0}
                max={effectiveDuration || 1}
                step={0.1}
                value={currentTime}
                onChange={handleSeek}
                className="w-full h-2 bg-line rounded-lg appearance-none cursor-pointer accent-[var(--accent)]"
              />
            </div>
          </>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs sm:text-sm font-semibold text-ink">
                Audio Disimpan Lokal di Komputer Perekam
              </p>
              <p className="text-xs text-written leading-relaxed">
                Demi privasi, file audio mentah tidak otomatis diunggah ke cloud. Anda tetap dapat membaca transkrip lengkap di bawah atau memuat file audio secara manual.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label className="inline-flex min-h-[44px] sm:min-h-[36px] cursor-pointer items-center justify-center rounded-xl border border-control bg-float px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-chrome">
                <span>Putar File Lokal</span>
                <input
                  type="file"
                  accept="audio/*"
                  onChange={handleLoadLocalAudio}
                  className="sr-only"
                />
              </label>

              {canUploadCloudAudio && meetingId && (
                <label className="inline-flex min-h-[44px] sm:min-h-[36px] cursor-pointer items-center justify-center rounded-xl bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-ink hover:opacity-90">
                  <span>{uploadingAudio ? 'Mengunggah...' : 'Upload Audio ke Cloud'}</span>
                  <input
                    type="file"
                    accept="audio/*"
                    disabled={uploadingAudio}
                    onChange={(e) => void handleUploadCloudAudio(e)}
                    className="sr-only"
                  />
                </label>
              )}
            </div>
          </div>
        )}

        {audioMsg && <p role="status" className="text-xs text-ink font-medium">{audioMsg}</p>}
        {audioError && <p role="alert" className="text-xs text-accent font-medium">{audioError}</p>}
      </div>

      {/* Content Navigation: Tabs / Split View if notesContent is provided */}
      {notesContent ? (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-line pb-2">
            <div className="flex items-center gap-1.5 p-1 bg-float rounded-xl border border-line">
              <button
                type="button"
                onClick={() => setActiveTab('notes')}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all ${
                  activeTab === 'notes' && !isSplit
                    ? 'bg-card text-ink shadow-sm border border-control'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <svg className="w-4 h-4 text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                <span>Ringkasan & Notulen</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('transcript')}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all ${
                  activeTab === 'transcript' && !isSplit
                    ? 'bg-card text-ink shadow-sm border border-control'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <svg className="w-4 h-4 text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                </svg>
                <span>Transkrip Percakapan</span>
                <span className="ml-0.5 rounded-full bg-paper px-2 py-0.5 text-[10px] text-written font-mono border border-line">
                  {transcripts.length}
                </span>
              </button>
            </div>

            <div className="hidden lg:flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsSplit((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  isSplit
                    ? 'bg-accent/10 border-accent text-accent font-semibold'
                    : 'bg-float border-control text-ink hover:bg-chrome'
                }`}
                title="Tampilkan ringkasan dan transkrip berdampingan"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17V7m0 10a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2h2a2 2 0 012 2m0 10a2 2 0 002 2h2a2 2 0 002-2M9 7a2 2 0 012-2h2a2 2 0 012 2m0 10V7m0 10a2 2 0 002 2h2a2 2 0 002-2V7a2 2 0 00-2-2h-2a2 2 0 00-2 2" />
                </svg>
                <span>{isSplit ? 'Mode Tab Tunggal' : 'Tampilan Berdampingan'}</span>
              </button>
            </div>
          </div>

          {isSplit ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              <div className="space-y-4 max-h-[calc(100vh-250px)] min-h-[480px] overflow-y-auto pr-1">
                {notesContent}
              </div>
              <div className="space-y-4 max-h-[calc(100vh-250px)] min-h-[480px] overflow-y-auto pr-1">
                {renderTranscriptPanel()}
              </div>
            </div>
          ) : (
            <div>
              {activeTab === 'notes' ? (
                <div className="space-y-4">
                  {notesContent}
                  {transcripts.length > 0 && (
                    <div className="flex justify-end pt-2">
                      <button
                        type="button"
                        onClick={() => setActiveTab('transcript')}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent hover:underline"
                      >
                        <span>Lihat Transkrip Percakapan ({transcripts.length} baris)</span>
                        <span>→</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex justify-between items-center pb-1">
                    <button
                      type="button"
                      onClick={() => setActiveTab('notes')}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent hover:underline"
                    >
                      <span>← Kembali ke Ringkasan & Notulen</span>
                    </button>
                  </div>
                  {renderTranscriptPanel()}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        renderTranscriptPanel()
      )}
    </div>
  );
}
