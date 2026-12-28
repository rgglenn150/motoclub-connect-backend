import { Writable } from 'stream';
import { expect } from 'chai';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import sinon from 'sinon';
import request from 'supertest';
import { app } from '../server.js';
import User from '../models/UserModel.js';
import cloudinary from '../utils/cloudinary.js';

const USER_ID = '507f1f77bcf86cd799439011';
const OLD_PHOTO = 'https://example.com/old.jpg';
const NEW_PHOTO = 'https://example.com/new.jpg';
const LIMIT = 5 * 1024 * 1024;

// Spec 022 FR-004: profile photos over 5 MB are refused (contracts/README.md).
describe('POST /api/user/profile-photo size limit', () => {
  let user;
  let destroy;
  let token;
  let png;

  before(async () => {
    png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#f59e0b' },
    })
      .png()
      .toBuffer();
  });

  beforeEach(() => {
    token = jwt.sign({ _id: USER_ID }, process.env.JWT_SECRET);
    user = {
      _id: USER_ID,
      profilePhoto: OLD_PHOTO,
      save: sinon.stub().resolves(),
    };
    // Covers both `await findById()` and `await findById().select()`.
    const query = Promise.resolve(user);
    query.select = () => Promise.resolve(user);
    sinon.stub(User, 'findById').returns(query);
    destroy = sinon.stub(cloudinary.uploader, 'destroy').resolves();
    sinon
      .stub(cloudinary.uploader, 'upload_stream')
      .callsFake((options, callback) => {
        const sink = new Writable({ write: (chunk, enc, next) => next() });
        sink.on('finish', () => callback(null, { secure_url: NEW_PHOTO }));
        return sink;
      });
  });

  afterEach(() => sinon.restore());

  // A valid PNG padded to `size`: decoders ignore bytes after the image ends.
  const photoOf = (size) =>
    Buffer.concat([png, Buffer.alloc(size - png.length)]);

  const send = () =>
    request(app)
      .post('/api/user/profile-photo')
      .set('Authorization', `Bearer ${token}`);

  it('refuses a photo one byte over 5 MB and keeps the current one', async () => {
    const res = await send().attach(
      'profilePhoto',
      photoOf(LIMIT + 1),
      'profile.png'
    );

    expect(res.status).to.equal(413);
    expect(res.body).to.deep.equal({
      code: 'FILE_TOO_LARGE',
      message: 'This photo is too large. Please choose one under 5 MB.',
    });
    expect(user.profilePhoto).to.equal(OLD_PHOTO);
    expect(user.save.called).to.equal(false);
    expect(destroy.called).to.equal(false);
  });

  it('accepts a photo of exactly 5 MB', async () => {
    const res = await send().attach(
      'profilePhoto',
      photoOf(LIMIT),
      'profile.png'
    );

    expect(res.status).to.equal(200);
    expect(res.body).to.deep.equal({ imageUrl: NEW_PHOTO });
    expect(user.save.calledOnce).to.equal(true);
  });

  it('answers 500 when the new photo cannot be saved', async () => {
    user.save.rejects(new Error('database is away'));
    sinon.stub(console, 'error');

    const res = await send().attach('profilePhoto', png, 'profile.png');

    expect(res.status).to.equal(500);
    expect(res.body).to.deep.equal({ message: 'Server Error' });
  });

  it('still answers 400 when no file is sent', async () => {
    const res = await send();

    expect(res.status).to.equal(400);
    expect(res.body).to.deep.equal({ message: 'No file uploaded' });
  });
});
