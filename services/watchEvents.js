const { CINEMETA_URL } = require('../config');
const { normalizeEpisode, getEpisodeReleaseTime } = require('../utils/episode');
const { withTimeout } = require('../utils/deadline');
const EPISODE_ID = /^tt\d+:(0|[1-9]\d*):[1-9]\d*$/;

function parseLibraryEvent(id, extra) {
  if (!/^tt\d+$/.test(id) && !EPISODE_ID.test(id)) return null;
  const args = new URLSearchParams(extra);
  const action = args.get('action');
  if (args.getAll('action').length !== 1 || !['watched', 'unwatched'].includes(action) || args.getAll('videoId').length > 1) return null;
  const showId = id.split(':')[0];
  const isEpisode = EPISODE_ID.test(id);
  let episodeIds = null;
  if (args.has('videoId')) {
    const ids = args.get('videoId').split(',');
    if (ids.length > 100 || ids.some(value => !EPISODE_ID.test(value) || value.split(':')[0] !== showId || (isEpisode && value !== id))) return null;
    episodeIds = [...new Set(ids)];
  } else if (isEpisode) episodeIds = [id];
  return { action, showId, episodeIds, wholeShow: episodeIds === null };
}

// A whole-series mark snapshots known aired episodes; future releases remain eligible later.
async function loadWholeShowEpisodes(showId, { fetchFn = global.fetch || require('node-fetch'), timeoutMs = 3000, now = new Date() } = {}) {
  const controller = new AbortController();
  try {
    return await withTimeout(async () => {
      const response = await fetchFn(`${CINEMETA_URL}/meta/series/${showId}.json`, { signal: controller.signal });
      if (!response.ok) throw new Error('Episode metadata unavailable');
      const meta = await response.json();
      if (meta?.meta?.id !== showId || !Array.isArray(meta.meta.videos)) throw new Error('Invalid episode metadata');
      const ids = meta.meta.videos.flatMap(video => {
        const { id } = normalizeEpisode(meta, video);
        const release = getEpisodeReleaseTime(video);
        return EPISODE_ID.test(id) && id.split(':')[0] === showId &&
          (release === undefined || release <= now.getTime()) ? [id] : [];
      });
      if (!ids.length) throw new Error('No episodes available');
      return [...new Set(ids)].slice(-10000);
    }, timeoutMs);
  } finally { controller.abort(); }
}

module.exports = { EPISODE_ID, parseLibraryEvent, loadWholeShowEpisodes };
