# BZU Live — Poster Studio

A self-hosted poster maker for **Bahauddin Zakariya University, Multan**. It fetches the latest BZU news automatically, lets you edit the stories and crop their pictures, and turns them into ready-to-post Urdu or English posters for sharing anywhere.

The public news website has been removed. The app now opens straight into the poster tool. No framework, no database server and no build step — just Node.js 18+ and JSON files.

## Run it

```bash
git clone https://github.com/AwaisGardezi/bzu-live.git
cd bzu-live
node server.js
```

- Poster Studio: <http://localhost:5173>
- Start page: <http://localhost:5173/start.html> — or open `public/start.html` directly. It checks whether the server is running, links to the studio, and compares this copy with the latest commit on GitHub, showing the `git pull` and restart steps when an update exists. Add it to your phone's home screen to open it like an app: it ships an icon set (including the iOS `apple-touch-icon` and splash screens) and keeps working offline, while the studio itself needs the server.
- Default password: `bzulive2026` — change it in **Settings** immediately.

On Windows, double-click `START.bat`. It stops any older copy first, checks for Node.js, creates the data folders, finds Edge or Chrome for PNG rendering, and opens Poster Studio.

Override the port or the initial password with environment variables:

```bash
PORT=8080 ADMIN_PASSWORD="your-password" node server.js
```

## What is inside

| Section | Purpose |
|---|---|
| **Quick Poster ★** | The main poster editor: all six templates, editable news, picture uploads and crop, live preview and PNG download. |
| **Auto Fetch** | Pulls BZU news from the official site and Google News, reviews it, refreshes the weekly news sheet, and can build a daily poster automatically. |
| **Poster Studio** | The detailed studio: pick published or fetched stories, delete unwanted ones, choose a colour style, edit the lead, generate and browse the poster gallery. |
| **Settings** | Platform name, contact email, admin password and a **Version** panel that shows this copy's commit and checks GitHub for a newer one. |

### Quick Poster

1. Choose one of the six designs:
   - **Daily News Sheet** — main story plus the next 5 in full-width rows with the largest pictures. This is the default.
   - **Column News Sheet** — a three-column weekly newspaper page holding up to 18 stories.
   - **Weekly Roundup**, **VC Spotlight**, **Single Story**, **Headlines Grid** — use more of the story list.
2. Choose the poster language: Urdu (English news is translated), English, or as written.
3. Add news with **+ Add news**, **Paste many at once**, or **Fill from latest BZU news**.
4. Edit every headline and body in place, change the category, move stories up or down, or remove them.
5. Press **Choose picture** on a story, then click the picture (or **Crop picture**) to frame it. Drag to reposition, zoom from 1× to 4× and press **Apply framing**. The crop shape is matched automatically to the selected poster design and story position (lead story or row), so the framing you see is the framing that prints. The crop is stored as `{zoom, x, y}`, so the original file is never changed; a **Framed N×** badge on the story card confirms it was saved.
6. Press **Create my poster**, then **Download picture**.

Stories without a picture use the BZU crest, so the sheet never shows an empty box.

### Templates

- **Daily News Sheet** — crest and university name, big red lead headline, lead photo, section ribbon, one-row-per-story news list, and a clean newsroom footer.
- **Column News Sheet** — English masthead and date strip, one lead story, then three columns of the week's stories. This is the default weekly sheet.
- **Weekly Roundup** — a shorter list-style roundup of the week.
- **VC Spotlight** — one large Vice Chancellor story.
- **Single Story** — photo and headline.
- **Headlines Grid** — 2-column wall of photo headlines.

### Poster Studio

