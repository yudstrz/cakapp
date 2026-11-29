import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ ok: false, user: null });
    }
    return NextResponse.json({ ok: true, user });
  } catch {
    return NextResponse.json({ ok: false, error: 'Gagal memeriksa sesi pengguna.', user: null }, { status: 500 });
  }
}
