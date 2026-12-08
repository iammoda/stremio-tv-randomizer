const test = require('node:test');
const assert = require('node:assert/strict');
const { pickSmartRandomEpisode, __private } = require('../services/randomizer');
const { parsePlayback } = require('../routes/tracking');
const NOW = new Date('2026-12-07T12:00:00Z');
const series = (id, episodes) => ({ meta: { id, videos: episodes.map(([season, episode, released]) => ({ season, episode, released })) } });
function fixture(overrides = {}) {
  const metas = { tt1: series('tt1', [[1, 1], [1, 2], [2, 1], [2, 2, '2099-01-01']]), tt2: series('tt2', [[1, 1], [1, 2]]) };
  const statuses = [];
  const stats = new Map(Object.entries(metas).map(([id, meta]) => [id, __private.buildStatsPayload(id, __private.buildEpisodeInventory(meta, NOW), () => NOW)]));
  return { statuses, options: {
    watchMode: 'avoid', watchEpoch: 4, nowFn: () => NOW, rngInt: () => 0,
    fetchMetaFn: async (_, id) => metas[id],
    getRecentWatchesFn: async () => [{ episodeId: 'tt1:1:1' }],
    setFilterStatusFn: async (_, message, epoch) => { assert.equal(epoch, 4); statuses.push(message); },
    getShowSettingsFn: async () => ({ enabledSeasons: [] }),
    getShowSettingsMapFn: async () => new Map(),
    getUserSettingsFn: async () => ({ randomizationMode: 'episode' }),
    getShowEpisodeStatsFn: async id => stats.get(id), getShowEpisodeStatsMapFn: async () => stats,
    upsertShowEpisodeStatsFn: async (_, value) => value, ...overrides,
  } };
}
const shows = [{ id: 'tt1' }, { id: 'tt2' }];
test('avoid applies season/date eligibility before recent history and weights actual remaining episodes', async () => {
  for (const [draw, expected] of [[0, 'tt1:1:2'], [1, 'tt2:1:1'], [2, 'tt2:1:1']]) {
    let calls = 0;
    const { options } = fixture({ getShowSettingsMapFn: async () => new Map([['tt1', { enabledSeasons: [1] }]]), rngInt: max => { assert.equal(max, calls++ === 0 ? 3 : (draw === 0 ? 1 : 2)); return calls === 1 ? draw : 0; } });
    assert.equal((await pickSmartRandomEpisode('u', shows, null, options)).episodeId, expected);
  }
});
test('show weighting draws equally from shows with unequal remaining episode counts', async () => {
  for (const slot of [0, 1]) {
    let calls = 0;
    const { options } = fixture({
      getShowSettingsMapFn: async () => new Map([['tt1', { enabledSeasons: [1] }]]),
      getUserSettingsFn: async () => ({ randomizationMode: 'show' }),
      rngInt: max => { assert.equal(max, calls++ === 0 ? 2 : slot === 0 ? 1 : 2); return calls === 1 ? slot : 0; },
    });
    assert.equal((await pickSmartRandomEpisode('u', shows, null, options)).episodeId, slot === 0 ? 'tt1:1:2' : 'tt2:1:1');
  }
});
test('all-recent fallback preserves strict seasons and excludes future episodes', async () => {
  const { options, statuses } = fixture({ getShowSettingsMapFn: async () => new Map([['tt1', { enabledSeasons: [2] }]]), getRecentWatchesFn: async () => [{ episodeId: 'tt1:2:1' }] });
  assert.equal((await pickSmartRandomEpisode('u', shows, 'tt1', options)).episodeId, 'tt1:2:1');
  assert.match(statuses[0], /repeats are allowed/);
  options.getShowSettingsMapFn = async () => new Map([['tt1', { enabledSeasons: [99] }]]);
  assert.equal(await pickSmartRandomEpisode('u', shows, 'tt1', options), null);
});
test('off and verify do not consult watch history or alter ordinary picks', async () => {
  for (const watchMode of ['off', 'verify']) {
    const { options } = fixture({ watchMode, getRecentWatchesFn: () => { throw new Error('must not run'); } });
    assert.equal((await pickSmartRandomEpisode('u', shows, 'tt1', options)).episodeId, 'tt1:1:1');
  }
});
test('history and status outages do not stop ordinary selection', async () => {
  const { options } = fixture({ historyTimeoutMs: 10, getRecentWatchesFn: () => new Promise(() => {}), setFilterStatusFn: () => new Promise(() => {}) });
  const started = Date.now();
  assert.equal((await pickSmartRandomEpisode('u', shows, 'tt1', options)).episodeId, 'tt1:1:1');
  assert.ok(Date.now() - started < 1000);
});
test('incomplete metadata retries within recovery budget and reports fallback', async () => {
  let calls = 0;
  const { options, statuses } = fixture({ fetchMetaFn: async () => ++calls === 1 ? null : series('tt1', [[1, 1]]) });
  assert.equal((await pickSmartRandomEpisode('u', shows, 'tt1', options)).episodeId, 'tt1:1:1');
  assert.equal(calls, 2);
  assert.match(statuses[0], /incomplete/);
});
test('large stalled metadata pool and recovery have shared deadlines and abort providers', async () => {
  const signals = [];
  const { options } = fixture({ watchMetadataTimeoutMs: 20, watchRecoveryTimeoutMs: 20, fetchMetaFn: (_, id, { signal }) => { signals.push(signal); return new Promise(() => {}); } });
  const started = Date.now();
  const result = await pickSmartRandomEpisode('u', Array.from({ length: 6 }, (_, i) => ({ id: `tt${i + 1}` })), null, options);
  assert.equal(result.unavailable, true);
  assert.match(result.notice, /try again/i);
  assert.ok(Date.now() - started < 1000);
  assert.ok(signals.length >= 5);
  assert.ok(signals.every(signal => signal.aborted));
});
test('only valid completion stops qualify, including specials emitted by inventory', () => {
  const parse = (id, action, currentTime, duration) => parsePlayback(id, new URLSearchParams({ action, currentTime, duration }).toString());
  for (const action of ['start', 'pause']) assert.equal(parse('tt1:1:1', action, 99, 100).completed, false);
  assert.equal(parse('tt1:1:1', 'stop', 89, 100).completed, false);
  assert.equal(parse('tt1:1:1', 'stop', 90, 100).completed, true);
  const special = __private.buildEpisodeInventory(series('tt1', [[0, 1]]), NOW).episodes[0].id;
  assert.equal(parse(special, 'stop', 90, 100).completed, true);
  for (const id of ['tt1', 'random-episode-action', 'tt1:01:1', 'tt1:1:0']) assert.equal(parse(id, 'stop', 99, 100), null);
  for (const [time, duration] of [[-1, 100], [101, 100], [90, 0], ['NaN', 100], [90, 'Infinity'], ['', 100]]) assert.equal(parse('tt1:1:1', 'stop', time, duration), null);
});