Poster Studio is the detailed editor. Choose published news, fetched news, both, or news you type yourself, then tick the stories you want. The **Selected for this poster** strip shows every chosen story with its ✕ button: press it to delete that story from the poster without touching your news list. Custom stories have their own ✕ button as well. Custom stories also carry their own picture: press **Choose picture**, then **Crop picture** to frame it for the design you picked (the crop window matches that poster's slot, exactly like Quick Poster). Published and fetched stories are framed the same way: every story with a picture has a **Crop** button in the picker, turns into **Re-crop** with a **Framed N×** badge once saved, and **No framing** in the crop window removes it again. Framings are remembered in the browser by story, so they are still there after a refresh. Use **Clear** to start again or **Select all** to pick up to 18 stories at once.

## Automatic BZU news fetching

**Auto Fetch** pulls real university news from:

- `https://bzu.edu.pk/latest-news.php` — official campus news, categories, dates and images
- Google News RSS, filtered to BZU / Bahauddin Zakariya University stories

The fetcher removes duplicates, keeps only the last N days, downloads story images locally, and stores everything in `data/fetched.json` for review. Import a story into the poster news list, dismiss it, or import all new stories at once.

Automation settings:

| Setting | Meaning |
|---|---|
| Enable automatic fetching | Checks on a schedule (on by default) |
| Check every (minutes) | Polling interval |
| Look back (days) | How old a story may be |
| BZU official website / Google News | Choose sources |
| Make a poster automatically | Builds a **Daily News Sheet** from the newest fetch |
| Add fetched stories automatically | On = new BZU stories go straight into the poster news list |
| Also import the Urdu version | Adds the official Urdu copy alongside the English story |
| Poster template / language | What the daily auto-poster uses |
| Build the weekly sheet automatically | Collects every story published during the week into one sheet |
| Weekly template / language | The layout used for the weekly sheet (Column News Sheet by default) |
| Weekly look back / stories | How many days to include and how many stories fit |

The first automatic check runs **5 seconds after the server starts**, then on the configured interval. A fresh daily sheet is also produced once per day even when no new story appears. **Fetch now** runs a check immediately.

### Weekly news from your daily stories

Every story you publish — typed by hand or imported from the fetcher — is collected automatically into a weekly sheet. It refreshes whenever you add, edit or remove a published story, and when a new week starts. Nothing needs to be entered twice.

The default weekly design is **Column News Sheet**: English masthead, English dates, one lead story and three columns of up to 18 stories. Choose **Weekly Roundup** in the settings if you prefer a short list. **Build weekly sheet** forces a rebuild at any time. The status bar shows when the weekly sheet last changed and how many stories it contains.

## Files that store your content

| File | Purpose |
|---|---|
| `data/news.json` | News stories used by the poster tool |
| `data/settings.json` | Platform identity and auto-fetch settings |
| `data/fetchstatus.json` | Auto-fetch last/next run times |
| `data/fetched.json` | Auto-fetched news review queue |
| `data/posters.json` | Generated poster gallery |
| `data/posters/` | Generated PNG files |
| `public/uploads/` | Uploaded and fetched pictures |
| `public/assets/logo.png` | The BZU crest |
| `public/assets/bzu-live-wordmark.png` | The gold/navy BZU Live wordmark |

Generated posters are 1080 × 1350 PNGs. Rendering uses an installed Edge/Chrome/Chromium in headless mode; if none is found, the engine writes an SVG poster instead. Set `BROWSER_PATH` to force a specific browser binary.

## Deployment

Any host that runs `node server.js` with a persistent disk works (Render, Railway, Fly.io, a VPS).

- Start command: `node server.js`
- Health check: `/api/health`
- Persist `data/` and `public/uploads/` between deploys, otherwise the app forgets everything on restart.
- Set `ADMIN_PASSWORD` on the first boot, and `BROWSER_PATH` if the host has no Chrome/Chromium for poster rendering.

`render.yaml` is included as a starting point for Render.

## Useful commands

```bash
# Start
node server.js

# Start server + launcher window (used by START.bat)
node start-all.js

# Start with auto-reload while editing
npm run dev

# Health check
curl http://localhost:5173/api/health

# Run all tests
node test/smoke.js
node test/smoke-posters.js
```

## Notes

- Uploaded images are stored in `public/uploads/` (fetched images in `public/uploads/fetched/`). Keep regular backups of `data/`, `public/uploads/` and `data/posters/`.
- `data/translations.json` caches English→Urdu translations, so the same story is never translated twice.
- The admin token is a signed 14-day cookie/localStorage token. Change the default password before exposing the app publicly.
- Put the app behind HTTPS (nginx/Caddy reverse proxy) if you want to access it from outside your network.
