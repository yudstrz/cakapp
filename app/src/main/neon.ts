import { readFileSync, statSync } from 'node:fs'
import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import { sanitizeLog } from './byokKey'
import { loadAppEnv } from './env'
import type { Folder, Meeting, Notes, Segment } from './store'

const MAX_CLOUD_AUDIO_BYTES = 25 * 1024 * 1024
const MAX_AUDIO_CHUNK_BYTES = 1_500_000

loadAppEnv()

let cachedSql: NeonQueryFunction<false, false> | undefined
let schemaInitialized = false

export function getDatabaseUrl(): string | undefined {
  return process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED
}

export function isNeonConfigured(): boolean {
  return !!getDatabaseUrl()
}

export function getNeonClient(): NeonQueryFunction<false, false> {
  const url = getDatabaseUrl()
  if (!url) throw new Error('DATABASE_URL is not configured for Neon')
  if (!cachedSql) {
    cachedSql = neon(url)
  }
  return cachedSql
}

export async function checkNeonHealth(): Promise<{ ok: boolean; timestamp?: string; version?: string; error?: string }> {
  try {
    if (!isNeonConfigured()) return { ok: false, error: 'DATABASE_URL is not configured' }
    const sql = getNeonClient()
    const rows = await sql`SELECT 1 as connected, now() as timestamp, version()` as Array<{ connected: number; timestamp: string; version: string }>
    return {
      ok: true,
      timestamp: String(rows[0]?.timestamp ?? ''),
      version: String(rows[0]?.version ?? ''),
    }
  } catch (err) {
    return {
      ok: false,
      error: sanitizeLog(err instanceof Error ? err.message : String(err)),
    }
  }
}

