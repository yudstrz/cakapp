import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { getDb } from '@/lib/neon';
import { errorJsonResponse, getSecurityHeaders, requireAuth } from '@/lib/ai/auth';
import { AiProxyError } from '@/lib/ai/providers';
import { sendMeetingInviteEmail } from '@/lib/email';
import { getMeetingAccess, runWithRls } from '@/lib/meetings';

export const runtime = 'nodejs';

const InviteSchema = z.object({
  email: z.string().trim().email().max(254),
  role: z.enum(['viewer', 'editor']).optional().default('viewer'),
});

const RemoveInviteSchema = z.object({
  email: z.string().trim().email().max(254),
});

async function assertMeetingOwner(
  sql: NonNullable<ReturnType<typeof getDb>>,
  meetingId: string,
  userId: string,
  userEmail: string,
) {
  const access = await getMeetingAccess(sql, meetingId, userId, userEmail);
  if (!access) {
    throw new AiProxyError('UNAUTHORIZED', 'Rapat tidak ditemukan atau akses ditolak.', 403);
  }
  if (access.role !== 'owner') {
    throw new AiProxyError('UNAUTHORIZED', 'Hanya pemilik (Owner) yang dapat mengundang peserta.', 403);
  }
  return access;
}

async function listInvites(
  sql: NonNullable<ReturnType<typeof getDb>>,
  meetingId: string,
  userId: string,
  email: string,
) {
  const [rows] = await runWithRls<[Array<{ email: string; role: string; created_at: string | null }>]>(
    sql,
    { userId, email },
    () => [
      sql`
        SELECT email, role, created_at
        FROM meeting_invites
        WHERE meeting_id = ${meetingId}
        ORDER BY created_at DESC
      ` as unknown as ReturnType<typeof sql>,
    ],
  );
  return rows;
}

function resolveMeetingUrl(req: NextRequest, meetingId: string): string {
  const base = (
    process.env.BETTER_AUTH_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    req.nextUrl.origin
  ).replace(/\/+$/, '');
  return `${base}/dashboard/meetings/${encodeURIComponent(meetingId)}`;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const authUser = await requireAuth(req);
    const { id } = await context.params;
    const sql = getDb();
    if (!sql) {
      throw new AiProxyError('PROVIDER_ERROR', 'Database cloud belum dikonfigurasi.', 503);
    }

    await assertMeetingOwner(sql, id, authUser.userId, authUser.email);
    const invites = await listInvites(sql, id, authUser.userId, authUser.email);

    return NextResponse.json(
      { ok: true, invites, meetingUrl: resolveMeetingUrl(req, id) },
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

    const parsed = InviteSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      throw new AiProxyError('INVALID_INPUT', 'Alamat email atau peran undangan tidak valid.', 400);
    }

    const sql = getDb();
    if (!sql) {
      throw new AiProxyError('PROVIDER_ERROR', 'Database cloud belum dikonfigurasi.', 503);
    }

    const access = await assertMeetingOwner(sql, id, authUser.userId, authUser.email);
    const normalizedEmail = parsed.data.email.toLowerCase();
    if (authUser.email && normalizedEmail === authUser.email.trim().toLowerCase()) {
      throw new AiProxyError('INVALID_INPUT', 'Anda sudah menjadi pemilik rapat ini.', 400);
    }

    const matchedUsers = (await sql`
      SELECT id FROM "user" WHERE lower(email) = ${normalizedEmail} LIMIT 1
    `.catch(() => [])) as Array<{ id: string }>;
    const invitedUserId = matchedUsers[0]?.id ?? null;

    await runWithRls(sql, { userId: authUser.userId, email: authUser.email }, () => [
      sql`
        INSERT INTO meeting_invites (meeting_id, email, user_id, role, invited_by)
        VALUES (${id}, ${normalizedEmail}, ${invitedUserId}, ${parsed.data.role}, ${authUser.userId})
        ON CONFLICT (meeting_id, email)
        DO UPDATE SET
          role = EXCLUDED.role,
          user_id = COALESCE(EXCLUDED.user_id, meeting_invites.user_id)
      ` as unknown as ReturnType<typeof sql>,
    ]);

    const meetingUrl = resolveMeetingUrl(req, id);
    const emailResult = await sendMeetingInviteEmail({
      to: normalizedEmail,
      inviterEmail: authUser.email,
      meetingTitle: access.meeting.title,
      meetingUrl,
      role: parsed.data.role,
    });
    const invites = await listInvites(sql, id, authUser.userId, authUser.email);

    return NextResponse.json(
      {
        ok: true,
        invite: { email: normalizedEmail, role: parsed.data.role },
        emailSent: emailResult.sent,
        emailReason: emailResult.reason ?? null,
        meetingUrl,
        invites,
      },
      { status: 200, headers: getSecurityHeaders(req) },
    );
  } catch (err) {
    return errorJsonResponse(err, req);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const authUser = await requireAuth(req);
    const { id } = await context.params;
    const parsed = RemoveInviteSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      throw new AiProxyError('INVALID_INPUT', 'Email undangan yang akan dihapus tidak valid.', 400);
    }

    const sql = getDb();
    if (!sql) {
      throw new AiProxyError('PROVIDER_ERROR', 'Database cloud belum dikonfigurasi.', 503);
    }

    await assertMeetingOwner(sql, id, authUser.userId, authUser.email);
    const normalizedEmail = parsed.data.email.toLowerCase();

    await runWithRls(sql, { userId: authUser.userId, email: authUser.email }, () => [
      sql`
        DELETE FROM meeting_invites
        WHERE meeting_id = ${id} AND lower(email) = ${normalizedEmail}
      ` as unknown as ReturnType<typeof sql>,
    ]);

    const invites = await listInvites(sql, id, authUser.userId, authUser.email);
    return NextResponse.json(
      { ok: true, invites },
      { status: 200, headers: getSecurityHeaders(req) },
    );
  } catch (err) {
    return errorJsonResponse(err, req);
  }
}
