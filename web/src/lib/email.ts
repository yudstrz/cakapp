export interface InviteEmailResult {
  sent: boolean;
  reason?: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export async function sendMeetingInviteEmail(params: {
  to: string;
  inviterEmail: string;
  meetingTitle: string;
  meetingUrl: string;
  role: 'viewer' | 'editor';
}): Promise<InviteEmailResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return { sent: false, reason: 'EMAIL_NOT_CONFIGURED' };
  }

  const from = process.env.EMAIL_FROM?.trim() || 'Cakapp <onboarding@resend.dev>';
  const roleLabel = params.role === 'editor' ? 'dapat melihat dan mengedit' : 'dapat melihat';
  const safeTitle = escapeHtml(params.meetingTitle || 'Notulen Rapat');
  const safeInviter = escapeHtml(params.inviterEmail || 'Seseorang');
  const safeUrl = escapeHtml(params.meetingUrl);

  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: `Undangan notulen rapat: ${params.meetingTitle || 'Cakapp'}`,
        html: [
          `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#0f172a;line-height:1.5">`,
          `<h2 style="margin:0 0 12px">${safeTitle}</h2>`,
          `<p style="margin:0 0 16px">${safeInviter} mengundang Anda ke notulen rapat ini (${roleLabel}).</p>`,
          `<p style="margin:0 0 20px"><a href="${safeUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Buka Notulen Rapat</a></p>`,
          `<p style="font-size:12px;color:#475569">Masuk menggunakan email <strong>${escapeHtml(params.to)}</strong> untuk membuka tautan ini.</p>`,
          `</div>`,
        ].join(''),
        text: `${params.inviterEmail || 'Seseorang'} mengundang Anda ke notulen "${params.meetingTitle || 'Notulen Rapat'}" (${roleLabel}).\n\nBuka tautan berikut lalu masuk dengan email ${params.to}:\n${params.meetingUrl}`,
      }),
    });

    if (!resp.ok) {
      return { sent: false, reason: `EMAIL_PROVIDER_HTTP_${resp.status}` };
    }
    return { sent: true };
  } catch {
    return { sent: false, reason: 'EMAIL_NETWORK_ERROR' };
  }
}
