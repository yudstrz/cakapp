import { randomBytes } from 'node:crypto';
import type { NeonQueryFunction } from '@neondatabase/serverless';
export { MAX_AUDIO_UPLOAD_CHUNK_BYTES, MAX_CLOUD_AUDIO_BYTES } from './audio-upload-client';

export type ShareMode = 'private' | 'workspace' | 'public';
export type WorkspaceRole = 'owner' | 'editor' | 'viewer';
export type MeetingInviteRole = 'viewer' | 'editor';

export interface MeetingInviteRow {
  email: string;
  role: MeetingInviteRole;
  created_at?: string | null;
}

let schemaReadyPromise: Promise<void> | null = null;

/** Ensure Hari 4 portal tables and columns exist idempotently once per server instance. */
export async function ensurePortalSchema(sql: NeonQueryFunction<false, false>): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS profiles (
          id TEXT PRIMARY KEY,
          email TEXT,
          full_name TEXT,
          avatar_url TEXT,
          created_at TIMESTAMPTZ DEFAULT now()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS folders (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          name TEXT NOT NULL,
          color TEXT DEFAULT 'default',
          icon TEXT DEFAULT 'folder',
          created_at TIMESTAMPTZ DEFAULT now()
        )
      `;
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
          state TEXT NOT NULL DEFAULT 'done',
          language TEXT,
          sync_version INT DEFAULT 1,
          updated_at TIMESTAMPTZ DEFAULT now()
        )
      `;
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
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS notes (
          meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
          mine TEXT NOT NULL DEFAULT '',
          enhanced TEXT,
          updated_at TIMESTAMPTZ DEFAULT now()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS workspaces (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          owner_id TEXT,
          created_at TIMESTAMPTZ DEFAULT now()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS workspace_members (
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          email TEXT NOT NULL,
          user_id TEXT,
          role TEXT NOT NULL DEFAULT 'viewer',
          invited_by TEXT,
          created_at TIMESTAMPTZ DEFAULT now(),
          PRIMARY KEY (workspace_id, email)
        )
      `;
      await sql`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS workspace_id TEXT`;
      await sql`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS share_token TEXT`;
      await sql`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS share_mode TEXT NOT NULL DEFAULT 'private'`;
      await sql`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS audio_url TEXT`;
      await sql`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS audio_mime TEXT`;
      await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_meetings_share_token ON meetings(share_token) WHERE share_token IS NOT NULL`;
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
      `;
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
      `;
      await sql`CREATE INDEX IF NOT EXISTS idx_meeting_invites_email ON meeting_invites(lower(email))`;
      await sql`CREATE INDEX IF NOT EXISTS idx_meeting_invites_user ON meeting_invites(user_id)`;
      await ensurePortalRls(sql);
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  return schemaReadyPromise;
}

export type RlsContext = {
  userId?: string | null;
  email?: string | null;
  shareToken?: string | null;
};

/** Run queries inside one transaction as the non-bypass `cakapp_tenant` role with session RLS context. */
export async function runWithRls<T extends unknown[]>(
  sql: NeonQueryFunction<false, false>,
  ctx: RlsContext,
  buildQueries: () => { [K in keyof T]: ReturnType<NeonQueryFunction<false, false>> },
): Promise<T> {
  const queries = buildQueries();
  if (typeof (sql as { transaction?: unknown }).transaction !== 'function') {
    return (await Promise.all(queries)) as T;
  }
  const uid = ctx.userId ?? '';
  const email = (ctx.email ?? '').trim().toLowerCase();
  const token = ctx.shareToken ?? '';
  const results = await sql.transaction([
    sql`SET LOCAL ROLE cakapp_tenant`,
    sql`SELECT set_config('app.current_user_id', ${uid}, true)`,
    sql`SELECT set_config('app.current_user_email', ${email}, true)`,
    sql`SELECT set_config('app.share_token', ${token}, true)`,
    ...queries,
  ]);
  return results.slice(4) as T;
}

async function ensurePortalRls(sql: NeonQueryFunction<false, false>): Promise<void> {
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
  `;
}

export function resetPortalSchemaCacheForTests() {
  schemaReadyPromise = null;
}

export function generateShareToken(): string {
  return randomBytes(12).toString('base64url');
}

export interface AccessibleMeetingRow {
  id: string;
  user_id: string | null;
  workspace_id: string | null;
  title: string;
  started_at: string | number;
  ended_at: string | number | null;
  attendees: unknown;
  language: string | null;
  app: string | null;
  state: string;
  share_token: string | null;
  share_mode: ShareMode;
  audio_url: string | null;
  audio_mime: string | null;
}

export async function getMeetingAccess(
  sql: NeonQueryFunction<false, false>,
  meetingId: string,
  userId: string,
  userEmail?: string | null,
): Promise<{ meeting: AccessibleMeetingRow; role: WorkspaceRole } | null> {
  await ensurePortalSchema(sql);
  const rlsCtx: RlsContext = { userId, email: userEmail };
  const [rows] = await runWithRls<[AccessibleMeetingRow[]]>(sql, rlsCtx, () => [
    sql`
      SELECT id, user_id, workspace_id, title, started_at, ended_at, attendees, language, app, state,
             share_token, COALESCE(share_mode, 'private') AS share_mode, audio_url, audio_mime
      FROM meetings
      WHERE id = ${meetingId}
      LIMIT 1
    ` as unknown as ReturnType<NeonQueryFunction<false, false>>,
  ]);

  const meeting = rows[0];
  if (!meeting) return null;

  if (meeting.user_id === userId) {
    return { meeting, role: 'owner' };
  }

  let grantedRole: WorkspaceRole | null = null;
  const cleanEmail = (userEmail || '').trim().toLowerCase();

  if (meeting.share_mode === 'workspace' && meeting.workspace_id) {
    const [memberRows] = await runWithRls<[Array<{ role?: string }>]>(sql, rlsCtx, () => [
      sql`
        SELECT role FROM workspace_members
        WHERE workspace_id = ${meeting.workspace_id}
          AND (user_id = ${userId} OR (${cleanEmail} <> '' AND lower(email) = ${cleanEmail}))
        LIMIT 1
      ` as unknown as ReturnType<NeonQueryFunction<false, false>>,
    ]);

    const rawRole = memberRows[0]?.role;
    if (rawRole === 'owner' || rawRole === 'editor' || rawRole === 'viewer') {
      grantedRole = rawRole;
    } else {
      const [wsOwnerRows] = await runWithRls<[Array<{ id: string }>]>(sql, rlsCtx, () => [
        sql`
          SELECT id FROM workspaces WHERE id = ${meeting.workspace_id} AND owner_id = ${userId} LIMIT 1
        ` as unknown as ReturnType<NeonQueryFunction<false, false>>,
      ]);
      if (wsOwnerRows.length > 0) {
        grantedRole = 'owner';
      }
    }
  }

  if (grantedRole !== 'owner' && grantedRole !== 'editor') {
    const [inviteRows] = await runWithRls<[Array<{ role?: string }>]>(sql, rlsCtx, () => [
      sql`
        SELECT role FROM meeting_invites
        WHERE meeting_id = ${meetingId}
          AND (user_id = ${userId} OR (${cleanEmail} <> '' AND lower(email) = ${cleanEmail}))
        LIMIT 1
      ` as unknown as ReturnType<NeonQueryFunction<false, false>>,
    ]);
    const inviteRole = inviteRows[0]?.role;
    if (inviteRole === 'editor') {
      grantedRole = 'editor';
    } else if (inviteRole === 'viewer' && !grantedRole) {
      grantedRole = 'viewer';
    }
  }

  return grantedRole ? { meeting, role: grantedRole } : null;
}

export async function getPublicSharedMeeting(
  sql: NeonQueryFunction<false, false>,
  token: string,
): Promise<AccessibleMeetingRow | null> {
  if (!token || token.length > 64) return null;
  await ensurePortalSchema(sql);
  const [rows] = await runWithRls<[AccessibleMeetingRow[]]>(sql, { shareToken: token }, () => [
    sql`
      SELECT id, user_id, workspace_id, title, started_at, ended_at, attendees, language, app, state,
             share_token, COALESCE(share_mode, 'private') AS share_mode, audio_url, audio_mime
      FROM meetings
      WHERE share_token = ${token} AND share_mode = 'public'
      LIMIT 1
    ` as unknown as ReturnType<NeonQueryFunction<false, false>>,
  ]);
  return rows[0] ?? null;
}
