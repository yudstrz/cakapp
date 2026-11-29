import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { getDb } from '@/lib/neon';
import { errorJsonResponse, getSecurityHeaders, requireAuth } from '@/lib/ai/auth';
import { AiProxyError } from '@/lib/ai/providers';
import { getMeetingAccess, runWithRls } from '@/lib/meetings';

export const runtime = 'nodejs';

const SegmentSchema = z.object({
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  text: z.string().min(1).max(4000),
  speaker: z.string().max(120).optional().default('Audio'),
});

const SaveTranscriptsSchema = z.object({
  segments: z.array(SegmentSchema).min(1).max(1000),
  replace: z.boolean().optional().default(true),
  durationMs: z.number().int().min(0).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const authUser = await requireAuth(req);
    const { id } = await context.params;
    if (!id || id === 'showcase-demo') {
      throw new AiProxyError('INVALID_INPUT', 'Rapat demo tidak dapat diubah.', 400);
    }

    const parsed = SaveTranscriptsSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      throw new AiProxyError('INVALID_INPUT', 'Data segmen transkrip tidak valid.', 400);
    }

    const sql = getDb();
    if (!sql) {
      throw new AiProxyError('PROVIDER_ERROR', 'Database cloud belum dikonfigurasi.', 503);
    }

    const access = await getMeetingAccess(sql, id, authUser.userId, authUser.email);
    if (!access) {
      throw new AiProxyError('UNAUTHORIZED', 'Anda tidak memiliki akses ke rapat ini.', 403);
    }
    if (access.role === 'viewer') {
      throw new AiProxyError('UNAUTHORIZED', 'Peran Viewer hanya dapat membaca transkrip.', 403);
    }

    const rowsJson = JSON.stringify(
      parsed.data.segments.map((seg) => ({
        start_ms: seg.startMs,
        end_ms: seg.endMs,
        text: seg.text,
        speaker: seg.speaker,
      })),
    );
    await runWithRls(sql, { userId: authUser.userId, email: authUser.email }, () => {
      const queries: Array<ReturnType<typeof sql>> = [];
      if (parsed.data.replace) {
        queries.push(sql`DELETE FROM transcripts WHERE meeting_id = ${id}` as unknown as ReturnType<typeof sql>);
      }
      queries.push(
        sql`
          INSERT INTO transcripts (meeting_id, track, start_ms, end_ms, text, speaker)
          SELECT ${id}, 'them', r.start_ms, r.end_ms, r.text, r.speaker
          FROM jsonb_to_recordset(${rowsJson}::jsonb)
            AS r(start_ms int, end_ms int, text text, speaker text)
        ` as unknown as ReturnType<typeof sql>,
      );
      if (parsed.data.durationMs && parsed.data.durationMs > 0) {
        const endedAt = Number(access.meeting.started_at) + parsed.data.durationMs;
        queries.push(
          sql`UPDATE meetings SET ended_at = ${endedAt}, updated_at = now() WHERE id = ${id}` as unknown as ReturnType<typeof sql>,
        );
      }
      return queries;
    });

    return NextResponse.json({ ok: true, count: parsed.data.segments.length }, { status: 200, headers: getSecurityHeaders(req) });
  } catch (err) {
    return errorJsonResponse(err, req);
  }
}
