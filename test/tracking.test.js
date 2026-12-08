const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const db = require('../services/db');
const states = new Map();
const events = [];
mock.method(db, 'getTrackingSettings', async user => states.get(user) || { watchMode: 'off', epoch: 0 });
mock.method(db, 'setTrackingMode', async (user, watchMode, epoch) => {
  const current = states.get(user) || { epoch: 0 };
  if (watchMode !== 'off' && current.epoch !== epoch) return false;
  states.set(user, { watchMode, epoch: current.epoch + 1 });
  return true;
});
mock.method(db, 'hasShow', async (_, id) => id === 'tt1');
mock.method(db, 'savePlayback', async (user, event, epoch) => { events.push({ user, event, epoch }); return true; });
const app = express();
app.use(express.json());
app.use('/tracking', require('../routes/tracking').router);
app.use('/api', require('../routes/api'));
app.use('/', require('../routes/stremio'));
let server, base;
before(async () => { server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); base = `http://127.0.0.1:${server.address().port}`; });
after(async () => { await new Promise(resolve => server.close(resolve)); mock.restoreAll(); });
const put = (user, watchMode, epoch) => fetch(`${base}/api/tracking${user ? '?user=' + user : ''}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ watchMode, epoch }) });
const report = (user, id = 'tt1:1:1', extra = 'action=stop&currentTime=90&duration=100') => fetch(`${base}/tracking/player/series/${id}/${encodeURIComponent(extra)}.json${user ? '?user=' + user : ''}`).then(r => r.json());
test('companion manifest exposes only player and never changes base manifest', async () => {
  const response = await fetch(base + '/tracking/manifest.json?user=manifest');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const companion = await response.json();
  assert.deepEqual(companion.catalogs, []);
  assert.deepEqual(companion.resources, [{ name: 'player', types: ['series'], idPrefixes: ['tt'] }]);
  const original = await fetch(base + '/manifest.json').then(r => r.json());
  assert.notEqual(original.id, companion.id);
  assert.ok(!JSON.stringify(original.resources).includes('player'));
});
test('settings require a valid key/mode/epoch and reject delayed enable after Off', async () => {
  assert.equal((await put('', 'verify', 0)).status, 400);
  assert.equal((await put('u', 'bad', 0)).status, 400);
  assert.equal((await put('u', 'verify')).status, 400);
  assert.equal((await put('u', 'verify', 0)).status, 200);
  assert.equal((await put('u', 'off')).status, 200);
  assert.equal((await put('u', 'avoid', 1)).status, 409);
  assert.equal((await fetch(base + '/api/tracking?user=u').then(r => r.json())).watchMode, 'off');
  const response = await fetch(base + '/api/tracking?user=other');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).watchMode, 'off');
});
test('tracking ignores missing keys, opt-out, unrelated shows and malformed reports', async () => {
  const count = events.length;
  for (const [user, id, extra] of [['', 'tt1:1:1'], ['off', 'tt1:1:1'], ['u', 'tt2:1:1'], ['u', 'tt1'], ['u', 'tt1:1:1', 'action=stop&duration=100']]) {
    assert.equal((await report(user, id, extra)).success, false);
  }
  assert.equal(events.length, count);
  await put('enabled', 'verify', 0);
  assert.equal((await report('enabled')).success, true);
  assert.equal(events.at(-1).event.completed, true);
  assert.equal(events.at(-1).epoch, 1);
  assert.equal((await report('enabled', 'tt2:1:1')).success, false);
  assert.equal((await report('enabled', 'tt1:0:1')).success, true);
  await put('enabled', 'off');
  assert.equal((await report('enabled')).success, false);
});
test('tracking request bursts do not consume the base addon rate limit', async () => {
  let response;
  for (let i = 0; i < 201; i++) response = await fetch(base + '/tracking/manifest.json?user=burst');
  assert.equal(response.status, 429);
  assert.equal((await fetch(base + '/manifest.json?user=burst')).status, 200);
});
