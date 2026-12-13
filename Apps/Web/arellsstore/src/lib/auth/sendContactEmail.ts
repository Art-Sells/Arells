import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';
import { sesFormattedFrom } from './sesFormattedFrom';

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function sendContactEmail(opts: {
  fromEmail: string;
  title: string;
  message: string;
}): Promise<{ sent: boolean; skippedReason?: string }> {
  if (process.env.AUTH_EMAIL_DISABLED === '1') {
    console.info('[contact] AUTH_EMAIL_DISABLED: message from', opts.fromEmail, opts.title);
    return { sent: false, skippedReason: 'AUTH_EMAIL_DISABLED' };
  }

  const fromAddr = process.env.VERIFY_EMAIL_FROM?.trim() || process.env.CONTACT_EMAIL_FROM?.trim();
  const toAddr = process.env.CONTACT_EMAIL_TO?.trim() || 'info@arells.com';
  if (!fromAddr) {
    console.warn('[contact] VERIFY_EMAIL_FROM / CONTACT_EMAIL_FROM not set; cannot send contact email.');
    return { sent: false, skippedReason: 'CONTACT_EMAIL_FROM' };
  }

  const from = sesFormattedFrom('Arells Contact', fromAddr);
  const region =
    process.env.WS_REGION?.trim() ||
    process.env.AWS_REGION?.trim() ||
    process.env.WS_DEFAULT_REGION?.trim() ||
    'us-east-1';
  const accessKeyId =
    process.env.WS_ACCESS_KEY_ID?.trim() || process.env.AWS_ACCESS_KEY_ID?.trim() || '';
  const secretAccessKey =
    process.env.WS_SECRET_ACCESS_KEY?.trim() || process.env.AWS_SECRET_ACCESS_KEY?.trim() || '';
  const client = new SESClient({
    region,
    ...(accessKeyId && secretAccessKey
      ? { credentials: { accessKeyId, secretAccessKey } }
      : {}),
  });

  const subject = `Contact: ${opts.title}`.slice(0, 200);
  const text = `From: ${opts.fromEmail}\nTitle: ${opts.title}\n\n${opts.message}\n`;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head><body style="font-family:Arial,sans-serif;background:#f6f6f6;padding:24px;">
  <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:24px;border:1px solid #e0e0e0;">
    <p style="margin:0;color:#666;font-size:12px;">From</p>
    <p style="margin:4px 0 12px;color:#333;font-size:14px;">${escapeHtml(opts.fromEmail)}</p>
    <p style="margin:0;color:#666;font-size:12px;">Title</p>
    <p style="margin:4px 0 12px;color:#333;font-size:14px;"><strong>${escapeHtml(opts.title)}</strong></p>
    <p style="margin:0;color:#666;font-size:12px;">Message</p>
    <p style="margin:4px 0 0;color:#333;font-size:14px;white-space:pre-wrap;">${escapeHtml(opts.message)}</p>
  </div></body></html>`;

  try {
    await client.send(
      new SendEmailCommand({
        Source: from,
        Destination: { ToAddresses: [toAddr] },
        ReplyToAddresses: [opts.fromEmail],
        Message: {
          Subject: { Charset: 'UTF-8', Data: subject },
          Body: {
            Text: { Charset: 'UTF-8', Data: text },
            Html: { Charset: 'UTF-8', Data: html },
          },
        },
      }),
    );
    return { sent: true };
  } catch (e) {
    console.error('[contact] SES send failed:', e);
    return { sent: false, skippedReason: 'SES_ERROR' };
  }
}
