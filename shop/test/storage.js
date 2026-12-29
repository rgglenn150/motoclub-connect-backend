import { createServer } from 'node:http';
import cloudinary from 'cloudinary';
import express from 'express';
import multer from 'multer';

/** Stands in for Cloudinary on this computer. Signatures are checked with Cloudinary's own library. */
export const ACCOUNT = { cloud: 'test', key: '123', secret: 'test-secret' };

export function temporaryStorage() {
  const t = { files: new Map(), broken: null };
  const app = express();
  app.use((req, res, next) =>
    t.broken && req.path.includes(t.broken)
      ? res.status(500).json({ error: { message: 'broken' } })
      : next()
  );
  const check = (params) => {
    const { signature, api_key: key, ...rest } = params;
    const wanted = cloudinary.v2.utils.api_sign_request(rest, ACCOUNT.secret);
    return (
      key === ACCOUNT.key && signature === wanted && rest.type === 'private'
    );
  };
  const guarded = (from, work) => (req, res) =>
    check({ ...req[from] }) ? work(req, res) : res.status(401).json({});

  app.post(
    '/v1_1/test/raw/upload',
    multer().single('file'),
    guarded('body', (req, res) => {
      t.files.set(req.body.public_id, req.file.buffer);
      res.json({});
    })
  );
  app.post(
    '/v1_1/test/raw/destroy',
    multer().none(),
    guarded('body', (req, res) => {
      t.files.delete(req.body.public_id);
      res.json({ result: 'ok' });
    })
  );
  app.get(
    '/v1_1/test/raw/download',
    guarded('query', (req, res) => {
      const found = t.files.get(req.query.public_id);
      return found ? res.send(found) : res.status(404).json({});
    })
  );
  app.get('/v1_1/test/resources/raw/private', (req, res) => {
    const login = Buffer.from(`${ACCOUNT.key}:${ACCOUNT.secret}`);
    if (req.get('Authorization') !== `Basic ${login.toString('base64')}`) {
      return res.status(401).json({});
    }
    const names = [...t.files.keys()].filter((n) =>
      n.startsWith(req.query.prefix)
    );
    return res.json({ resources: names.map((n) => ({ public_id: n })) });
  });

  let server;
  before(async () => {
    server = createServer(app);
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    t.address = `http://127.0.0.1:${server.address().port}`;
  });
  beforeEach(() => {
    t.files.clear();
    t.broken = null;
  });
  after(() => server.close());
  return t;
}
