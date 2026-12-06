import db, { inboundEmail } from './db';
import { storeReceiptDocument } from './documents';
import { readBody } from './http';
import { documentTypes, maxDocumentBytes, validateFile } from './storage';

type Inbox = NonNullable<ReturnType<typeof inboundEmail>>;
type Mail = { id: string; from: string; to: string[] };
type Attachment = { filename: string | null; content_type: string; content_disposition?: string; size: number; download_url: string };
const receiving = 'https://api.resend.com/emails/receiving';
const active = new Map<string, Promise<void>>();
let polling = false;

async function resendList<T>(url: string, key: string): Promise<{ data: T[]; has_more?: boolean }> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Resend API returned ${response.status}.`);
  const result = await response.json();
  if (!Array.isArray(result?.data)) throw new Error('Invalid Resend list response.');
  return result;
}

export async function importReceivedEmail(mail: Mail, inbox: Inbox) {
  const sender = (mail.from?.match(/<([^<>]+)>\s*$/)?.[1] ?? mail.from)?.trim().toLowerCase();
  // The From address is a filter. Documents still require review by the signed-in owner.
  if (sender !== inbox.owner || !mail.to?.some(address => address.toLowerCase() === inbox.address)) return;
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(mail.id)) throw new Error('Invalid Resend email ID.');
  const user = db.prepare('SELECT id FROM users WHERE email=?').get(inbox.owner) as { id: number } | undefined;
  if (!user) throw new Error('The Bill Keeper inbox owner has no account.');
  const dedupeKey = `${user.id}:${mail.id}`;
  const running = active.get(dedupeKey);
  if (running) return running;
  if (db.prepare('SELECT 1 FROM imported_emails WHERE user_id=? AND email_id=?').get(user.id, mail.id)) return;

  const job = importAttachments(mail.id, inbox.key, user.id);
  active.set(dedupeKey, job);
  try { await job; } finally { active.delete(dedupeKey); }
}

async function importAttachments(emailId: string, key: string, userId: number) {
  const { data } = await resendList<Attachment>(`${receiving}/${emailId}/attachments`, key);
  for (const attachment of data) {
    const mime = attachment.content_type?.toLowerCase().split(';')[0].trim();
    if (!documentTypes.includes(mime) || attachment.content_disposition?.toLowerCase() === 'inline' || attachment.size <= 0 || attachment.size > maxDocumentBytes) continue;
    const url = new URL(attachment.download_url);
    if (url.origin !== 'https://cdn.resend.app' || url.username || url.password) throw new Error('Unexpected Resend attachment download host.');
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`Resend attachment download returned ${response.status}.`);
    let buffer: Buffer;
    try {
      buffer = await readBody(response, maxDocumentBytes);
      validateFile(buffer, mime);
    } catch (cause) {
      if (cause instanceof Error && /^(Choose |Request is too large\.)/.test(cause.message)) continue;
      throw cause;
    }
    const document = await storeReceiptDocument(userId, buffer, attachment.filename || 'Emailed receipt', mime);
    if (!document) throw new Error('Daily receipt document limit reached.');
    db.prepare('INSERT OR IGNORE INTO email_documents(document_id) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM receipts WHERE document_id=?)').run(document.id, document.id);
  }
  db.prepare('INSERT OR IGNORE INTO imported_emails(user_id,email_id) VALUES (?,?)').run(userId, emailId);
}

export async function pollReceivedEmails() {
  const inbox = inboundEmail();
  if (!inbox || polling) return;
  polling = true;
  try {
    // shortcut: rescan retained metadata for this low-volume inbox; persist a cursor if volume grows.
    const query = new URLSearchParams({ to: inbox.address, limit: '100' });
    for (;;) {
      const page = await resendList<Mail>(`${receiving}?${query}`, inbox.key);
      for (const mail of page.data) {
        try { await importReceivedEmail(mail, inbox); }
        catch (cause) { console.error('[email import] Poll could not import message.', cause instanceof Error ? cause.message : 'Unknown error'); }
      }
      if (!page.has_more) break;
      const lastId = page.data.at(-1)?.id;
      if (!lastId || lastId === query.get('after')) throw new Error('Resend pagination did not advance.');
      query.set('after', lastId);
    }
  } finally { polling = false; }
}
