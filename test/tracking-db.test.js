const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
// Explicit disposable URI only. The application's configured account is never used.
const uri = process.env.TRACKING_TEST_MONGO_URI;
test('atomic tracking writes, retention, user isolation and opt-out races in disposable MongoDB', { skip: !uri }, async () => {
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:/);
  const filename = path.resolve(__dirname, '../services/db.js');
  const localRequire = createRequire(filename);
  const clients = [];
  const config = { MONGODB_URI: uri, MONGODB_DB: `tracking_disposable_${require('node:crypto').randomUUID().replaceAll('-', '')}`, RANDOMIZATION_MODES: ['show', 'episode'], DEFAULT_RANDOMIZATION_MODE: 'episode' };
  const realMongo = localRequire('mongodb');
  class LocalMongoClient extends realMongo.MongoClient {
    constructor(address, options) { super(address, { ...options, tls: false }); clients.push(this); }
  }
  const isolated = { exports: {} };
  const load = new Function('require', 'module', 'exports', fs.readFileSync(filename, 'utf8'));
  load(name => name === '../config' ? config : name === 'mongodb' ? { ...realMongo, MongoClient: LocalMongoClient } : localRequire(name), isolated, isolated.exports);
  const db = isolated.exports;
  try {
    const mongo = await db.getDb();
    const watches = mongo.collection('watchTrackingV2');
    assert.equal(await mongo.listCollections({ name: 'watchTrackingV2' }).hasNext(), false);
    assert.equal(await db.setTrackingMode('off-only', 'off'), true);
    assert.equal(await watches.indexExists('expiresAt_1'), false);
    assert.equal((await db.getTrackingSettings('new')).watchMode, 'off');
    assert.equal(await db.setTrackingMode('u', 'verify', 0), true);
    assert.equal((await watches.indexes()).find(i => i.name === 'expiresAt_1').expireAfterSeconds, 0);
    const event = { episodeId: 'tt1:1:1', action: 'stop', currentTime: 90, duration: 100, completed: true };
    const beforeEarlyPlayback = (await db.getTrackingSettings('u')).historyRevision;
    await db.savePlayback('u', { ...event, completed: false }, 1);
    assert.equal((await db.getTrackingSettings('u')).historyRevision, beforeEarlyPlayback);
    assert.deepEqual((await watches.findOne({ _id: 'u' })).recent, []);
    await Promise.all(Array.from({ length: 20 }, (_, i) => db.savePlayback('u', { ...event, episodeId: `tt1:1:${i + 1}` }, 1)));
    assert.equal((await watches.findOne({ _id: 'u' })).recent.length, 20);
    await db.savePlayback('u', event, 1);
    assert.equal((await watches.findOne({ _id: 'u' })).recent.length, 20);
    assert.deepEqual(await db.getRecentWatches('u', new Date(0), 1), []); // Verify never filters.
    assert.equal(await db.setTrackingMode('u', 'avoid', 1), true);
    assert.equal((await db.getRecentWatches('u', new Date(0), 2)).length, 20);
    assert.deepEqual(await db.getRecentWatches('other', new Date(0), 2), []);
    const cutoff = new Date(Date.now() - 30 * 86400000);
    await watches.updateOne({ _id: 'u' }, { $push: { recent: { $each: [{ episodeId: 'tt1:2:1', watchedAt: cutoff }, { episodeId: 'tt1:2:2', watchedAt: new Date(cutoff.getTime() - 1) }] } } });
    assert.equal((await db.getRecentWatches('u', cutoff, 2)).length, 20);
    await db.savePlayback('u', event, 2);
    assert.equal((await watches.findOne({ _id: 'u' })).recent.length, 20);
    await db.setFilterStatus('u', 'Filtered', 2);
    assert.equal((await db.getTrackingSettings('u')).filterStatus, 'Filtered');
    const manual = (action, episodeIds, showId = 'tt1', wholeShow = false) => ({ action, episodeIds, showId, wholeShow });
    const batch1 = Array.from({ length: 100 }, (_, i) => `tt1:2:${i + 1}`);
    const batch2 = Array.from({ length: 100 }, (_, i) => `tt1:3:${i + 1}`);
    await Promise.all([
      db.saveLibraryEvent('u', manual('watched', batch1), 2),
      db.saveLibraryEvent('u', manual('watched', batch2), 2),
      db.savePlayback('u', { ...event, episodeId: 'tt10:1:1' }, 2),
    ]);
    assert.equal((await db.getRecentWatches('u', new Date(0), 2)).length, 221);
    await db.saveLibraryEvent('u', manual('watched', batch1), 2);
    assert.equal((await db.getRecentWatches('u', new Date(0), 2)).length, 221);
    await db.saveLibraryEvent('u', manual('unwatched', batch1), 2);
    assert.equal((await db.getRecentWatches('u', new Date(0), 2)).length, 121);
    const revision = (await db.getTrackingSettings('u')).historyRevision;
    await db.recordLibraryError('u', manual('watched', null), 2, revision);
    assert.match((await db.getTrackingSettings('u')).lastLibrary.error, /unwatched, then watched again/);
    await db.recordLibraryError('u', manual('unwatched', null), 2, revision);
    assert.match((await db.getTrackingSettings('u')).lastLibrary.error, /watched, then unwatched again/);
    assert.equal((await db.getRecentWatches('u', new Date(0), 2)).length, 121);
    await db.saveLibraryEvent('u', manual('unwatched', null, 'tt1', true), 2);
    assert.deepEqual((await db.getRecentWatches('u', new Date(0), 2)).map(row => row.episodeId), ['tt10:1:1']);
    // A delayed whole-show metadata result must not undo a newer manual unwatch.
    assert.equal(await db.saveLibraryEvent('u', manual('watched', ['tt1:1:1'], 'tt1', true), 2, revision), false);
    const currentRevision = (await db.getTrackingSettings('u')).historyRevision;
    assert.equal(await db.saveLibraryEvent('u', manual('watched', ['tt1:0:1', 'tt1:1:1'], 'tt1', true), 2, currentRevision), true);
    assert.equal((await db.getRecentWatches('u', new Date(0), 2)).length, 3);
    assert.equal((await db.getTrackingSettings('u')).lastLibrary.action, 'watched');
    await db.recordLibraryError('u', manual('watched', null), 2, revision);
    assert.equal((await db.getTrackingSettings('u')).lastLibrary.error, undefined);
    assert.equal(await db.saveLibraryEvent('u', manual('watched', ['tt1:1:9']), 1), false);
    assert.equal(await db.saveLibraryEvent('other', manual('watched', ['tt1:1:9']), 2), false);
    await db.setTrackingMode('u', 'off');
    assert.equal(await db.setTrackingMode('u', 'avoid', 2), false); // A delayed enable cannot undo Off.
    assert.equal(await db.savePlayback('u', event, 2), false);
    await db.setFilterStatus('u', 'Stale', 2);
    assert.deepEqual((await watches.findOne({ _id: 'u' })).recent, []);
    assert.equal((await db.getTrackingSettings('u')).lastPlayback, null);
    await db.recordLibraryError('u', manual('watched', null), 2, revision);
    assert.equal((await db.getTrackingSettings('u')).lastLibrary, null);
    assert.equal(await db.saveLibraryEvent('u', manual('watched', ['tt1:1:1']), 2), false);
    assert.equal((await db.getTrackingSettings('u')).filterStatus, null);
    assert.equal(await db.setTrackingMode('u', 'avoid', 3), true);
    assert.equal(await db.savePlayback('u', event, 2), false); // Prior consent epoch remains stale after re-enable.
    assert.equal(await db.savePlayback('u', event, 4), true);
    assert.equal(await db.saveLibraryEvent('u', manual('watched', ['tt1:1:9']), 2), false);
    await watches.updateOne({ _id: 'u' }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    assert.equal((await db.getTrackingSettings('u')).watchMode, 'off');
    assert.deepEqual(await db.getRecentWatches('u', new Date(0), 4), []);
    assert.equal(await db.savePlayback('u', event, 4), false);
    assert.equal(await db.setTrackingMode('off-only', 'verify', 0), false); // Stale first enable.
    assert.equal(await db.setTrackingMode('fresh', 'verify', 0), true);
  } finally {
    try { if (clients[0]) await clients[0].db(config.MONGODB_DB).dropDatabase(); }
    finally { await Promise.all(clients.map(client => client.close())); }
  }
});
