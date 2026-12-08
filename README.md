# Stremio TV Randomizer Addon

A Stremio addon that lets you add your favorite TV shows and automatically play random episodes from your collection.

## Features

- **Add TV Shows**: Search and add TV shows to your personal collection
- **Random Episode Playback**: Click "Random Episode" to instantly play a random episode from any show in your list
- **Selection Modes**: Give every episode equal odds (default), or give every eligible show equal odds
- **Optional Recent-Repeat Avoidance**: Verify playback tracking before avoiding qualifying episodes from the last 30 days
- **Episode Eligibility**: Exclude known future air dates and respect your selected seasons
- **Auto-Play Support**: Episodes can continue automatically when finished (via Torrentio/GDrive)
- **Persistent Storage**: Your show list is saved locally and persists between sessions
- **Dark/Light Mode**: Toggle between dark and light themes
- **Search & Filter**: Search through your added shows
- **Pagination**: Shows are displayed in groups of 4 with "Show More" and "Show All" options
- **150 Show Limit**: Maximum of 150 shows can be added (configurable)

## Optional recent-repeat avoidance

The default is **Off**. In **My Shows → Recently watched episodes**:

1. Choose **Verify tracking**, then install **Watch Tracking** using the companion link. Stremio asks for permission to share playback activity. The existing randomizer installation stays in place.
2. Play a show from your collection, stop playback, then refresh tracking status. Confirm the canonical episode and progress match what you played. Verify mode records qualifying reports while keeping ordinary random picks.
3. Once reporting works on your client, choose **Avoid recent repeats**. A valid `stop` report at 90% or later, or a manual **Mark as watched** event, qualifies that episode for a 30-day cooldown. **Mark as unwatched** removes the cooldown. This progress signal can also reflect seeking; it does not prove every minute was watched.

Season filters and air-date eligibility apply first. Both probability modes use the remaining eligible episodes. If the entire eligible pool was watched recently, repeats are allowed and the status explains why. If some episode data is unavailable, any available eligible unwatched choices retain their watched exclusions and the chosen weighting mode within that available pool. A history outage, or incomplete metadata with no available unwatched choice, falls back to ordinary selection; metadata collection and its recovery have bounded deadlines, with a retry message if no episode can be loaded.

The companion receives IMDb series playback and manual watched/unwatched events; the service saves only valid reports for shows in your collection while tracking is enabled. The same user key shares preferences and history across devices, so keep the key private. Tracking is isolated from legacy history. Opening metadata or requesting subtitles never marks an episode as watched. Earlier playback history is not imported or replayed.

Companion **1.1.0** adds manual episode and season marks. Existing installations need an upgrade or a reinstall of **Watch Tracking** using the same user-key URL; keep the base randomizer installed. This adds library watch-activity sharing, which may use the consent already given for playback tracking. Mark an episode unwatched and then watched again after upgrading; earlier marks are not replayed. Refresh tracking status to see the latest manual mark separately from playback progress.

Episode-level randomizer results are treated as single episodes. A whole-series watched event snapshots known aired episodes (including specials), using a bounded metadata request; future episodes are not included. A whole-series unwatched event clears that show's history without requiring metadata. If metadata fails or newer watch activity arrives during the snapshot, the whole-series watched update is rejected; refresh status, then mark it unwatched and watched again to retry. Adding/removing a show in Stremio's library does not change **My Shows**.

Choosing **Off** stops saving reports and filtering, clears recorded history and diagnostics, and rejects reports or enable requests from an older settings version. Remove the companion in Stremio to stop sending events. Tracking returns to Off after 30 days without valid playback or manual watch activity; expired records are scheduled for database removal. At most 10,000 recent episode entries are kept per key.

Client support and consent are required. If Verify tracking receives no reports, keep repeat avoidance off until that client is checked. Real playback, consent denial, canonical episode handoff, and external-player behavior still require validation in the intended Stremio clients before rollout.

Run `npm test` for the regression suite. The database integration test is skipped by default; set `TRACKING_TEST_MONGO_URI` to an explicitly disposable local MongoDB URI (`mongodb://127.0.0.1:...`) to run it. It creates and deletes a uniquely named test database and never uses the application's configured account.

## Installation

### Prerequisites

- Node.js 14+ 
- npm or pnpm
- Stremio desktop app (macOS, Windows, or Linux)

### Setup

1. Clone or download this repository
2. Install dependencies:
   ```bash
   npm install
   ```

3. Start the addon server:
   ```bash
   npm start
   ```

4. The addon will run at `http://localhost:7001/`

5. In Stremio:
   - Go to **Addons**
   - Click **"Install from URL"**
   - Open `http://localhost:7001/` and copy the generated install URL
   - Click **Install**

