const express = require('express');
const { manifest } = require('../config');
const { withTimeout } = require('../utils/deadline');
const { getUserId, getUserShows, hasShow } = require('../services/db');
const { fetchMeta } = require('../services/cinemeta');
const { pickSmartRandomEpisode } = require('../services/randomizer');
const { resolveEpisodeDescription } = require('../services/history');
const { parseEpisodeId, findEpisodeVideo, buildEpisodeMeta } = require('../utils/episode');
const { asyncHandler } = require('../middleware/errorHandler');
const { stremioLimiter } = require('../middleware/rateLimiter');

const router = express.Router();

async function pickRandom(userId, shows, showId = null) {
  let settings = { watchMode: 'off' };
  try {
    settings = await withTimeout(() => require('../services/db').getTrackingSettings(userId), 500);
  } catch (error) {
    console.warn('Watch settings unavailable; ordinary selection used');
  }
  return pickSmartRandomEpisode(userId, shows, showId, { watchMode: settings.watchMode, watchEpoch: settings.epoch });
}

// Apply rate limiting to Stremio routes
router.use(stremioLimiter);

function noEligibleEpisodes(id, notice) {
  return {
    meta: {
      id,
      type: 'series',
      name: notice ? 'Episode data unavailable' : 'No eligible episodes',
      description: notice || 'No episodes are available for this selection. Check your season filters in the add-on settings, or try again later. Episodes with a future air date are excluded.',
      videos: [],
    },
  };
}

/**
 * Addon manifest
 */
router.get('/manifest.json', (req, res) => {
  res.set('Content-Type', 'application/json');
  res.json(manifest);
});

/**
 * Catalog handler
 */
router.get('/catalog/:type/:id.json', asyncHandler(async (req, res) => {
  const { type, id } = req.params;
  const userId = getUserId(req);

  console.log('Catalog request:', type, id);

  if (id === 'random-episode') {
    const items = [];
    const userShows = await getUserShows(userId);

    if (userShows.length > 0) {
      items.push({
        id: 'random-episode-action',
        type: 'series',
        name: '🎲 Random All Shows',
        poster: 'https://i.redd.it/e2wriei591m51.jpg',
        description:
          'Click to play a random episode from any show in your list',
        behaviorHints: {
          bingeGroup: 'random-episode',
          featured: true,
        },
      });
    }

    items.push(
      ...userShows.map((show) => ({
        id: `random-episode-show:${show.id}`,
        type: 'series',
        name: `🎲 Random ${show.name}`,
        poster: show.poster,
        background: show.background,
      })),
    );

    return res.json({ metas: items });
  }

  res.json({ metas: [] });
}));

/**
 * Meta handler - the core logic for random episode selection
 * 
 * KEY FIX FOR METADATA MISMATCH:
 * When handling random-episode-action or random-episode-show:*, we:
 * 1. Pick a random episode
 * 2. Return metadata with the CANONICAL episode ID (e.g., tt0944947:1:5)
 * 3. This ensures subsequent requests use the stable episode ID
 * 4. Return metadata with the canonical episode ID
 */
router.get('/meta/:type/:id.json', asyncHandler(async (req, res) => {
  const { type, id } = req.params;
  const userId = getUserId(req);

  console.log('Meta request:', type, id);

  // Handle direct episode ID requests (e.g., tt0944947:1:5)
  const episodeInfo = parseEpisodeId(id);
  if (episodeInfo) {
    const meta = await fetchMeta('series', episodeInfo.showId);
    if (meta && meta.meta) {
      const video = findEpisodeVideo(
        meta,
        episodeInfo.season,
        episodeInfo.episode,
      );
      const description = await resolveEpisodeDescription(
        meta,
        video,
        episodeInfo.season,
        episodeInfo.episode,
      );
      return res.json(buildEpisodeMeta(
        meta,
        id,
        episodeInfo.season,
        episodeInfo.episode,
        video,
        description,
      ));
    }
  }

  // Handle "Random All Shows" action
  if (id === 'random-episode-action') {
    const userShows = await getUserShows(userId);
    const payload = await pickRandom(userId, userShows);
    
    if (!payload || payload.unavailable) {
      return res.json(noEligibleEpisodes(id, payload?.notice));
    }

    const description = await resolveEpisodeDescription(
      payload.seriesMeta,
      payload.video,
      payload.season,
      payload.episode,
    );

    // KEY FIX: Return the canonical episode ID, not 'random-episode-action'
    // This ensures Stremio caches the correct metadata
    return res.json(buildEpisodeMeta(
      payload.seriesMeta,
      payload.episodeId,  // e.g., "tt0944947:1:5" - stable ID
      payload.season,
      payload.episode,
      payload.video,
      description,
    ));
  }

  // Handle "Random [Show Name]" action
  if (id.startsWith('random-episode-show:')) {
    const showId = id.replace('random-episode-show:', '').trim();
    if (!showId) {
      return res.json({ meta: null });
    }

    const userShows = await getUserShows(userId);
    const payload = await pickRandom(userId, userShows, showId);

    if (!payload || payload.unavailable) {
      return res.json(noEligibleEpisodes(id, payload?.notice));
    }

    const description = await resolveEpisodeDescription(
      payload.seriesMeta,
      payload.video,
      payload.season,
      payload.episode,
    );

    // KEY FIX: Return the canonical episode ID
    return res.json(buildEpisodeMeta(
      payload.seriesMeta,
      payload.episodeId,  // Stable episode ID
      payload.season,
      payload.episode,
      payload.video,
      description,
    ));
  }

  // Handle regular series metadata requests
  const userShow = userId ? await hasShow(userId, id) : false;
  if (userShow) {
    const meta = await fetchMeta('series', id);
    if (meta) return res.json(meta);
  }

  const meta = await fetchMeta(type, id);
  res.json(meta || { meta: null });
}));

/**
 * Stream handler
 * We don't provide streams - we rely on other addons (Torrentio, etc.)
 */
router.get('/stream/:type/:id.json', asyncHandler(async (req, res) => {
  console.log('Stream request:', req.params.type, req.params.id);
  
  // We don't provide streams, but returning empty array allows other addons to handle it
  res.json({ streams: [] });
}));

module.exports = router;
