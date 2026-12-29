import { createHash } from 'node:crypto';

/**
 * Private files at Cloudinary, in a folder of the shop's own. The shop makes these four requests
 * itself: Cloudinary's library has one setup for the whole program, and that one is motoclub's.
 */
const FOLDER = '3d-print-shop-backups/';
const NAME = /^3d-print-shop-backups\/(\d{4}-\d{2}-\d{2})\.bin$/;
const TIME_LIMIT = 30_000;
const nameOf = (day) => `${FOLDER}${day}.bin`;

/** The same settings motoclub uses, or null when they aren't there. */
export function accountFrom(env) {
  let cloud = env.CLOUDINARY_CLOUD_NAME;
  let key = env.CLOUDINARY_API_KEY;
  let secret = env.CLOUDINARY_API_SECRET;
  if (!(cloud && key && secret) && URL.canParse?.(env.CLOUDINARY_URL ?? '')) {
    const url = new URL(env.CLOUDINARY_URL);
    cloud ||= url.hostname;
    key ||= decodeURIComponent(url.username);
    secret ||= decodeURIComponent(url.password);
  }
  return cloud && key && secret ? { cloud, key, secret } : null;
}

export function signed(params, { key, secret }) {
  const text = Object.keys(params)
    .sort()
    .map((name) => `${name}=${params[name]}`)
    .join('&');
  const signature = createHash('sha1')
    .update(text + secret)
    .digest('hex');
  return { ...params, signature, api_key: key };
}

export function openStorage(account, address = 'https://api.cloudinary.com') {
  const base = `${address}/v1_1/${encodeURIComponent(account.cloud)}`;
  const now = () => Math.floor(Date.now() / 1000);

  async function ask(what, path, options) {
    const response = await fetch(`${base}${path}`, {
      ...options,
      signal: AbortSignal.timeout(TIME_LIMIT),
    });
    // Only the status: an answer may repeat what was sent.
    if (!response.ok) throw new Error(`Storage: ${what}, ${response.status}`);
    return response;
  }
  const form = (params) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(signed(params, account))) {
      data.set(name, String(value));
    }
    return data;
  };

  return {
    async save(day, bytes) {
      const body = form({
        overwrite: true,
        public_id: nameOf(day),
        timestamp: now(),
        type: 'private',
      });
      body.set('file', new Blob([bytes]), 'copy.bin');
      await ask('save', '/raw/upload', { method: 'POST', body });
    },
    async load(day) {
      const query = new URLSearchParams(
        signed(
          {
            expires_at: now() + 60,
            public_id: nameOf(day),
            timestamp: now(),
            type: 'private',
          },
          account
        )
      );
      const response = await ask('load', `/raw/download?${query}`);
      return Buffer.from(await response.arrayBuffer());
    },
    /** The days that have a copy, oldest first. Files with any other name are never touched. */
    async days() {
      const login = Buffer.from(`${account.key}:${account.secret}`);
      const query = new URLSearchParams({ prefix: FOLDER, max_results: '500' });
      const response = await ask('list', `/resources/raw/private?${query}`, {
        headers: { Authorization: `Basic ${login.toString('base64')}` },
      });
      const { resources } = await response.json();
      return resources
        .flatMap(({ public_id: name }) => NAME.exec(name)?.[1] ?? [])
        .sort();
    },
    async remove(day) {
      const body = form({
        public_id: nameOf(day),
        timestamp: now(),
        type: 'private',
      });
      await ask('remove', '/raw/destroy', { method: 'POST', body });
    },
  };
}