### Accessing the Settings Page

Open your browser and navigate to:
```
http://localhost:7001/myshows
```

Here you can:
- Search for TV shows and add them to your list
- Remove shows from your collection
- Toggle dark/light mode
- Search/filter through your added shows
- Clear all shows
- Choose how "Random All Shows" balances your collection

### Selection modes and season filters

In `/myshows?user=YOUR_KEY`, use **Random All Shows → Selection mode**:

- **Equal chance per episode** (default): each eligible episode has the same odds, so longer shows appear more often.
- **Equal chance per show**: choose equally among shows with eligible episodes, then choose an episode within that show.

The choice saves automatically in MongoDB and applies to every device using the same user key. Clicking a specific show's random item always chooses within that show.

Episodes with a known future `released` or `firstAired` date are excluded. Missing or invalid dates remain eligible. Season settings show eligible counts, including zero-count upcoming seasons. An empty season setting still means all seasons; an explicit selection that matches no eligible episodes is never widened to other seasons. Stremio shows a "No eligible episodes" message when a selection has no result.

Episode counts refresh after 24 hours or when the next known episode air date arrives, including for shows cached with zero episodes. Old cached counts are rebuilt automatically when first used after this update.

## Usage

1. **Install**: Open `http://localhost:7001/` and install the addon using the generated URL.

2. **Find Random Episode**: In Stremio's **Discover** section, find the "Find Random Episode" catalog

3. **Play Random Episode**: Click the "🎲 Random Episode" item at the top of the catalog to play a random episode from any show in your list

4. **Select Specific Show**: Click any show in the catalog to see its episodes and select one manually

## How It Works

- **Metadata**: Uses TVmaze API for show search and Cinemeta for episode information
- **Streaming**: Delegates to other addons (Torrentio, GDrive, etc.) for actual video streams
- **Storage**: Show list is stored in MongoDB per **User Key**
- **CORS**: Enabled for cross-origin requests

## Project Structure

```
stremio-tv-randomizer/
├── addon.js           # Main addon server and logic
├── package.json       # Node.js dependencies
└── public/
    ├── index.html     # Install page
    ├── myshows.html   # Settings web interface
    └── styles.css     # Styles for settings page
```

## Configuration

### Changing the Port

```bash
PORT=8080 npm start
```

### Changing the Show Limit

Edit `addon.js` and change:
```javascript
const MAX_SHOWS = 150;
```

## Deployment (Vercel + MongoDB)

1. Create a MongoDB database (MongoDB Atlas recommended).
2. In Vercel, set the `MONGODB_URI` environment variable.
3. Deploy the repo to Vercel.
4. Open `/` on your Vercel URL to generate the install URL.

The install page generates a key and builds the `manifest.json?user=KEY` URL so the same key shares the same show list across devices.

## Technologies Used

- **Node.js** - Runtime environment
- **Express.js** - Web server framework
- **TVmaze API** - TV show search
- **Cinemeta** - TV show metadata and episode information

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/manifest.json` | GET | Addon manifest |
| `/catalog/:type/:id.json` | GET | Catalog of shows |
| `/meta/:type/:id.json` | GET | Show/episode metadata |
| `/stream/:type/:id.json` | GET | Stream URLs |
| `/api/shows` | GET/POST | Manage show list |
| `/api/settings?user=KEY` | GET/PUT | Read or save `randomizationMode`: `episode` or `show` |
| `/api/search` | GET | Search TV shows |
| `/myshows` | GET | Settings web interface |
| `/` | GET | Install page |

## Troubleshooting

### "No addons were requested for this meta!"
- Ensure Torrentio or another streaming addon is installed
- Make sure the addon server is running
- Try reinstalling the addon in Stremio

### Addon not appearing in Stremio
- Check that the server is running: `curl http://localhost:7001/manifest.json`
- Verify the correct URL: `http://localhost:7001/manifest.json`
- Restart Stremio completely (Cmd+Q)

### Shows not loading
- Check internet connection (required for TVmaze/Cinemeta APIs)
- Verify TVmaze/Cinemeta APIs are accessible

## Limitations

- Local storage only (no cloud sync between devices)
- Maximum 150 shows (configurable)
- Requires other addons for actual video streaming (Torrentio, GDrive, etc.)
- Server must be running to use the addon

## License

MIT License - Feel free to modify and distribute.

## Acknowledgments

- [Stremio](https://www.strem.io/) - For the addon platform
- [TVmaze](https://www.tvmaze.com/) - For show data
- [Cinemeta](https://cinemeta.strem.io/) - For metadata
