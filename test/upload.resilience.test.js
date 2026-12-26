import http from 'http';
import { expect } from 'chai';
import request from 'supertest';
import { app } from '../server.js';

// Spec 022 FR-005: an upload cut off partway must not affect other requests.
describe('Interrupted uploads', () => {
  let server;

  before((done) => {
    server = app.listen(0, '127.0.0.1', done);
  });

  after((done) => {
    server.close(done);
  });

  const sendPartialUpload = () =>
    new Promise((resolve) => {
      const boundary = 'cut-off-upload';
      const req = http.request({
        host: '127.0.0.1',
        port: server.address().port,
        path: '/api/payment/create',
        method: 'POST',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': 1024 * 1024,
        },
      });
      req.on('error', () => {});
      req.on('close', resolve);
      req.write(
        `--${boundary}\r\n` +
          'Content-Disposition: form-data; name="receipt"; filename="r.png"\r\n' +
          'Content-Type: image/png\r\n\r\n' +
          'partial'
      );
      // Give the server time to start reading before the connection drops.
      setTimeout(() => req.destroy(), 50);
    });

  it('keeps answering after several uploads are cut off', async () => {
    await Promise.all(Array.from({ length: 5 }, sendPartialUpload));

    const res = await request(server).get('/api/wakeup');

    expect(res.status).to.equal(200);
  });
});