export async function initNeonSchema(): Promise<void> {
  if (schemaInitialized || !isNeonConfigured()) return
  const sql = getNeonClient()
  await sql`
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      email TEXT,
      full_name TEXT,
      avatar_url TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`
    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`
    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      name TEXT NOT NULL,
      color TEXT DEFAULT 'default',
      icon TEXT DEFAULT 'folder',
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`
    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      workspace_id TEXT,
      folder_id TEXT,
      title TEXT NOT NULL,
      started_at BIGINT NOT NULL,
      ended_at BIGINT,
      event_id TEXT,
      app TEXT,
      attendees JSONB DEFAULT '[]'::jsonb,
      state TEXT NOT NULL,
      language TEXT,
      sync_version INT DEFAULT 1,
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`
    CREATE TABLE IF NOT EXISTS transcripts (
      id BIGSERIAL PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      track TEXT NOT NULL,
      start_ms INT NOT NULL,
      end_ms INT NOT NULL,
      text TEXT NOT NULL,
      speaker TEXT
    )
  `
  await sql`
    CREATE TABLE IF NOT EXISTS notes (
      meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
      mine TEXT NOT NULL DEFAULT '',
      enhanced TEXT,
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS workspace_id TEXT`
  await sql`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS share_token TEXT`
  await sql`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS share_mode TEXT NOT NULL DEFAULT 'private'`
  await sql`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS audio_url TEXT`
  await sql`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS audio_mime TEXT`
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_meetings_share_token ON meetings(share_token) WHERE share_token IS NOT NULL`
  await sql`
    CREATE TABLE IF NOT EXISTS meeting_audio_chunks (
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      chunk_index INT NOT NULL,
      mime_type TEXT NOT NULL,
      data BYTEA NOT NULL,
      total_bytes INT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (meeting_id, chunk_index)
    )
  `
  await sql`
    CREATE TABLE IF NOT EXISTS workspace_members (
      workspace_id TEXT NOT NULL,
      email TEXT NOT NULL,
      user_id TEXT,
      role TEXT NOT NULL DEFAULT 'viewer',
      invited_by TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (workspace_id, email)
    )
  `
  await sql`
    CREATE TABLE IF NOT EXISTS meeting_invites (
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      user_id TEXT,
      role TEXT NOT NULL DEFAULT 'viewer',
      invited_by TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (meeting_id, email)
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS idx_meeting_invites_email ON meeting_invites(lower(email))`
  await sql`CREATE INDEX IF NOT EXISTS idx_meeting_invites_user ON meeting_invites(user_id)`
  await sql`CREATE INDEX IF NOT EXISTS idx_meetings_user ON meetings(user_id)`
  await sql`CREATE INDEX IF NOT EXISTS idx_transcripts_meeting ON transcripts(meeting_id)`
  await sql`CREATE INDEX IF NOT EXISTS idx_folders_user ON folders(user_id)`

  await ensureNeonRls(sql)
  schemaInitialized = true
}

async function ensureNeonRls(sql: NeonQueryFunction<false, false>): Promise<void> {
  await sql`
    DO $$
    DECLARE
      tbl TEXT;
      pol RECORD;
    BEGIN
      PERFORM pg_advisory_xact_lock(9283741);

      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cakapp_tenant') THEN
        CREATE ROLE cakapp_tenant NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
      END IF;
      EXECUTE format('GRANT cakapp_tenant TO %I', current_user);

      GRANT USAGE ON SCHEMA public TO cakapp_tenant;
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
        profiles, folders, meetings, transcripts, notes, workspaces, workspace_members, meeting_audio_chunks, meeting_invites
        TO cakapp_tenant;
      GRANT USAGE, SELECT ON SEQUENCE transcripts_id_seq TO cakapp_tenant;

      CREATE OR REPLACE FUNCTION cakapp_current_uid() RETURNS TEXT LANGUAGE sql STABLE AS $f$
        SELECT NULLIF(current_setting('app.current_user_id', true), '');
      $f$;
      CREATE OR REPLACE FUNCTION cakapp_current_email() RETURNS TEXT LANGUAGE sql STABLE AS $f$
        SELECT lower(NULLIF(current_setting('app.current_user_email', true), ''));
      $f$;
      CREATE OR REPLACE FUNCTION cakapp_ws_role(ws_id TEXT) RETURNS TEXT
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $f$
        SELECT CASE
          WHEN ws_id IS NULL OR cakapp_current_uid() IS NULL THEN NULL
          WHEN EXISTS (SELECT 1 FROM workspaces w WHERE w.id = ws_id AND w.owner_id = cakapp_current_uid()) THEN 'owner'
          ELSE (
            SELECT wm.role FROM workspace_members wm
            WHERE wm.workspace_id = ws_id
              AND (wm.user_id = cakapp_current_uid() OR (cakapp_current_email() IS NOT NULL AND lower(wm.email) = cakapp_current_email()))
            LIMIT 1
          )
        END;
      $f$;
      CREATE OR REPLACE FUNCTION cakapp_meeting_invite_role(m_id TEXT) RETURNS TEXT
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $f$
        SELECT CASE
          WHEN m_id IS NULL OR (cakapp_current_uid() IS NULL AND cakapp_current_email() IS NULL) THEN NULL
          ELSE (
            SELECT mi.role FROM meeting_invites mi
            WHERE mi.meeting_id = m_id
              AND (
                (cakapp_current_uid() IS NOT NULL AND mi.user_id = cakapp_current_uid())
                OR (cakapp_current_email() IS NOT NULL AND lower(mi.email) = cakapp_current_email())
              )
            LIMIT 1
          )
        END;
      $f$;
      CREATE OR REPLACE FUNCTION cakapp_is_meeting_owner(m_id TEXT) RETURNS BOOLEAN
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $f$
        SELECT CASE
          WHEN m_id IS NULL OR cakapp_current_uid() IS NULL THEN FALSE
          ELSE EXISTS (SELECT 1 FROM meetings m WHERE m.id = m_id AND m.user_id = cakapp_current_uid())
        END;
      $f$;

      FOR tbl IN SELECT unnest(ARRAY[
        'profiles', 'folders', 'meetings', 'transcripts', 'notes', 'workspaces', 'workspace_members', 'meeting_audio_chunks', 'meeting_invites'
      ]) LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl LOOP
          EXECUTE format('DROP POLICY IF EXISTS %I ON %I', pol.policyname, tbl);
        END LOOP;
      END LOOP;

      CREATE POLICY profiles_tenant ON profiles FOR ALL
        USING (id = cakapp_current_uid())
        WITH CHECK (id = cakapp_current_uid());

      CREATE POLICY folders_tenant ON folders FOR ALL
        USING (user_id = cakapp_current_uid())
        WITH CHECK (user_id = cakapp_current_uid());

      CREATE POLICY workspaces_select ON workspaces FOR SELECT
        USING (owner_id = cakapp_current_uid() OR cakapp_ws_role(id) IS NOT NULL);
      CREATE POLICY workspaces_insert ON workspaces FOR INSERT
        WITH CHECK (owner_id = cakapp_current_uid());
      CREATE POLICY workspaces_update ON workspaces FOR UPDATE
        USING (owner_id = cakapp_current_uid())
        WITH CHECK (owner_id = cakapp_current_uid());
      CREATE POLICY workspaces_delete ON workspaces FOR DELETE
        USING (owner_id = cakapp_current_uid());

      CREATE POLICY workspace_members_select ON workspace_members FOR SELECT
        USING (cakapp_ws_role(workspace_id) IS NOT NULL);
      CREATE POLICY workspace_members_write ON workspace_members FOR ALL
        USING (cakapp_ws_role(workspace_id) = 'owner')
        WITH CHECK (cakapp_ws_role(workspace_id) = 'owner');

      CREATE POLICY meeting_invites_select ON meeting_invites FOR SELECT
        USING (
          cakapp_is_meeting_owner(meeting_id)
          OR (cakapp_current_uid() IS NOT NULL AND user_id = cakapp_current_uid())
          OR (cakapp_current_email() IS NOT NULL AND lower(email) = cakapp_current_email())
        );
      CREATE POLICY meeting_invites_write ON meeting_invites FOR ALL
        USING (cakapp_is_meeting_owner(meeting_id))
        WITH CHECK (cakapp_is_meeting_owner(meeting_id));

      CREATE POLICY meetings_select ON meetings FOR SELECT
        USING (
          user_id = cakapp_current_uid()
          OR (COALESCE(share_mode, 'private') = 'workspace' AND cakapp_ws_role(workspace_id) IS NOT NULL)
          OR (share_mode = 'public' AND share_token IS NOT NULL AND share_token = NULLIF(current_setting('app.share_token', true), ''))
          OR cakapp_meeting_invite_role(id) IS NOT NULL
        );
      CREATE POLICY meetings_insert ON meetings FOR INSERT
        WITH CHECK (user_id = cakapp_current_uid());
      CREATE POLICY meetings_update ON meetings FOR UPDATE
        USING (
          user_id = cakapp_current_uid()
          OR (COALESCE(share_mode, 'private') = 'workspace' AND cakapp_ws_role(workspace_id) IN ('owner', 'editor'))
          OR cakapp_meeting_invite_role(id) = 'editor'
        )
        WITH CHECK (
          user_id = cakapp_current_uid()
          OR (COALESCE(share_mode, 'private') = 'workspace' AND cakapp_ws_role(workspace_id) IN ('owner', 'editor'))
          OR cakapp_meeting_invite_role(id) = 'editor'
        );
      CREATE POLICY meetings_delete ON meetings FOR DELETE
        USING (user_id = cakapp_current_uid());

      CREATE POLICY transcripts_select ON transcripts FOR SELECT
        USING (EXISTS (SELECT 1 FROM meetings m WHERE m.id = meeting_id));
      CREATE POLICY transcripts_write ON transcripts FOR ALL
        USING (EXISTS (
          SELECT 1 FROM meetings m WHERE m.id = meeting_id
            AND (
              m.user_id = cakapp_current_uid()
              OR (COALESCE(m.share_mode, 'private') = 'workspace' AND cakapp_ws_role(m.workspace_id) IN ('owner', 'editor'))
              OR cakapp_meeting_invite_role(m.id) = 'editor'
            )
        ))
        WITH CHECK (EXISTS (
          SELECT 1 FROM meetings m WHERE m.id = meeting_id
            AND (
              m.user_id = cakapp_current_uid()
              OR (COALESCE(m.share_mode, 'private') = 'workspace' AND cakapp_ws_role(m.workspace_id) IN ('owner', 'editor'))
              OR cakapp_meeting_invite_role(m.id) = 'editor'
            )
        ));

      CREATE POLICY notes_select ON notes FOR SELECT
        USING (EXISTS (SELECT 1 FROM meetings m WHERE m.id = meeting_id));
      CREATE POLICY notes_write ON notes FOR ALL
        USING (EXISTS (
          SELECT 1 FROM meetings m WHERE m.id = meeting_id
            AND (
              m.user_id = cakapp_current_uid()
              OR (COALESCE(m.share_mode, 'private') = 'workspace' AND cakapp_ws_role(m.workspace_id) IN ('owner', 'editor'))
              OR cakapp_meeting_invite_role(m.id) = 'editor'
            )
        ))
        WITH CHECK (EXISTS (
          SELECT 1 FROM meetings m WHERE m.id = meeting_id
            AND (
              m.user_id = cakapp_current_uid()
              OR (COALESCE(m.share_mode, 'private') = 'workspace' AND cakapp_ws_role(m.workspace_id) IN ('owner', 'editor'))
              OR cakapp_meeting_invite_role(m.id) = 'editor'
            )
        ));

      CREATE POLICY audio_select ON meeting_audio_chunks FOR SELECT
        USING (EXISTS (SELECT 1 FROM meetings m WHERE m.id = meeting_id));
      CREATE POLICY audio_write ON meeting_audio_chunks FOR ALL
        USING (EXISTS (
          SELECT 1 FROM meetings m WHERE m.id = meeting_id
            AND (
              m.user_id = cakapp_current_uid()
              OR (COALESCE(m.share_mode, 'private') = 'workspace' AND cakapp_ws_role(m.workspace_id) IN ('owner', 'editor'))
              OR cakapp_meeting_invite_role(m.id) = 'editor'
            )
        ))
        WITH CHECK (EXISTS (
          SELECT 1 FROM meetings m WHERE m.id = meeting_id
            AND (
              m.user_id = cakapp_current_uid()
              OR (COALESCE(m.share_mode, 'private') = 'workspace' AND cakapp_ws_role(m.workspace_id) IN ('owner', 'editor'))
              OR cakapp_meeting_invite_role(m.id) = 'editor'
            )
        ));

      IF to_regclass('public.sessions') IS NOT NULL THEN
        ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
        ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'sessions' LOOP
          EXECUTE format('DROP POLICY IF EXISTS %I ON sessions', pol.policyname);
        END LOOP;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE sessions TO cakapp_tenant;
        CREATE POLICY sessions_tenant ON sessions FOR ALL
          USING (user_id = cakapp_current_uid())
          WITH CHECK (user_id = cakapp_current_uid());
      END IF;
    END$$;
  `
}

async function runNeonRls<T extends unknown[]>(
  sql: NeonQueryFunction<false, false>,
  userId: string,
  buildQueries: () => { [K in keyof T]: ReturnType<NeonQueryFunction<false, false>> },
): Promise<T> {
  if (typeof sql.transaction !== 'function') {
    return Promise.all(buildQueries()) as Promise<T>
  }
  const results = await sql.transaction([
    sql`SET LOCAL ROLE cakapp_tenant`,
    sql`SELECT set_config('app.current_user_id', ${userId}, true)`,
    sql`SELECT set_config('app.current_user_email', '', true)`,
    sql`SELECT set_config('app.share_token', '', true)`,
    ...buildQueries(),
  ])
  return results.slice(4) as T
}

export async function syncMeetingToNeon(m: Meeting, segments: Segment[] = [], notes?: Notes | null): Promise<boolean> {
  if (!isNeonConfigured() || !m.userId) return false
  try {
    await initNeonSchema()
    const sql = getNeonClient()
    const existing = (await sql`SELECT user_id FROM meetings WHERE id = ${m.id} LIMIT 1`) as Array<{ user_id?: string | null }>
    if (existing.length > 0 && existing[0].user_id !== m.userId) {
      console.error(`[neon] Refusing cross-tenant overwrite for meeting ${m.id}`)
      return false
    }

    const attendeesJson = JSON.stringify(m.attendees ?? [])
    await runNeonRls(sql, m.userId, () => {
      const queries: Array<ReturnType<typeof sql>> = [
        sql`
          INSERT INTO meetings (
            id, user_id, title, started_at, ended_at, event_id, app, attendees, state, language, updated_at
          ) VALUES (
            ${m.id}, ${m.userId}, ${m.title}, ${m.startedAt}, ${m.endedAt ?? null},
            ${m.eventId ?? null}, ${m.app ?? null}, ${attendeesJson}::jsonb, ${m.state},
            ${m.language ?? null}, now()
          )
          ON CONFLICT (id) DO UPDATE SET
            user_id = COALESCE(meetings.user_id, ${m.userId}),
            title = EXCLUDED.title,
            ended_at = EXCLUDED.ended_at,
            attendees = EXCLUDED.attendees,
            state = EXCLUDED.state,
            language = EXCLUDED.language,
            updated_at = now()
        ` as unknown as ReturnType<typeof sql>,
      ]

      if (segments.length > 0) {
        const rowsJson = JSON.stringify(
          segments.map((seg) => ({
            track: seg.track,
            start_ms: seg.startMs,
            end_ms: seg.endMs,
            text: seg.text,
            speaker: seg.speaker ?? null,
          })),
        )
        queries.push(
          sql`DELETE FROM transcripts WHERE meeting_id = ${m.id}` as unknown as ReturnType<typeof sql>,
          sql`
            INSERT INTO transcripts (meeting_id, track, start_ms, end_ms, text, speaker)
            SELECT ${m.id}, r.track, r.start_ms, r.end_ms, r.text, r.speaker
            FROM jsonb_to_recordset(${rowsJson}::jsonb)
              AS r(track text, start_ms int, end_ms int, text text, speaker text)
          ` as unknown as ReturnType<typeof sql>,
        )
      }

      if (notes) {
        queries.push(
          sql`
            INSERT INTO notes (meeting_id, mine, enhanced, updated_at)
            VALUES (${m.id}, ${notes.mine ?? ''}, ${notes.enhanced ?? null}, now())
            ON CONFLICT (meeting_id) DO UPDATE SET
              mine = EXCLUDED.mine,
              enhanced = EXCLUDED.enhanced,
              updated_at = now()
          ` as unknown as ReturnType<typeof sql>,
        )
      }

      return queries
    })
    return true
  } catch (err) {
    console.error('Failed to sync meeting to Neon:', sanitizeLog(err instanceof Error ? err.message : String(err)))
    return false
  }
}

export async function syncMeetingAudioToNeon(meetingId: string, filePath: string, mimeType: string): Promise<boolean> {
  if (!isNeonConfigured()) return false
  try {
    const stat = statSync(filePath)
    if (!stat.isFile() || stat.size === 0) return false
    if (stat.size > MAX_CLOUD_AUDIO_BYTES) {
      console.warn(`[neon] Skipping cloud audio upload for ${meetingId}: ${stat.size} bytes exceeds 25 MB limit`)
      return false
    }

    await initNeonSchema()
    const sql = getNeonClient()
    const ownerRows = (await sql`SELECT user_id FROM meetings WHERE id = ${meetingId} LIMIT 1`) as Array<{ user_id?: string | null }>
    const ownerId = ownerRows[0]?.user_id
    if (!ownerId) return false

    const buf = readFileSync(filePath)
    const totalChunks = Math.ceil(buf.length / MAX_AUDIO_CHUNK_BYTES)

    await runNeonRls(sql, ownerId, () => {
      const queries: Array<ReturnType<typeof sql>> = [
        sql`DELETE FROM meeting_audio_chunks WHERE meeting_id = ${meetingId}` as unknown as ReturnType<typeof sql>,
      ]
      for (let i = 0; i < totalChunks; i++) {
        const start = i * MAX_AUDIO_CHUNK_BYTES
        const slice = buf.subarray(start, Math.min(start + MAX_AUDIO_CHUNK_BYTES, buf.length))
        const b64 = slice.toString('base64')
        queries.push(
          sql`
            INSERT INTO meeting_audio_chunks (meeting_id, chunk_index, mime_type, data, total_bytes)
            VALUES (${meetingId}, ${i}, ${mimeType}, decode(${b64}, 'base64'), ${buf.length})
            ON CONFLICT (meeting_id, chunk_index)
            DO UPDATE SET mime_type = EXCLUDED.mime_type, data = EXCLUDED.data, total_bytes = EXCLUDED.total_bytes
          ` as unknown as ReturnType<typeof sql>,
        )
      }
      queries.push(
        sql`
          UPDATE meetings
          SET audio_url = ${`/api/meetings/${meetingId}/audio`},
              audio_mime = ${mimeType},
              updated_at = now()
          WHERE id = ${meetingId}
        ` as unknown as ReturnType<typeof sql>,
      )
      return queries
    })
    return true
  } catch (err) {
    console.error('Failed to upload meeting audio to Neon:', sanitizeLog(err instanceof Error ? err.message : String(err)))
    return false
  }
}

export async function syncFolderToNeon(folder: Folder, userId?: string | null): Promise<boolean> {
  if (!isNeonConfigured() || !userId) return false
  try {
    await initNeonSchema()
    const sql = getNeonClient()
    const existing = (await sql`SELECT user_id FROM folders WHERE id = ${folder.id} LIMIT 1`) as Array<{ user_id?: string | null }>
    if (existing.length > 0 && existing[0].user_id !== userId) return false

    await runNeonRls(sql, userId, () => [
      sql`
        INSERT INTO folders (id, user_id, name, color, icon, created_at)
        VALUES (${folder.id}, ${userId}, ${folder.name}, ${folder.color}, ${folder.icon}, to_timestamp(${folder.createdAt / 1000}))
        ON CONFLICT (id) DO UPDATE SET
          user_id = COALESCE(folders.user_id, ${userId}),
          name = EXCLUDED.name,
          color = EXCLUDED.color,
          icon = EXCLUDED.icon
      ` as unknown as ReturnType<typeof sql>,
    ])
    return true
  } catch (err) {
    console.error('Failed to sync folder to Neon:', sanitizeLog(err instanceof Error ? err.message : String(err)))
    return false
  }
}

export async function deleteFolderFromNeon(id: string, userId?: string | null): Promise<boolean> {
  if (!isNeonConfigured() || !userId) return false
  try {
    await initNeonSchema()
    const sql = getNeonClient()
    await runNeonRls(sql, userId, () => [
      sql`DELETE FROM folders WHERE id = ${id} AND user_id = ${userId}` as unknown as ReturnType<typeof sql>,
    ])
    return true
  } catch (err) {
    console.error('Failed to delete folder from Neon:', sanitizeLog(err instanceof Error ? err.message : String(err)))
    return false
  }
}

export async function fetchFoldersFromNeon(userId?: string | null): Promise<Folder[]> {
  if (!isNeonConfigured() || !userId) return []
  try {
    await initNeonSchema()
    const sql = getNeonClient()
    const [rows] = await runNeonRls<[Array<Record<string, unknown>>]>(sql, userId, () => [
      sql`
        SELECT id, name, color, icon, EXTRACT(EPOCH FROM created_at) * 1000 AS created_at
        FROM folders
        WHERE user_id = ${userId}
        ORDER BY created_at ASC
      ` as unknown as ReturnType<typeof sql>,
    ])
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      color: (r.color as Folder['color']) ?? 'default',
      icon: (r.icon as Folder['icon']) ?? 'folder',
      createdAt: Number(r.created_at) || Date.now(),
      count: 0,
    }))
  } catch (err) {
    console.error('Failed to fetch folders from Neon:', sanitizeLog(err instanceof Error ? err.message : String(err)))
    return []
  }
}

export async function fetchMeetingsFromNeon(userId?: string | null, since?: number): Promise<Array<{
  meeting: Meeting
  segments: Segment[]
  notes: Notes | null
  updatedAt: number
}>> {
  if (!isNeonConfigured() || !userId) return []
  try {
    await initNeonSchema()
    const sql = getNeonClient()
    const sinceTimestamp = since ? new Date(since).toISOString() : new Date(0).toISOString()
    const [meetingRows] = await runNeonRls<[Array<Record<string, unknown>>]>(sql, userId, () => [
      sql`
        SELECT id, user_id, title, started_at, ended_at, event_id, app, attendees, state, language, sync_version,
               EXTRACT(EPOCH FROM updated_at) * 1000 AS updated_at_ms
        FROM meetings
        WHERE user_id = ${userId} AND updated_at >= ${sinceTimestamp}::timestamptz
        ORDER BY started_at DESC
      ` as unknown as ReturnType<typeof sql>,
    ])

    const meetingIds = meetingRows.map((r) => String(r.id))
    if (meetingIds.length === 0) return []

    const [transcriptRows, noteRows] = await runNeonRls<
      [Array<Record<string, unknown>>, Array<Record<string, unknown>>]
    >(sql, userId, () => [
      sql`
        SELECT id, meeting_id, track, start_ms, end_ms, text, speaker
        FROM transcripts
        WHERE meeting_id = ANY(${meetingIds})
        ORDER BY start_ms ASC
      ` as unknown as ReturnType<typeof sql>,
      sql`
        SELECT meeting_id, mine, enhanced
        FROM notes
        WHERE meeting_id = ANY(${meetingIds})
      ` as unknown as ReturnType<typeof sql>,
    ])

    const segsByMeeting = new Map<string, Segment[]>()
    for (const tr of transcriptRows) {
      const mid = String(tr.meeting_id)
      const list = segsByMeeting.get(mid) ?? []
      list.push({
        id: Number(tr.id),
        meetingId: mid,
        track: tr.track as Segment['track'],
        startMs: Number(tr.start_ms),
        endMs: Number(tr.end_ms),
        text: String(tr.text),
        speaker: tr.speaker ? String(tr.speaker) : null,
      })
      segsByMeeting.set(mid, list)
    }

    const notesByMeeting = new Map<string, Notes>()
    for (const nr of noteRows) {
      notesByMeeting.set(String(nr.meeting_id), {
        mine: String(nr.mine ?? ''),
        enhanced: nr.enhanced ? String(nr.enhanced) : null,
        edited: false,
      })
    }

    return meetingRows.map((r) => {
      const meetingId = String(r.id)
      return {
        meeting: {
          id: meetingId,
          title: String(r.title ?? 'Untitled'),
          startedAt: Number(r.started_at),
          endedAt: r.ended_at ? Number(r.ended_at) : null,
          eventId: r.event_id ? String(r.event_id) : null,
          app: r.app ? String(r.app) : null,
          attendees: Array.isArray(r.attendees) ? r.attendees : [],
          state: r.state as Meeting['state'],
          language: r.language ? String(r.language) : null,
          titleSource: 'user',
          userId: r.user_id ? String(r.user_id) : userId,
        },
        segments: segsByMeeting.get(meetingId) ?? [],
        notes: notesByMeeting.get(meetingId) ?? null,
        updatedAt: Number(r.updated_at_ms) || Date.now(),
      }
    })
  } catch (err) {
    console.error('Failed to fetch meetings from Neon:', sanitizeLog(err instanceof Error ? err.message : String(err)))
    return []
  }
}
