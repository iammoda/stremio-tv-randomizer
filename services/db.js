const { MongoClient } = require('mongodb');
const {
  MONGODB_URI,
  MONGODB_DB,
  RANDOMIZATION_MODES,
  DEFAULT_RANDOMIZATION_MODE,
} = require('../config');

let mongoClient;
let mongoDb;
let mongoClientPromise;
let indexesPromise;

/**
 * Extract database name from MongoDB URI
 */
function getDbNameFromUri(uri) {
  try {
    const parsed = new URL(uri);
    if (!parsed.pathname || parsed.pathname === '/') return null;
    return parsed.pathname.replace('/', '') || null;
  } catch (e) {
    return null;
  }
}

/**
 * Get MongoDB database connection (singleton)
 */
async function getDb() {
  if (!MONGODB_URI) {
    throw new Error('Missing MONGODB_URI');
  }
  if (mongoDb) return mongoDb;
  if (!mongoClient) {
    mongoClient = new MongoClient(MONGODB_URI, {
      serverSelectionTimeoutMS: 10000,
      tls: true,
    });
  }
  if (!mongoClientPromise) {
    mongoClientPromise = mongoClient.connect();
  }
  await mongoClientPromise;
  const dbName = MONGODB_DB || getDbNameFromUri(MONGODB_URI);
  if (!dbName) {
    console.warn('No database name set in MONGODB_URI or MONGODB_DB');
  }
  mongoDb = mongoClient.db(dbName || undefined);
  await ensureIndexes();
  return mongoDb;
}

/**
 * Ensure required MongoDB indexes exist
 */
async function ensureIndexes() {
  if (!mongoDb) return;
  if (!indexesPromise) {
    indexesPromise = Promise.all([
      mongoDb.collection('showEpisodeStats').createIndex({ showId: 1 }, { unique: true }),
      mongoDb.collection('userSettings').createIndex({ userId: 1 }, { unique: true }),
    ])
      .catch((error) => {
        indexesPromise = null;
        throw error;
      });
  }
  await indexesPromise;
}

/**
 * Extract user ID from request
 */
function getUserId(req) {
  const value = req.query.user || req.query.uid || req.headers['x-user-id'];
  return typeof value === 'string' && value.trim().length <= 200 ? value.trim() || null : null;
}

/**
 * Randomization preference shared by devices using the same user key
 */
async function getUserSettings(userId) {
  const db = userId ? await getDb() : null;
  const settings = db
    ? await db.collection('userSettings').findOne({ userId })
    : null;
  return {
    randomizationMode: RANDOMIZATION_MODES.includes(settings?.randomizationMode)
      ? settings.randomizationMode
      : DEFAULT_RANDOMIZATION_MODE,
  };
}

async function updateUserSettings(userId, { randomizationMode }) {
  if (!userId) return;
  const db = await getDb();
  await db.collection('userSettings').updateOne(
    { userId },
    {
      $set: { randomizationMode, updatedAt: new Date() },
      $setOnInsert: { userId, createdAt: new Date() },
    },
    { upsert: true },
  );
}

// ===================
// SHOWS OPERATIONS
// ===================

/**
 * Get all shows for a user
 */
async function getUserShows(userId) {
  if (!userId) return [];
  const db = await getDb();
  const rows = await db
    .collection('shows')
    .find({ userId })
    .sort({ createdAt: -1 })
    .project({ _id: 0, showId: 1, name: 1, poster: 1, background: 1 })
    .toArray();
  return rows.map((row) => ({
    id: row.showId,
    name: row.name,
    poster: row.poster,
    background: row.background,
  }));
}

/**
 * Get count of shows for a user
 */
async function getShowCount(userId) {
  if (!userId) return 0;
  const db = await getDb();
  return db.collection('shows').countDocuments({ userId });
}

/**
 * Check if user has a specific show
 */
async function hasShow(userId, showId) {
  if (!userId) return false;
  const db = await getDb();
  const existing = await db
    .collection('shows')
    .findOne({ userId, showId }, { projection: { _id: 1 } });
  return Boolean(existing);
}

/**
 * Insert a new show for a user
 */
