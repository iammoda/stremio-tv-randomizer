const express = require('express');
const db = require('../services/db');
const { createLimiter } = require('../middleware/rateLimiter');
const router = express.Router();

function parsePlayback(id, extra) {
  if (!/^tt\d+:(0|[1-9]\d*):[1-9]\d*$/.test(id)) return null;
  const args = new URLSearchParams(extra);
  const action = args.get('action');
  const currentTime = Number(args.get('currentTime'));
  const duration = Number(args.get('duration'));
  if (!['start', 'pause', 'stop'].includes(action) ||
      !args.get('currentTime') || !args.get('duration') ||
      !Number.isFinite(currentTime) || !Number.isFinite(duration) ||
      currentTime < 0 || duration <= 0 || currentTime > duration) return null;
  return { episodeId: id, action, currentTime, duration,
    completed: action === 'stop' && currentTime / duration >= 0.9 };
}

router.use(createLimiter({ max: 200, message: 'Too many tracking requests' }));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.get('/manifest.json', (req, res) => res.json({
  id: 'org.tvrandomizer.tracking', version: '1.0.0',
  name: 'TV Randomizer Watch Tracking',
  description: 'Shares playback progress with your randomizer to avoid recent repeats. Enable tracking in My Shows.',
  types: ['series'], catalogs: [],
  resources: [{ name: 'player', types: ['series'], idPrefixes: ['tt'] }],
}));
router.get('/player/:type/:id/:extra.json', async (req, res) => {
  try {
    const userId = db.getUserId(req);
    const event = parsePlayback(req.params.id, req.params.extra);
    if (!userId || req.params.type !== 'series' || !event) return res.json({ success: false });
    const settings = await db.getTrackingSettings(userId);
    if (settings.watchMode === 'off') return res.json({ success: false });
    if (!await db.hasShow(userId, event.episodeId.split(':')[0])) return res.json({ success: false });
    const saved = await db.savePlayback(userId, event, settings.epoch);
    res.json({ success: saved });
  } catch (error) {
    console.warn('Playback tracking unavailable');
    res.json({ success: false });
  }
});
module.exports = { router, parsePlayback };
