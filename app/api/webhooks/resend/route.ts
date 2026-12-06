import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { inboundEmail } from '@/lib/db';
import { importReceivedEmail } from '@/lib/email-import';
import { error, readBody } from '@/lib/http';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  const inbox = inboundEmail();
  if (!inbox) return error('Email import is not configured.', 503);
  const id = request.headers.get('svix-id');
  const timestamp = request.headers.get('svix-timestamp') ?? '';
  const signatures = request.headers.get('svix-signature');
  if (!id || !signatures || !/^\d{1,12}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return error('Invalid webhook signature.', 401);

  let body: Buffer;
  try { body = await readBody(request, 128_000); }
  catch { return error('Invalid webhook body.'); }
  const expected = createHmac('sha256', Buffer.from(inbox.secret.replace(/^whsec_/, ''), 'base64')).update(`${id}.${timestamp}.`).update(body).digest();
  const valid = signatures.split(' ').some(signature => {
    if (!signature.startsWith('v1,')) return false;
    const supplied = Buffer.from(signature.slice(3), 'base64');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
  if (!valid) return error('Invalid webhook signature.', 401);

  try {
    const event = JSON.parse(body.toString());
    if (event.type === 'email.received') await importReceivedEmail({ id: event.data.email_id, from: event.data.from, to: event.data.to }, inbox);
    return NextResponse.json({ ok: true });
  } catch {
    console.error('[email import] Webhook could not import message.');
    return error('Could not import received email.', 503);
  }
}
