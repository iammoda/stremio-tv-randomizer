const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLibraryEvent, loadWholeShowEpisodes } = require('../services/watchEvents');
const parse = (id, action, ids) => parseLibraryEvent(id, new URLSearchParams({ action, ...(ids !== undefined ? { videoId: ids } : {}) }).toString());
test('manual episode and season events validate the entire batch and deduplicate', () => {
  assert.deepEqual(parse('tt1', 'watched', 'tt1:0:1,tt1:1:2,tt1:1:2'), { showId: 'tt1', action: 'watched', episodeIds: ['tt1:0:1', 'tt1:1:2'], wholeShow: false });
  for (const ids of ['', 'tt1:1:1,', 'tt2:1:1', 'tt1:1:1,tt2:1:2', 'tt1:01:1', 'tt1:1:0', Array(101).fill('tt1:1:1').join(',')]) assert.equal(parse('tt1', 'watched', ids), null);
  assert.equal(parse('tt1', 'watched', Array(100).fill('tt1:1:1').join(',')).episodeIds.length, 1);
  for (const action of ['libraryAdd', 'libraryRemove', 'bad']) assert.equal(parse('tt1', action), null);
  assert.equal(parseLibraryEvent('tt1', 'action=watched&action=unwatched'), null);
  assert.equal(parseLibraryEvent('tt1', 'action=watched&videoId=tt1:1:1&videoId=tt1:1:2'), null);
});
test('whole-item marks distinguish a series from the single-episode metadata used by randomizer picks', () => {
  assert.deepEqual(parse('tt1:1:2', 'unwatched'), { action: 'unwatched', showId: 'tt1', episodeIds: ['tt1:1:2'], wholeShow: false });
  assert.equal(parse('tt1:1:2', 'watched', 'tt1:1:3'), null);
  assert.deepEqual(parse('tt1', 'unwatched'), { action: 'unwatched', showId: 'tt1', episodeIds: null, wholeShow: true });
});
test('whole-series snapshot uses canonical aired episodes including specials, with bounded metadata failure', async () => {
  let signal;
  const ids = await loadWholeShowEpisodes('tt1', { now: new Date('2026-12-08'), fetchFn: async (_, options) => { signal = options.signal; return { ok: true, json: async () => ({ meta: { id: 'tt1', videos: [{ season: 0, episode: 1 }, { id: 'tt1:1:1' }, { season: 1, episode: 1 }, { season: 1, episode: 2, released: '2099-01-01' }, { season: 1, episode: 0 }] } }) }; } });
  assert.deepEqual(ids, ['tt1:0:1', 'tt1:1:1']);
  assert.equal(signal.aborted, true);
  await assert.rejects(loadWholeShowEpisodes('tt1', { timeoutMs: 10, fetchFn: async (_, options) => { signal = options.signal; return new Promise(() => {}); } }), /timed out/);
  assert.equal(signal.aborted, true);
  for (const meta of [null, { meta: { id: 'tt2', videos: [] } }, { meta: { id: 'tt1', videos: [] } }]) {
    await assert.rejects(loadWholeShowEpisodes('tt1', { fetchFn: async () => ({ ok: true, json: async () => meta }) }));
  }
});

test('whole-series snapshots preserve chooser IDs and share its first-valid air-date semantics', async () => {
  const { __private } = require('../services/randomizer');
  const meta = { meta: { id: 'tt1', videos: [
    { season: 1, episode: 1 },
    { id: 'tt1:1:9', season: 1, episode: 2 },
    { id: 'tt2:1:4' },
    { season: 1, episode: 3, released: 'TBA', firstAired: '2099-01-01' },
    { season: 1, episode: 4, released: 'TBA', firstAired: '2020-01-01' },
  ] } };
  const now = new Date('2026-12-08');
  const ids = await loadWholeShowEpisodes('tt1', { now, fetchFn: async () => ({ ok: true, json: async () => meta }) });
  assert.deepEqual(ids, ['tt1:1:1', 'tt1:1:9', 'tt1:1:4']);
  assert.deepEqual(ids, __private.buildEpisodeInventory(meta, now).episodes.map(row => row.id).filter(id => id.startsWith('tt1:')));
});