async function insertShow(userId, show) {
  if (!userId) return;
  const db = await getDb();
  await db.collection('shows').insertOne({
    userId,
    showId: show.id,
    name: show.name,
    poster: show.poster,
    background: show.background,
    createdAt: new Date(),
  });
}

/**
 * Delete a show for a user
 */
async function deleteShow(userId, showId) {
  if (!userId) return;
  const db = await getDb();
  await db.collection('shows').deleteOne({ userId, showId });
}

// ===================
// SHOW SETTINGS OPERATIONS
// ===================

/**
 * Get settings for a specific show
 */
async function getShowSettings(userId, showId) {
  if (!userId || !showId) return null;
  const db = await getDb();
  return db.collection('showSettings').findOne({ userId, showId });
}

/**
 * Get settings for multiple shows as a map keyed by showId
 */
async function getShowSettingsMap(userId, showIds) {
  if (!userId || !Array.isArray(showIds) || showIds.length === 0) {
    return new Map();
  }

  const db = await getDb();
  const rows = await db
    .collection('showSettings')
    .find({ userId, showId: { $in: showIds } })
    .project({ _id: 0, showId: 1, enabledSeasons: 1 })
    .toArray();

  return new Map(
    rows.map((row) => [
      row.showId,
      {
        showId: row.showId,
        enabledSeasons: Array.isArray(row.enabledSeasons)
          ? row.enabledSeasons
          : [],
      },
    ]),
  );
}

/**
 * Update settings for a specific show
 */
async function updateShowSettings(userId, showId, settings) {
  if (!userId || !showId) return;
  const db = await getDb();
  
  await db.collection('showSettings').updateOne(
    { userId, showId },
    {
      $set: {
        userId,
        showId,
        enabledSeasons: settings.enabledSeasons || [],
        updatedAt: new Date(),
      },
      $setOnInsert: {
        createdAt: new Date(),
      },
    },
    { upsert: true }
  );
}

/**
 * Delete settings for a specific show
 */
async function deleteShowSettings(userId, showId) {
  if (!userId || !showId) return;
  const db = await getDb();
  await db.collection('showSettings').deleteOne({ userId, showId });
}

/**
 * Get settings for all shows a user has
 */
async function getAllShowSettings(userId) {
  if (!userId) return [];
  const db = await getDb();
  return db.collection('showSettings').find({ userId }).toArray();
}

/**
 * Get cached episode stats for a show
 */
async function getShowEpisodeStats(showId) {
  if (!showId) return null;
  const db = await getDb();
  return db.collection('showEpisodeStats').findOne(
    { showId },
    { projection: { _id: 0 } },
  );
}

/**
 * Get cached episode stats for multiple shows as a map keyed by showId
 */
async function getShowEpisodeStatsMap(showIds) {
  if (!Array.isArray(showIds) || showIds.length === 0) {
    return new Map();
  }

  const db = await getDb();
  const rows = await db
    .collection('showEpisodeStats')
    .find({ showId: { $in: showIds } })
    .project({ _id: 0 })
    .toArray();

  return new Map(rows.map((row) => [row.showId, row]));
}

/**
 * Upsert cached episode stats for a show
 */
async function upsertShowEpisodeStats(showId, stats) {
  if (!showId || !stats) return null;
  const db = await getDb();

  const payload = {
    showId,
    seasonCounts: stats.seasonCounts || {},
    availableSeasons: stats.availableSeasons || [],
    totalEpisodes: Number.isFinite(stats.totalEpisodes) ? stats.totalEpisodes : 0,
    eligibilityVersion: stats.eligibilityVersion,
    nextReleaseAt: stats.nextReleaseAt || null,
    updatedAt: stats.updatedAt || new Date(),
  };

  await db.collection('showEpisodeStats').updateOne(
    { showId },
    {
      $set: payload,
      $setOnInsert: {
        createdAt: new Date(),
      },
    },
    { upsert: true },
  );

  return payload;
}

const WATCH_RETENTION_MS = 30 * 86400000;
let trackingIndexesPromise;

async function getTrackingCollection() {
  return (await getDb()).collection('watchTrackingV2');
}