test('production metadata cache reuses metadata but rechecks air dates on each request', async () => {
  const originalFetch = global.fetch;
  let fetches = 0;
  const id = 'tt990000001';
  global.fetch = async () => { fetches++; return { ok: true, json: async () => series(id, [[1, 1], [1, 2, '2026-12-08T12:00:00Z']]) }; };
  try {
    const { options } = fixture({ fetchMetaFn: undefined, getRecentWatchesFn: async () => [{ episodeId: `${id}:1:1` }] });
    assert.equal((await pickSmartRandomEpisode('u', [{ id }], id, options)).episodeId, `${id}:1:1`);
    options.nowFn = () => new Date('2026-12-09T12:00:00Z');
    assert.equal((await pickSmartRandomEpisode('u', [{ id }], id, options)).episodeId, `${id}:1:2`);
    assert.equal(fetches, 1);
  } finally { global.fetch = originalFetch; }
});

test('unrelated metadata failure cannot discard a known unwatched episode', async () => {
  for (const mode of ['episode', 'show']) {
    const metas = {
      tt1: series('tt1', [[1, 1], [1, 2]]),
      tt2: null,
    };
    const { options, statuses } = fixture({
      fetchMetaFn: async (_, id) => metas[id],
      getUserSettingsFn: async () => ({ randomizationMode: mode }),
    });
    const result = await pickSmartRandomEpisode('u', shows, null, options);
    assert.equal(result.episodeId, 'tt1:1:2');
    assert.match(statuses.at(-1), /unwatched/);
  }
});

test('partial metadata selection preserves season/date restrictions and both weighting modes', async () => {
  const metas = {
    tt1: series('tt1', [[1, 1]]),
    tt2: series('tt2', [[1, 1], [2, 1], [1, 2, '2099-01-01']]),
    tt3: series('tt3', [[1, 1], [1, 2]]),
    tt4: null,
  };
  for (const mode of ['episode', 'show']) {
    let calls = 0;
    const { options } = fixture({
      fetchMetaFn: async (_, id) => metas[id],
      getShowSettingsMapFn: async () => new Map([['tt2', { enabledSeasons: [1] }]]),
      getUserSettingsFn: async () => ({ randomizationMode: mode }),
      rngInt: max => {
        assert.equal(max, calls++ === 0 ? (mode === 'show' ? 2 : 3) : 2);
        return calls === 1 ? 1 : 0;
      },
    });
    const result = await pickSmartRandomEpisode('u', Object.keys(metas).map(id => ({ id })), null, options);
    assert.equal(result.episodeId, 'tt3:1:1');
  }
});
