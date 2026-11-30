import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { getDb } from '@/lib/neon';
import { errorJsonResponse, getSecurityHeaders, requireAuth } from '@/lib/ai/auth';
import { AiProxyError } from '@/lib/ai/providers';
import { generateShareToken, getMeetingAccess, runWithRls } from '@/lib/meetings';

export const runtime = 'nodejs';

const ShareSchema = z.object({
  shareMode: z.enum(['private', 'workspace', 'public']),
  workspaceId: z.string().max(120).nullable().optional(),
  rotateToken: z.boolean().optional().default(false),
});

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const authUser = await requireAuth(req);
    const { id } = await context.params;
    if (!id || id === 'showcase-demo') {
      throw new AiProxyError('INVALID_INPUT', 'Rapat demo tidak memiliki pengaturan berbagi.', 400);
    }

    const sql = getDb();
    if (!sql) {
      throw new AiProxyError('PROVIDER_ERROR', 'Database cloud belum dikonfigurasi.', 503);
    }

    const access = await getMeetingAccess(sql, id, authUser.userId, authUser.email);
    if (!access) {
      throw new AiProxyError('UNAUTHORIZED', 'Rapat tidak ditemukan atau akses ditolak.', 403);
    }
    if (access.role !== 'owner') {
      throw new AiProxyError('UNAUTHORIZED', 'Hanya pemilik (Owner) yang dapat melihat pengaturan berbagi.', 403);
    }

    const rlsCtx = { userId: authUser.userId, email: authUser.email };
    const cleanEmail = (authUser.email || '').trim().toLowerCase();
    const [workspaces, invites] = await runWithRls<
      [
        Array<{ id: string; name: string }>,
        Array<{ email: string; role: string; created_at: string | null }>,
      ]
    >(sql, rlsCtx, () => [
      sql`
        SELECT DISTINCT w.id, w.name
        FROM workspaces w
        LEFT JOIN workspace_members m ON m.workspace_id = w.id
        WHERE w.owner_id = ${authUser.userId}
           OR m.user_id = ${authUser.userId}
           OR (${cleanEmail} <> '' AND lower(m.email) = ${cleanEmail})
        ORDER BY w.name ASC
      ` as unknown as ReturnType<typeof sql>,
      sql`
        SELECT email, role, created_at
        FROM meeting_invites
        WHERE meeting_id = ${id}
        ORDER BY created_at DESC
      ` as unknown as ReturnType<typeof sql>,
    ]);

    const { share_mode: shareMode, share_token: shareToken, workspace_id: workspaceId } = access.meeting;
    return NextResponse.json(
      {
        ok: true,
        shareMode,
        workspaceId,
        shareToken: shareMode === 'public' ? shareToken : null,
        sharePath: shareMode === 'public' && shareToken ? `/share/${shareToken}` : null,
        workspaces,
        invites,
      },
      { status: 200, headers: getSecurityHeaders(req) },
    );
  } catch (err) {
    return errorJsonResponse(err, req);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const authUser = await requireAuth(req);
    const { id } = await context.params;
    if (!id || id === 'showcase-demo') {
      throw new AiProxyError('INVALID_INPUT', 'Rapat demo tidak dapat dibagikan.', 400);
    }

    const parsed = ShareSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      throw new AiProxyError('INVALID_INPUT', 'Pengaturan berbagi tidak valid.', 400);
    }

    const sql = getDb();
    if (!sql) {
      throw new AiProxyError('PROVIDER_ERROR', 'Database cloud belum dikonfigurasi.', 503);
    }

    const access = await getMeetingAccess(sql, id, authUser.userId, authUser.email);
    if (!access) {
      throw new AiProxyError('UNAUTHORIZED', 'Rapat tidak ditemukan atau akses ditolak.', 403);
    }
    if (access.role !== 'owner') {
      throw new AiProxyError('UNAUTHORIZED', 'Hanya pemilik (Owner) yang dapat mengubah akses berbagi.', 403);
    }

    const { shareMode, workspaceId, rotateToken } = parsed.data;
    if (shareMode === 'workspace' && !workspaceId && !access.meeting.workspace_id) {
      throw new AiProxyError('INVALID_INPUT', 'Pilih workspace tim terlebih dahulu untuk berbagi ke tim.', 400);
    }

    const nextWorkspaceId = workspaceId !== undefined ? workspaceId : access.meeting.workspace_id;
    const rlsCtx = { userId: authUser.userId, email: authUser.email };
    if (shareMode === 'workspace' && nextWorkspaceId) {
      const cleanEmail = (authUser.email || '').trim().toLowerCase();
      const [memberRows, ownerRows] = await runWithRls<[Array<{ role: string }>, Array<{ id: string }>]>(
        sql,
        rlsCtx,
        () => [
          sql`
            SELECT role FROM workspace_members
            WHERE workspace_id = ${nextWorkspaceId}
              AND (user_id = ${authUser.userId} OR (${cleanEmail} <> '' AND lower(email) = ${cleanEmail}))
            LIMIT 1
          ` as unknown as ReturnType<typeof sql>,
          sql`
            SELECT id FROM workspaces WHERE id = ${nextWorkspaceId} AND owner_id = ${authUser.userId} LIMIT 1
          ` as unknown as ReturnType<typeof sql>,
        ],
      );
      if (memberRows.length === 0 && ownerRows.length === 0) {
        throw new AiProxyError('UNAUTHORIZED', 'Anda bukan anggota workspace tujuan.', 403);
      }
    }

    let nextToken = access.meeting.share_token;
    if (shareMode === 'public' && (!nextToken || rotateToken)) {
      nextToken = generateShareToken();
    }

    await runWithRls(sql, rlsCtx, () => [
      sql`
        UPDATE meetings
        SET share_mode = ${shareMode},
            workspace_id = ${nextWorkspaceId},
            share_token = ${nextToken},
            updated_at = now()
        WHERE id = ${id}
      ` as unknown as ReturnType<typeof sql>,
    ]);

    return NextResponse.json(
      {
        ok: true,
        shareMode,
        workspaceId: nextWorkspaceId,
        shareToken: shareMode === 'public' ? nextToken : null,
        sharePath: shareMode === 'public' && nextToken ? `/share/${nextToken}` : null,
      },
      { status: 200, headers: getSecurityHeaders(req) },
    );
  } catch (err) {
    return errorJsonResponse(err, req);
  }
}