async function getTrackingSettings(userId) {
  if (!userId) return { watchMode: 'off', epoch: 0, lastPlayback: null, filterStatus: null };
  const collection = await getTrackingCollection();
  const settings = await collection.findOne({ _id: userId }, {
    maxTimeMS: 500,
    projection: { recent: 0 },
  });
  const active = settings?.expiresAt > new Date();
  return {
    watchMode: active && ['verify', 'avoid'].includes(settings?.watchMode) ? settings.watchMode : 'off',
    epoch: settings?.epoch || 0,
    historyRevision: settings?.historyRevision || 0,
    lastPlayback: active ? settings?.lastPlayback || null : null,
    filterStatus: active ? settings?.filterStatus || null : null,
    lastLibrary: active ? settings?.lastLibrary || null : null,
  };
}

async function setTrackingMode(userId, watchMode, expectedEpoch) {
  if (!userId) throw new Error('Missing user key');
  if (!['off', 'verify', 'avoid'].includes(watchMode)) throw new Error('Invalid watch mode');
  if (watchMode !== 'off' && (!Number.isSafeInteger(expectedEpoch) || expectedEpoch < 0)) return false;
  const collection = await getTrackingCollection();
  // Tracking maintenance cannot prevent ordinary addon requests from using getDb().
  if (watchMode !== 'off' && !trackingIndexesPromise) {
    trackingIndexesPromise = collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
      .catch(error => { trackingIndexesPromise = null; throw error; });
  }
  if (watchMode !== 'off') await trackingIndexesPromise;
  const now = new Date();
  const update = {
    $set: { watchMode, expiresAt: new Date(now.getTime() + WATCH_RETENTION_MS) },
    $inc: { epoch: 1 },
    $unset: { lastPlayback: '', lastLibrary: '', filterStatus: '' },
  };
  if (watchMode === 'off') update.$set.recent = [];
  const filter = { _id: userId };
  if (watchMode !== 'off') {
    if (expectedEpoch === 0) filter.$or = [{ epoch: 0 }, { epoch: { $exists: false } }];
    else filter.epoch = expectedEpoch;
  }
  try {
    const result = await collection.updateOne(filter, update, {
      upsert: watchMode === 'off' || expectedEpoch === 0, maxTimeMS: 1000,
    });
    return result.matchedCount > 0 || result.upsertedCount > 0;
  } catch (error) {
    if (error.code === 11000) return false; // An opt-out or another settings save won the race.
    throw error;
  }
}

async function savePlayback(userId, event, epoch) {
  if (!userId) return false;
  const collection = await getTrackingCollection();
  const now = new Date();
  const recent = {
    $filter: {
      input: { $ifNull: ['$recent', []] }, as: 'watch',
      cond: { $and: [
        { $gt: ['$$watch.watchedAt', new Date(now.getTime() - WATCH_RETENTION_MS)] },
        ...(event.completed ? [{ $ne: ['$$watch.episodeId', event.episodeId] }] : []),
      ] },
    },
  };
  // One atomic write guards both history and diagnostics against opt-out and stale events.
  const result = await collection.updateOne(
    { _id: userId, epoch, watchMode: { $in: ['verify', 'avoid'] }, expiresAt: { $gt: now } },
    [{ $set: {
      lastPlayback: { $literal: { ...event, receivedAt: now } },
      historyRevision: { $add: [{ $ifNull: ['$historyRevision', 0] }, event.completed ? 1 : 0] },
      expiresAt: new Date(now.getTime() + WATCH_RETENTION_MS),
      recent: event.completed
        ? { $slice: [{ $concatArrays: [recent, [{ episodeId: event.episodeId, watchedAt: now }]] }, -10000] }
        : recent,
    } }],
    { maxTimeMS: 1000 },
  );
  return result.matchedCount > 0;
}

