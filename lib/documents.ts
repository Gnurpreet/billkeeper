import { createHash, randomUUID } from 'node:crypto';
import db from './db';
import { removeDuplicateDocument, saveDocument } from './storage';

export async function storeReceiptDocument(userId: number, buffer: Buffer, name: string, mime: string) {
  const hash = createHash('sha256').update(buffer).digest('hex');
  const existing = db.prepare('SELECT id FROM documents WHERE user_id=? AND hash=?');
  const document = existing.get(userId, hash) as { id: string } | undefined;
  if (document) return document;

  const recent = db.prepare("SELECT COUNT(*) AS n FROM documents WHERE user_id=? AND created_at > datetime('now', '-1 day')").get(userId) as { n: number };
  if (recent.n >= 200) return null;
  const id = randomUUID();
  const stored = await saveDocument(id, buffer, mime);
  const result = db.prepare('INSERT INTO documents(id,user_id,hash,name,mime,storage,storage_key) VALUES (?,?,?,?,?,?,?) ON CONFLICT(user_id,hash) DO NOTHING')
    .run(id, userId, hash, name.slice(0, 200), mime, stored.storage, stored.key);
  if (result.changes) return { id };
  await removeDuplicateDocument(stored).catch(() => console.error('Could not remove a redundant private document.'));
  return existing.get(userId, hash) as { id: string };
}
