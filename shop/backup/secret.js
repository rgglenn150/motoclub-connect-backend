import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

/** A copy is unreadable without the key before it leaves this server (research R13). */
const MARK = Buffer.from('3DSHOP1\n');
const MIN_KEY = 32;

export const isKey = (key) => typeof key === 'string' && key.length >= MIN_KEY;
const cipherKey = (key) => createHash('sha256').update(key).digest();

export function lock(file, key) {
  if (!isKey(key)) throw new Error('The backup key is missing or too short');
  const start = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cipherKey(key), start);
  cipher.setAAD(MARK);
  const body = Buffer.concat([
    cipher.update(gzipSync(JSON.stringify(file))),
    cipher.final(),
  ]);
  return Buffer.concat([MARK, start, cipher.getAuthTag(), body]);
}

/** Fails when the key is another one, or when a single byte was changed. */
export function unlock(locked, key) {
  if (!locked.subarray(0, 8).equals(MARK)) {
    throw new Error("This isn't a copy made by the shop");
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    cipherKey(key),
    locked.subarray(8, 20),
    { authTagLength: 16 }
  );
  decipher.setAAD(MARK);
  decipher.setAuthTag(locked.subarray(20, 36));
  const body = Buffer.concat([
    decipher.update(locked.subarray(36)),
    decipher.final(),
  ]);
  return JSON.parse(gunzipSync(body).toString('utf8'));
}
