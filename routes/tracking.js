const express = require('express');
const db = require('../services/db');
const { createLimiter } = require('../middleware/rateLimiter');
const router = express.Router();
const { withTimeout } = require('../utils/deadline');
const { EPISODE_ID, parseLibraryEvent, loadWholeShowEpisodes } = require('../services/watchEvents');

function parsePlayback(id, extra) {
  if (!EPISODE_ID.test(id)) return null;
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
  id: 'org.tvrandomizer.tracking', version: '1.1.0',
  name: 'TV Randomizer Watch Tracking',
  description: 'Shares playback and manual watched changes with your randomizer to avoid recent repeats. Enable tracking in My Shows.',
  types: ['series'], catalogs: [],
  resources: ['player', 'library'].map(name => ({ name, types: ['series'], idPrefixes: ['tt'] })),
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
async function reportLibraryFailure({ userId, event, settings, receivedAt }, refresh = false) {
  try {
    let revision = settings.historyRevision;
    if (refresh) {
      const current = await withTimeout(() => db.getTrackingSettings(userId), 500);
      // Preserve a newer manual report. A newer playback completion can instead
      // explain why this whole-series mark was rejected, without changing history.
      if (current.epoch !== settings.epoch || new Date(current.lastLibrary?.receivedAt) > receivedAt) return;
      revision = current.historyRevision;
    }
    await withTimeout(() => db.recordLibraryError(userId, event, settings.epoch, revision), 500);
  } catch (error) { /* Diagnostics cannot prevent a failure response. */ }
}

router.get('/library/:type/:id/:extra.json', async (req, res) => {
  let context;
  const receivedAt = new Date();
  try {
    const userId = db.getUserId(req);
    const event = parseLibraryEvent(req.params.id, req.params.extra);
    if (!userId || req.params.type !== 'series' || !event) return res.json({ success: false });
    const settings = await db.getTrackingSettings(userId);
    if (settings.watchMode === 'off' || !await db.hasShow(userId, event.showId)) return res.json({ success: false });
    context = { userId, event, settings, receivedAt };
    if (event.wholeShow && event.action === 'watched') event.episodeIds = await loadWholeShowEpisodes(event.showId);
    const saved = await db.saveLibraryEvent(userId, event, settings.epoch, settings.historyRevision);
    if (!saved && event.wholeShow && event.action === 'watched') await reportLibraryFailure(context, true);
    res.json({ success: saved });
  } catch (error) {
    console.warn('Manual watch tracking unavailable');
    if (context) await reportLibraryFailure(context);
    res.json({ success: false });
  }
});
module.exports = { router, parsePlayback };
