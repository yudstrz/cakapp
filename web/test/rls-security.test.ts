import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { neon } from '@neondatabase/serverless';

const mockGetSession = vi.fn();
const mockSql = vi.fn();

vi.mock('@/lib/better-auth', () => ({
  auth: {
    api: {
      getSession: (...args: unknown[]) => mockGetSession(...args),
    },
  },
}));

vi.mock('@/lib/neon', () => ({
  getDb: () => mockSql,
}));

import {
  getMeetingAccess,
  getPublicSharedMeeting,
  resetPortalSchemaCacheForTests,
  runWithRls,
} from '@/lib/meetings';
import { POST as syncPost } from '@/app/api/sync/route';
import { POST as sharePost } from '@/app/api/meetings/[id]/share/route';
import { DELETE as audioDelete } from '@/app/api/meetings/[id]/audio/route';

function resolveDatabaseUrl(): string | undefined {
  if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED) {
    return process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED;
  }
  for (const envPath of [
    join(process.cwd(), '.env'),
    join(process.cwd(), '..', '.env'),
  ]) {
    if (!existsSync(envPath)) continue;
    const raw = readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = /^(DATABASE_URL(?:_UNPOOLED)?)=["']?([^"'\r\n]+)["']?/.exec(line.trim());
      if (m) return m[2];
    }
  }
  return undefined;
}

