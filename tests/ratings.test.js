const { describe, test, beforeEach, afterEach } = require('node:test');
const assert   = require('node:assert/strict');
const request  = require('supertest');
const express  = require('express');
const cookieParser = require('cookie-parser');

const { createAdapter, initDb } = require('../src/db');
const { createRouter }          = require('../src/routes/ratings');

function buildApp(adapter) {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  const { router } = createRouter(adapter);
  app.use('/api/ratings', router);
  return app;
}

describe('POST /api/ratings — validation', () => {
  let adapter, app;

  beforeEach(async () => {
    adapter = createAdapter(':memory:');
    await initDb(adapter);
    app = buildApp(adapter);
  });

  afterEach(() => adapter.close());

  test('400 when uid cookie is missing', async () => {
    const res = await request(app)
      .post('/api/ratings')
      .send({ title: 'Song', rating: 1 });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'missing user id');
  });

  test('400 when title is missing', async () => {
    const res = await request(app)
      .post('/api/ratings')
      .set('Cookie', 'uid=u1')
      .send({ rating: 1 });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'title required');
  });

  test('400 when rating is 0', async () => {
    const res = await request(app)
      .post('/api/ratings')
      .set('Cookie', 'uid=u1')
      .send({ title: 'Song', rating: 0 });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'rating must be 1 or -1');
  });

  test('400 when rating is a string', async () => {
    const res = await request(app)
      .post('/api/ratings')
      .set('Cookie', 'uid=u1')
      .send({ title: 'Song', rating: 'up' });
    assert.equal(res.status, 400);
  });
});

describe('POST /api/ratings — vote logic', () => {
  let adapter, app;

  beforeEach(async () => {
    adapter = createAdapter(':memory:');
    await initDb(adapter);
    app = buildApp(adapter);
  });

  afterEach(() => adapter.close());

  test('new upvote returns up=1 down=0 userVote=1', async () => {
    const res = await request(app)
      .post('/api/ratings')
      .set('Cookie', 'uid=u1')
      .send({ title: 'Song', artist: 'Artist', rating: 1 });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { up: 1, down: 0, userVote: 1 });
  });

  test('new downvote returns up=0 down=1 userVote=-1', async () => {
    const res = await request(app)
      .post('/api/ratings')
      .set('Cookie', 'uid=u1')
      .send({ title: 'Song', artist: 'Artist', rating: -1 });
    assert.deepEqual(res.body, { up: 0, down: 1, userVote: -1 });
  });

  test('same vote twice removes it (toggle off)', async () => {
    await request(app).post('/api/ratings').set('Cookie', 'uid=u1')
      .send({ title: 'Song', artist: 'Artist', rating: 1 });
    const res = await request(app).post('/api/ratings').set('Cookie', 'uid=u1')
      .send({ title: 'Song', artist: 'Artist', rating: 1 });
    assert.deepEqual(res.body, { up: 0, down: 0, userVote: null });
  });

  test('opposite vote switches up→down', async () => {
    await request(app).post('/api/ratings').set('Cookie', 'uid=u1')
      .send({ title: 'Song', artist: 'Artist', rating: 1 });
    const res = await request(app).post('/api/ratings').set('Cookie', 'uid=u1')
      .send({ title: 'Song', artist: 'Artist', rating: -1 });
    assert.deepEqual(res.body, { up: 0, down: 1, userVote: -1 });
  });

  test('opposite vote switches down→up', async () => {
    await request(app).post('/api/ratings').set('Cookie', 'uid=u1')
      .send({ title: 'Song', artist: 'Artist', rating: -1 });
    const res = await request(app).post('/api/ratings').set('Cookie', 'uid=u1')
      .send({ title: 'Song', artist: 'Artist', rating: 1 });
    assert.deepEqual(res.body, { up: 1, down: 0, userVote: 1 });
  });

  test('multiple users counted independently', async () => {
    await request(app).post('/api/ratings').set('Cookie', 'uid=u1')
      .send({ title: 'Song', artist: 'Artist', rating: 1 });
    await request(app).post('/api/ratings').set('Cookie', 'uid=u2')
      .send({ title: 'Song', artist: 'Artist', rating: 1 });
    await request(app).post('/api/ratings').set('Cookie', 'uid=u3')
      .send({ title: 'Song', artist: 'Artist', rating: -1 });
    const res = await request(app).post('/api/ratings').set('Cookie', 'uid=u4')
      .send({ title: 'Song', artist: 'Artist', rating: 1 });
    assert.equal(res.body.up,       3);
    assert.equal(res.body.down,     1);
    assert.equal(res.body.userVote, 1);
  });

  test('artist defaults to empty string when omitted', async () => {
    const res = await request(app)
      .post('/api/ratings')
      .set('Cookie', 'uid=u1')
      .send({ title: 'Song', rating: 1 });
    assert.equal(res.status, 200);
    assert.equal(res.body.up, 1);
  });
});