async function saveLibraryEvent(userId, event, epoch, expectedRevision) {
  if (!userId) return false;
  const collection = await getTrackingCollection();
  const now = new Date();
  const episodeIds = event.episodeIds || [];
  const filter = { _id: userId, epoch, watchMode: { $in: ['verify', 'avoid'] }, expiresAt: { $gt: now } };
  if (event.wholeShow && event.action === 'watched') {
    // Metadata expansion must not overwrite a newer watched/unwatched report.
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return false;
    if (expectedRevision === 0) filter.$or = [{ historyRevision: 0 }, { historyRevision: { $exists: false } }];
    else filter.historyRevision = expectedRevision;
  }
  const recent = {
    $filter: {
      input: { $ifNull: ['$recent', []] }, as: 'watch',
      cond: { $and: [
        { $gt: ['$$watch.watchedAt', new Date(now.getTime() - WATCH_RETENTION_MS)] },
        event.wholeShow && event.action === 'unwatched'
          ? { $ne: [{ $arrayElemAt: [{ $split: ['$$watch.episodeId', ':'] }, 0] }, event.showId] }
          : { $not: [{ $in: ['$$watch.episodeId', episodeIds] }] },
      ] },
    },
  };
  const result = await collection.updateOne(
    filter,
    [{ $set: {
      historyRevision: { $add: [{ $ifNull: ['$historyRevision', 0] }, 1] },
      recent: event.action === 'watched'
        ? { $slice: [{ $concatArrays: [recent, episodeIds.map(episodeId => ({ episodeId, watchedAt: now }))] }, -10000] }
        : recent,
      lastLibrary: { $literal: {
        showId: event.showId, action: event.action, wholeShow: event.wholeShow,
        episodeCount: episodeIds.length, episodeId: episodeIds.length === 1 ? episodeIds[0] : null, receivedAt: now,
      } },
      filterStatus: null,
      expiresAt: new Date(now.getTime() + WATCH_RETENTION_MS),
    } }],
    { maxTimeMS: 1000 },
  );
  return result.matchedCount > 0;
}

async function recordLibraryError(userId, event, epoch, revision) {
  const collection = await getTrackingCollection();
  // Late errors must not replace newer activity or survive opt-out.
  const version = revision === 0
    ? { $or: [{ historyRevision: 0 }, { historyRevision: { $exists: false } }] }
    : { historyRevision: revision };
  await collection.updateOne(
    { _id: userId, epoch, ...version, watchMode: { $in: ['verify', 'avoid'] }, expiresAt: { $gt: new Date() } },
    { $set: { lastLibrary: { showId: event.showId, action: event.action,
      error: event.action === 'unwatched'
        ? 'Could not save this mark. To retry unwatched, mark it watched, then unwatched again.'
        : 'Could not save this mark. To retry watched, mark it unwatched, then watched again.', receivedAt: new Date() } } },
    { maxTimeMS: 250 },
  );
}

async function getRecentWatches(userId, since, epoch) {
  if (!userId) return [];
  const collection = await getTrackingCollection();
  const settings = await collection.findOne(
    { _id: userId, epoch, watchMode: 'avoid', expiresAt: { $gt: new Date() } },
    { projection: { recent: 1 }, maxTimeMS: 500 },
  );
  return (settings?.recent || []).filter(watch => watch.watchedAt > since);
}

async function setFilterStatus(userId, message, epoch) {
  if (!userId) return;
  const collection = await getTrackingCollection();
  await collection.updateOne(
    { _id: userId, epoch, watchMode: 'avoid', expiresAt: { $gt: new Date() } },
    { $set: { filterStatus: message } },
    { maxTimeMS: 250 },
  );
}

module.exports = {
  getDb,
  getTrackingSettings,
  setTrackingMode,
  savePlayback,
  saveLibraryEvent,
  recordLibraryError,
  getRecentWatches,
  setFilterStatus,
  getUserId,
  ensureIndexes,
  getUserSettings,
  updateUserSettings,
  // Shows
  getUserShows,
  getShowCount,
  hasShow,
  insertShow,
  deleteShow,
  // Show settings
  getShowSettings,
  getShowSettingsMap,
  updateShowSettings,
  deleteShowSettings,
  getAllShowSettings,
  // Show episode stats
  getShowEpisodeStats,
  getShowEpisodeStatsMap,
  upsertShowEpisodeStats,
};