function makeReq(url: string, method: string, body?: unknown) {
  return new NextRequest(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}

describe('Enterprise Multi-Tenant RLS & RBAC Isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPortalSchemaCacheForTests();
  });

  describe('API UUID Manipulation & Privilege Escalation Guards', () => {
    it('blocks Employee from hijacking or overwriting a Director meeting or unowned record', async () => {
      mockGetSession.mockResolvedValue({
        user: { id: 'karyawan-uuid', email: 'karyawan@perusahaan.co.id' },
        session: { id: 'sess-k' },
      });

      mockSql.mockImplementation(async (strings: TemplateStringsArray) => {
        const q = strings.join('?');
        if (q.includes('SELECT user_id, EXTRACT(EPOCH FROM updated_at)')) {
          return [{ user_id: 'direktur-uuid', updated_at_ms: Date.now() }];
        }
        return [];
      });

      const res = await syncPost(
        makeReq('https://cakapp.test/api/sync', 'POST', {
          kind: 'meeting',
          meeting: { id: 'direktur-meeting-uuid', title: 'Disisipi', startedAt: Date.now(), state: 'done' },
          segments: [],
          notes: { mine: 'Bypass', enhanced: null },
        }),
      );
      expect(res.status).toBe(403);

      // Even if a legacy row had user_id = NULL, overwrite must be rejected
      mockSql.mockImplementation(async (strings: TemplateStringsArray) => {
        const q = strings.join('?');
        if (q.includes('SELECT user_id FROM folders WHERE id =')) {
          return [{ user_id: null }];
        }
        return [];
      });

      const folderRes = await syncPost(
        makeReq('https://cakapp.test/api/sync', 'POST', {
          kind: 'folder',
          folder: { id: 'legacy-null-folder', name: 'Ambil Alih' },
        }),
      );
      expect(folderRes.status).toBe(403);
    });

    it('blocks sharing a meeting to a workspace where caller is neither owner nor member', async () => {
      mockGetSession.mockResolvedValue({
        user: { id: 'karyawan-uuid', email: 'karyawan@perusahaan.co.id' },
        session: { id: 'sess-k' },
      });

      mockSql.mockImplementation(async (strings: TemplateStringsArray) => {
        const q = strings.join('?');
        if (q.includes('FROM meetings') && q.includes('WHERE id =')) {
          return [{
            id: 'karyawan-meeting-1',
            user_id: 'karyawan-uuid',
            workspace_id: null,
            title: 'Draft Karyawan',
            started_at: 1_700_000_000_000,
            ended_at: null,
            attendees: [],
            language: 'id',
            app: 'zoom',
            state: 'done',
            share_token: null,
            share_mode: 'private',
            audio_url: null,
            audio_mime: null,
          }];
        }
        return [];
      });

      const res = await sharePost(
        makeReq('https://cakapp.test/api/meetings/karyawan-meeting-1/share', 'POST', {
          shareMode: 'workspace',
          workspaceId: 'ws-direksi-rahasia',
        }),
        { params: Promise.resolve({ id: 'karyawan-meeting-1' }) },
      );
      expect(res.status).toBe(403);
    });

    it('restricts cloud audio DELETE strictly to meeting Owner (Editor gets 403)', async () => {
      mockGetSession.mockResolvedValue({
        user: { id: 'editor-uuid', email: 'editor@perusahaan.co.id' },
        session: { id: 'sess-e' },
      });

      mockSql.mockImplementation(async (strings: TemplateStringsArray) => {
        const q = strings.join('?');
        if (q.includes('FROM meetings') && q.includes('WHERE id =')) {
          return [{
            id: 'shared-ws-meeting',
            user_id: 'direktur-uuid',
            workspace_id: 'ws-board',
            title: 'Rapat Direksi',
            started_at: 1_700_000_000_000,
            ended_at: null,
            attendees: [],
            language: 'id',
            app: 'zoom',
            state: 'done',
            share_token: null,
            share_mode: 'workspace',
            audio_url: '/api/meetings/shared-ws-meeting/audio',
            audio_mime: 'audio/webm',
          }];
        }
        if (q.includes('SELECT role FROM workspace_members')) {
          return [{ role: 'editor' }];
        }
        return [];
      });

      const res = await audioDelete(
        makeReq('https://cakapp.test/api/meetings/shared-ws-meeting/audio', 'DELETE'),
        { params: Promise.resolve({ id: 'shared-ws-meeting' }) },
      );
      expect(res.status).toBe(403);
    });
  });

  const dbUrl = resolveDatabaseUrl();
  const describeLive = dbUrl ? describe : describe.skip;

  describeLive('Live Neon PostgreSQL RLS (cakapp_tenant NOBYPASSRLS)', () => {
    it('isolates Director meetings, notes, transcripts, audio chunks, and folders from Employee UUID queries', async () => {
      const liveSql = neon(dbUrl!);
      const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const dirId = `rls_dir_${suffix}`;
      const empId = `rls_emp_${suffix}`;
      const empEmail = `emp.${suffix}@cakapp.test`;
      const meetingId = `rls_mtg_${suffix}`;
      const folderId = `rls_fld_${suffix}`;
      const wsId = `rls_ws_${suffix}`;
      const shareToken = `rls_tok_${suffix}`;

      try {
        resetPortalSchemaCacheForTests();

        // Seed Director private records under Director RLS context
        await getMeetingAccess(liveSql, 'non-existent-bootstrap', dirId);
        await runWithRls(liveSql, { userId: dirId }, () => [
          liveSql`
            INSERT INTO profiles (id, email, full_name)
            VALUES (${dirId}, ${`dir.${suffix}@cakapp.test`}, 'Direktur Test')
            ON CONFLICT (id) DO NOTHING
          ` as unknown as ReturnType<typeof liveSql>,
          liveSql`
            INSERT INTO folders (id, user_id, name, color, icon)
            VALUES (${folderId}, ${dirId}, 'Folder Rahasia Direksi', 'blue', 'folder')
          ` as unknown as ReturnType<typeof liveSql>,
          liveSql`
            INSERT INTO meetings (id, user_id, title, started_at, ended_at, app, state, language, share_mode, share_token)
            VALUES (${meetingId}, ${dirId}, 'Strategi Akuisisi 2027', 1700000000000, 1700003600000, 'zoom', 'done', 'id', 'private', ${shareToken})
          ` as unknown as ReturnType<typeof liveSql>,
          liveSql`
            INSERT INTO transcripts (meeting_id, track, start_ms, end_ms, text, speaker)
            VALUES (${meetingId}, 'me', 0, 2000, 'Anggaran akuisisi disetujui sebesar Rp 50M.', 'Direktur Utama')
          ` as unknown as ReturnType<typeof liveSql>,
          liveSql`
            INSERT INTO notes (meeting_id, mine, enhanced)
            VALUES (${meetingId}, 'Rahasia Direksi', '### Ringkasan Eksekutif\n- Akuisisi disetujui.')
          ` as unknown as ReturnType<typeof liveSql>,
          liveSql`
            INSERT INTO meeting_audio_chunks (meeting_id, chunk_index, mime_type, data, total_bytes)
            VALUES (${meetingId}, 0, 'audio/ogg', decode('AAAA', 'base64'), 3)
          ` as unknown as ReturnType<typeof liveSql>,
        ]);

        // Employee direct UUID queries under cakapp_tenant RLS must see zero rows
        const [empMeetings, empNotes, empTranscripts, empAudio, empFolders] = await runWithRls<
          [unknown[], unknown[], unknown[], unknown[], unknown[]]
        >(liveSql, { userId: empId, email: empEmail }, () => [
          liveSql`SELECT id FROM meetings WHERE id = ${meetingId}` as unknown as ReturnType<typeof liveSql>,
          liveSql`SELECT meeting_id FROM notes WHERE meeting_id = ${meetingId}` as unknown as ReturnType<typeof liveSql>,
          liveSql`SELECT id FROM transcripts WHERE meeting_id = ${meetingId}` as unknown as ReturnType<typeof liveSql>,
          liveSql`SELECT chunk_index FROM meeting_audio_chunks WHERE meeting_id = ${meetingId}` as unknown as ReturnType<typeof liveSql>,
          liveSql`SELECT id FROM folders WHERE id = ${folderId}` as unknown as ReturnType<typeof liveSql>,
        ]);

        expect(empMeetings).toHaveLength(0);
        expect(empNotes).toHaveLength(0);
        expect(empTranscripts).toHaveLength(0);
        expect(empAudio).toHaveLength(0);
        expect(empFolders).toHaveLength(0);

        // Helper accessors deny private access & deny public access before share_mode='public'
        expect(await getMeetingAccess(liveSql, meetingId, empId, empEmail)).toBeNull();
        expect(await getPublicSharedMeeting(liveSql, shareToken)).toBeNull();

        // Director shares meeting to a Workspace where Employee is invited as Viewer
        await runWithRls(liveSql, { userId: dirId }, () => [
          liveSql`INSERT INTO workspaces (id, name, owner_id) VALUES (${wsId}, 'Tim Eksekutif', ${dirId})` as unknown as ReturnType<typeof liveSql>,
          liveSql`
            INSERT INTO workspace_members (workspace_id, email, user_id, role, invited_by)
            VALUES (${wsId}, ${empEmail}, ${empId}, 'viewer', ${dirId})
          ` as unknown as ReturnType<typeof liveSql>,
          liveSql`
            UPDATE meetings SET share_mode = 'workspace', workspace_id = ${wsId} WHERE id = ${meetingId}
          ` as unknown as ReturnType<typeof liveSql>,
        ]);

        const wsAccess = await getMeetingAccess(liveSql, meetingId, empId, empEmail);
        expect(wsAccess?.role).toBe('viewer');

        // Viewer Employee still cannot mutate notes under RLS write policy
        await expect(
          runWithRls(liveSql, { userId: empId, email: empEmail }, () => [
            liveSql`
              INSERT INTO notes (meeting_id, mine, enhanced)
              VALUES (${meetingId}, 'hijack', 'hijack')
              ON CONFLICT (meeting_id) DO UPDATE SET enhanced = 'hijack'
            ` as unknown as ReturnType<typeof liveSql>,
          ]),
        ).rejects.toThrow();

        // Public link access works ONLY for exact public token when share_mode='public'
        await runWithRls(liveSql, { userId: dirId }, () => [
          liveSql`UPDATE meetings SET share_mode = 'public' WHERE id = ${meetingId}` as unknown as ReturnType<typeof liveSql>,
        ]);
        const pub = await getPublicSharedMeeting(liveSql, shareToken);
        expect(pub?.id).toBe(meetingId);
        expect(await getPublicSharedMeeting(liveSql, `${shareToken}_wrong`)).toBeNull();
      } finally {
        await liveSql`DELETE FROM meetings WHERE id = ${meetingId}`.catch(() => {});
        await liveSql`DELETE FROM folders WHERE id = ${folderId}`.catch(() => {});
        await liveSql`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`.catch(() => {});
        await liveSql`DELETE FROM workspaces WHERE id = ${wsId}`.catch(() => {});
        await liveSql`DELETE FROM profiles WHERE id = ${dirId}`.catch(() => {});
      }
    }, 30_000);
  });
});
