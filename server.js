/**
 * BZU Live — University Newsroom Platform
 * Zero-dependency Node.js server (Node 18+).
 *
 *   node server.js
 *
 * Routes
 *   GET  /                      -> public site
 *   GET  /admin                 -> poster studio control panel
 *   GET  /api/news              -> published articles (public)
 *   POST /api/parse             -> split a pasted news blob into drafts (admin)
 *   POST /api/news              -> create article (admin)
 *   POST /api/news/bulk         -> create many articles at once (admin)
 *   PUT  /api/news/:id          -> update article (admin)
 *   DELETE /api/news/:id        -> delete article (admin)
 *   POST /api/upload            -> base64 image upload (admin)
 *   GET  /api/settings          -> public settings
 *   PUT  /api/settings          -> update settings (admin)
 *   POST /api/login             -> admin login
 *   POST /api/logout
 *   GET  /api/session
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const fetcher = require('./fetcher');
const poster = require('./poster');
const { createTranslator } = require('./translator');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
// DATA_DIR can be pointed at a mounted volume (Render/Railway/Fly persistent disk)
// with the BZU_DATA_DIR environment variable. Defaults to ./data.
const DATA_DIR = process.env.BZU_DATA_DIR
  ? path.resolve(process.env.BZU_DATA_DIR)
  : path.join(ROOT, 'data');
// Uploads and generated posters live on the same volume as the JSON data so a
// cloud deploy keeps every picture across restarts. Read straight from
// /uploads/... and /posters/... by the static handler below.
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const POSTER_DIR = path.join(DATA_DIR, 'posters');
const BUNDLED_UPLOAD_DIR = path.join(PUBLIC_DIR, 'uploads');
const BUNDLED_POSTER_DIR = path.join(PUBLIC_DIR, 'posters');
const PROFILE_DIR = path.join(DATA_DIR, '.browser-profile');
const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '0.0.0.0';
const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:' + PORT;

const NEWS_FILE = path.join(DATA_DIR, 'news.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const TRANSLATIONS_FILE = path.join(DATA_DIR, 'translations.json');
const FETCHED_FILE = path.join(DATA_DIR, 'fetched.json');
const POSTERS_FILE = path.join(DATA_DIR, 'posters.json');
const FETCHLOG_FILE = path.join(DATA_DIR, 'fetchlog.json');
const FETCHSTATUS_FILE = path.join(DATA_DIR, 'fetchstatus.json');
const SECRET_FILE = path.join(DATA_DIR, 'secret.key');

for (const dir of [DATA_DIR, UPLOAD_DIR, POSTER_DIR, PROFILE_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

/* ------------------------------------------------------------------ *
 *  Small utilities
 * ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJSON(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function uid(prefix) {
  return (
    (prefix || 'id') +
    '_' +
    Date.now().toString(36) +
    crypto.randomBytes(4).toString('hex')
  );
}

function nowISO() {
  return new Date().toISOString();
}

function send(res, status, body, headers) {
  const h = Object.assign(
    {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    },
    headers || {}
  );
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    res.writeHead(status, h);
    res.end(body);
  } else {
    h['Content-Type'] = 'application/json; charset=utf-8';
    res.writeHead(status, h);
    res.end(JSON.stringify(body));
  }
}

function json(res, status, obj) {
  send(res, status, obj);
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const limit = limitBytes || 14 * 1024 * 1024;
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ *
 *  Auth — stateless HMAC tokens
 * ------------------------------------------------------------------ */

const SECRET = (() => {
  if (process.env.ADMIN_SECRET) return process.env.ADMIN_SECRET;
  try {
    return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  } catch {
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, s, 'utf8');
    return s;
  }
})();

const DEFAULT_PASSWORD = process.env.ADMIN_PASSWORD || 'bzulive2026';
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, s, 64).toString('hex');
  return { salt: s, hash };
}

function verifyPassword(password, record) {
  if (!record || !record.salt || !record.hash) return false;
  const { hash } = hashPassword(password, record.salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(record.hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function b64u(input) {
  return Buffer.from(input).toString('base64url');
}

function signToken(payload) {
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const expected = crypto
    .createHmac('sha256', SECRET)
    .update(parts[0])
    .digest('base64url');
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  raw.split(';').forEach((pair) => {
    const i = pair.indexOf('=');
    if (i > -1) out[pair.slice(0, i).trim()] = decodeURIComponent(pair.slice(i + 1).trim());
  });
  return out;
}

function currentUser(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const p = verifyToken(auth.slice(7).trim());
    if (p) return p;
  }
  const cookies = parseCookies(req);
  const p = verifyToken(cookies.bzu_admin);
  return p || null;
}

function requireAdmin(req, res) {
  const user = currentUser(req);
  if (!user) {
    json(res, 401, { error: 'Unauthorized. Please sign in again.' });
    return null;
  }
  return user;
}

/* ------------------------------------------------------------------ *
 *  Persistence layer
 * ------------------------------------------------------------------ */

const DEFAULT_SETTINGS = {
  siteName: 'BZU Live',
  siteNameUr: 'بی زیڈ یو لائیو',
  tagline: 'Bahauddin Zakariya University, Multan — Official Newsroom',
  taglineUr: 'بہاؤالدین زکریا یونیورسٹی ملتان — سرکاری نیوز روم',
  university: 'Bahauddin Zakariya University, Multan',
  tickerLabel: 'عاجل',
  tickerLabelEn: 'Breaking',
  contactEmail: '',
  admin: hashPassword(DEFAULT_PASSWORD),
  autoFetch: {
    enabled: true,
    intervalHours: 2,
    intervalMinutes: 15,
    windowDays: 14,
    official: true,
    googleNews: true,
    autoPoster: true,
    posterTemplate: 'masbat',
    posterLanguage: 'ur',
    posterStyle: 'bzu',
    autoPublish: true,
    importUrdu: true,
    weeklyEnabled: true,
    weeklyTemplate: 'column',
    weeklyLanguage: 'ur',
    weeklyWindowDays: 7,
    weeklyLimit: 18,
    autoConfigured: true
  }
};

function loadSettings() {
  const s = readJSON(SETTINGS_FILE, null);
  if (!s) {
    // Fresh install: seed from the sanitized template that ships with the repo
    // (site copy, tags, sections) so a new deployment looks right on boot,
    // then apply the ADMIN_PASSWORD from the environment.
    const tpl = readJSON(path.join(ROOT, 'data', 'settings.example.json'), null) || {};
    const seeded = Object.assign({}, DEFAULT_SETTINGS, tpl);
    seeded.autoFetch = Object.assign({}, DEFAULT_SETTINGS.autoFetch, tpl.autoFetch || {}, { autoConfigured: true });
    seeded.admin = hashPassword(DEFAULT_PASSWORD);
    writeJSON(SETTINGS_FILE, seeded);
    return seeded;
  }
  const merged = Object.assign({}, DEFAULT_SETTINGS, s);
  const oldFetch = s.autoFetch || {};
  merged.autoFetch = Object.assign({}, DEFAULT_SETTINGS.autoFetch, oldFetch);

  // First run (or an older install): configure the fetcher automatically with
  // working defaults. After that, changes made in the admin panel are kept.
  if (!oldFetch.autoConfigured) {
    merged.autoFetch = Object.assign({}, DEFAULT_SETTINGS.autoFetch, { autoConfigured: true });
  }

  // Older installs did not have these keys. Fill them in and save so the
  // auto-fetcher keeps working after an upgrade without any manual setup.
  const upgradeKeys = [
    'intervalMinutes', 'posterLanguage', 'weeklyEnabled', 'weeklyTemplate',
    'weeklyLanguage', 'weeklyWindowDays', 'weeklyLimit'
  ];
  const needsUpgrade =
    !oldFetch.autoConfigured ||
    upgradeKeys.some((k) => merged.autoFetch[k] === undefined);
  for (const k of upgradeKeys) {
    if (merged.autoFetch[k] === undefined) merged.autoFetch[k] = DEFAULT_SETTINGS.autoFetch[k];
  }

  if (!merged.admin || !merged.admin.hash) merged.admin = hashPassword(DEFAULT_PASSWORD);
  if (needsUpgrade) writeJSON(SETTINGS_FILE, merged);
  return merged;
}

const translator = createTranslator(TRANSLATIONS_FILE);

let settings = loadSettings();
let fetchStatus = readJSON(FETCHSTATUS_FILE, {});
let lastFetchAt = fetchStatus.lastFetchAt || null;
let nextFetchAt = fetchStatus.nextFetchAt || null;
let lastPosterDay = fetchStatus.lastPosterDay || '';
let lastWeeklyPosterAt = fetchStatus.lastWeeklyPosterAt || '';
let lastWeeklySignature = fetchStatus.lastWeeklySignature || '';
let lastWeeklyWeek = fetchStatus.lastWeeklyWeek || '';
let weeklyGenerating = false;
let fetchRunning = false;
let fetchHistory = readJSON(FETCHLOG_FILE, []);
if (!Array.isArray(fetchHistory)) fetchHistory = [];

function saveFetchStatus(extra) {
  fetchStatus = Object.assign({}, fetchStatus, extra || {}, {
    lastFetchAt,
    nextFetchAt,
    lastPosterDay,
    lastWeeklyPosterAt,
    lastWeeklySignature,
    lastWeeklyWeek
  });
  writeJSON(FETCHSTATUS_FILE, fetchStatus);
}

function fetchIntervalMs() {
  const cfg = settings.autoFetch || {};
  const minutes =
    cfg.intervalMinutes !== undefined
      ? Number(cfg.intervalMinutes)
      : Number(cfg.intervalHours || 2) * 60;
  return Math.max(1, Number.isFinite(minutes) ? minutes : 30) * 60 * 1000;
}

function publicSettings() {
  return {
    siteName: settings.siteName,
    siteNameUr: settings.siteNameUr,
    tagline: settings.tagline,
    taglineUr: settings.taglineUr,
    university: settings.university,
    tickerLabel: settings.tickerLabel,
    tickerLabelEn: settings.tickerLabelEn,
    contactEmail: settings.contactEmail
  };
}

function loadNews() {
  const data = readJSON(NEWS_FILE, null);
  if (!data || !Array.isArray(data.articles)) return { articles: [] };
  return data;
}

function saveNews(db) {
  writeJSON(NEWS_FILE, db);
}

function loadFetched() {
  const d = readJSON(FETCHED_FILE, null);
  return Array.isArray(d) ? d : [];
}

function saveFetched(list) {
  writeJSON(FETCHED_FILE, list.slice(0, 400));
}

function loadPosters() {
  const d = readJSON(POSTERS_FILE, null);
  return Array.isArray(d) ? d : [];
}

function savePosters(list) {
  writeJSON(POSTERS_FILE, list.slice(0, 100));
}

/* ------------------------------------------------------------------ *
 *  News parsing engine
 *  Turns one pasted blob (Urdu or English, one or many stories)
 *  into structured drafts.
 * ------------------------------------------------------------------ */

const URDU_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_RE = /[A-Za-z]/g;

const CATEGORY_RULES = [
  { cat: 'vc', re: /(vice[\s-]?chancellor|\bvc\b|وائس\s*چانسلر|وائس چانسلر)/i },
  {
    cat: 'admission',
    re: /(admission|admissions|merit\s*list|enrol|enroll|داخلہ|داخلے|میرٹ\s*لسٹ|داخلہ جات)/i
  },
  {
    cat: 'result',
    re: /(result|results|examination|exam\b|marksheet|transcript|نتیجہ|نتائج|امتحان|رزلٹ)/i
  },
  {
    cat: 'event',
    re: /(seminar|conference|workshop|ceremony|convocation|sports|festival|award|trip|سیمینار|کانفرنس|ورکشاپ|تقریب|کانووکیشن|کھیل|انعام)/i
  },
  {
    cat: 'notice',
    re: /(notice|notification|circular|holiday|timing|schedule|tender|نوٹس|نوٹیفکیشن|اطلاع|چھٹی|ٹینڈر)/i
  },
  {
    cat: 'faculty',
    re: /(faculty|department|dept\.?|dean|professor|research|scholar|student|students|phd|فیکلٹی|شعبہ|شعبے|ڈین|پروفیسر|طلباء|طالب\s*علم|ریسرچ|محقق)/i
  }
];

const LABEL_RE = /^\s*(headline|title|news|press\s*release|سرخی|عنوان|خبر|پریس\s*ریلیز)\s*[:\-–—]\s*/i;

function detectLang(text) {
  const urdu = (text.match(URDU_RE) || []).length;
  const latin = (text.match(LATIN_RE) || []).length;
  if (urdu === 0 && latin === 0) return 'en';
  if (urdu === 0) return 'en';
  if (latin === 0) return 'ur';
  return urdu >= latin * 0.4 ? 'ur' : 'en';
}

function detectCategory(text) {
  for (const rule of CATEGORY_RULES) {
    if (rule.re.test(text)) return rule.cat;
  }
  return 'general';
}

function clip(str, n) {
  const s = String(str || '').replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  return s.slice(0, n).replace(/[\s,،;؛.]+\S*$/, '') + '…';
}

function firstSentence(text) {
  const m = String(text).match(/^(.{20,190}?[.۔!?؟])(\s|$)/);
  if (m) return m[1].trim();
  return clip(text, 110);
}

function looksLikeHeadline(block) {
  const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  const head = lines[0];
  if (head.length > 190) return false;
  if (lines.length === 1) return true;
  // A short first line that is not a finished sentence reads like a headline.
  const finished = /[.۔!?؟]$/.test(head);
  return !finished || head.length <= 95;
}

function extractArticle(chunk) {
  const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;

  let title = '';
  let body = '';

  if (lines.length === 1) {
    const single = lines[0];
    if (single.length <= 200) {
      title = single;
    } else {
      title = firstSentence(single);
      body = single;
    }
  } else {
    const head = lines[0].replace(LABEL_RE, '').trim();
    if (head.length <= 200) {
      title = head;
      body = lines.slice(1).join('\n\n');
    } else {
      title = firstSentence(head);
      body = chunk;
    }
  }

  title = title.replace(/\s+/g, ' ').trim();
  body = body.replace(/\n{3,}/g, '\n\n').trim();

  if (!title && body) title = firstSentence(body);
  if (!title) return null;

  const blob = title + '\n' + body;
  const lang = detectLang(blob);
  const category = detectCategory(blob);

  return {
    title,
    body,
    lang,
    category,
    excerpt: clip(body || title, 180)
  };
}

function splitBlob(raw) {
  let text = String(raw || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return [];

  // 1) Explicit separators win.
  if (/\n\s*(?:-{3,}|={3,}|\*{3,})\s*\n/.test(text)) {
    return text
      .split(/\n\s*(?:-{3,}|={3,}|\*{3,})\s*\n/)
      .map((c) => c.trim())
      .filter(Boolean);
  }

  // 2) Numbered list (1. / 2) / ۳۔ ...)
  if (/^\s*(?:\d{1,2}|[۰-۹]{1,2})\s*[.)۔]\s+/m.test(text)) {
    const parts = text.split(/\n(?=\s*(?:\d{1,2}|[۰-۹]{1,2})\s*[.)۔]\s+)/);
    return parts
      .map((c) => c.replace(/^\s*(?:\d{1,2}|[۰-۹]{1,2})\s*[.)۔]\s*/, '').trim())
      .filter(Boolean);
  }

  // 3) Blank-line blocks, merged when a block is a bare headline.
  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const merged = [];
  for (const block of blocks) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined) {
      const prevShort = prev.length < 90 && prev.split('\n').length === 1;
      const thisIsContinuation =
        !looksLikeHeadline(block) || /^[a-z(,،]/.test(block);
      if (prevShort && thisIsContinuation) {
        merged[merged.length - 1] = prev + '\n\n' + block;
        continue;
      }
    }
    merged.push(block);
  }
  return merged;
}

function parseBlob(raw) {
  const chunks = splitBlob(raw);
  const drafts = [];
  for (const chunk of chunks) {
    const a = extractArticle(chunk);
    if (a && a.title) drafts.push(a);
  }
  return drafts;
}

/* ------------------------------------------------------------------ *
 *  Article helpers
 * ------------------------------------------------------------------ */

const CATEGORIES = ['vc', 'faculty', 'admission', 'result', 'event', 'notice', 'general'];

function normalizeCrop(input) {
  if (!input || typeof input !== 'object') return null;
  const zoom = Number(input.zoom);
  if (!isFinite(zoom) || zoom <= 1.001) return null;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, isFinite(v) ? v : 50));
  return {
    zoom: Math.round(Math.max(1, Math.min(4, zoom)) * 1000) / 1000,
    x: Math.round(clamp(Number(input.x), 0, 100) * 100) / 100,
    y: Math.round(clamp(Number(input.y), 0, 100) * 100) / 100
  };
}

function normalizeArticle(input, existing) {
  const base = existing || {};
  const now = nowISO();

  let title = String(input.title ?? base.title ?? '').trim();
  let body = String(input.body ?? base.body ?? '').replace(/\r\n?/g, '\n').trim();
  let lang = input.lang || base.lang || '';

  if (!title && body) title = firstSentence(body);
  if (!lang) lang = detectLang(title + '\n' + body);
  if (lang !== 'ur' && lang !== 'en') lang = 'en';

  let category = input.category || base.category || '';
  if (!CATEGORIES.includes(category)) category = detectCategory(title + '\n' + body);

  const excerpt =
    String(input.excerpt ?? base.excerpt ?? '').trim() || clip(body || title, 190);

  const image = input.image === undefined ? base.image || '' : String(input.image || '');
  const crop = normalizeCrop(input.crop === undefined ? base.crop : input.crop);

  const status = input.status || base.status || 'published';
  const publishedAt =
    input.publishedAt || base.publishedAt || (status === 'published' ? now : null);

  return {
    id: base.id || uid('art'),
    title,
    body,
    excerpt,
    lang,
    category,
    image: image || '',
    crop: image ? crop : null,
    pinned: input.pinned === undefined ? !!base.pinned : !!input.pinned,
    featured: input.featured === undefined ? !!base.featured : !!input.featured,
    status: status === 'draft' ? 'draft' : 'published',
    views: base.views || 0,
    createdAt: base.createdAt || now,
    updatedAt: now,
    publishedAt,
    sourceUrl: input.sourceUrl ?? base.sourceUrl ?? '',
    source: input.source ?? base.source ?? '',
    translationGroup: input.translationGroup ?? base.translationGroup ?? ''
  };
}

function rankArticle(a) {
  // Vice Chancellor news always sits on top of the feed.
  let score = 0;
  if (a.category === 'vc') score += 1000;
  if (a.featured) score += 300;
  if (a.pinned) score += 200;
  return score;
}

/**
 * Collapse the feed so one story appears once.
 *
 * BZU publishes every official story in English and Urdu. The newsroom stores
 * both copies so editors can publish in either language, but the public feed
 * must show a single card per story. Two articles are treated as the same
 * story when they share
 *   1. the same translation group id,
 *   2. the same source URL (bzu.edu.pk/news.php?newsID=NNN), or
 *   3. a near-identical headline (same story re-imported from another source).
 *
 * The kept copy prefers the one matching the requested language, then
 * published over draft, then the most complete (image + body), then newest.
 */
/**
 * Repair pass run at boot: copies of the same story that were imported before
 * the dedupe fix (one English + one Urdu copy of the same source URL) had no
 * shared translation group, so the poster list showed both.
 *
 * Grouping is done per DISTINCT ARTICLE URL (news.php?newsID=1507), never per
 * site path — collapsing on the path alone would merge every BZU story into
 * one group. A group is only adopted when it covers exactly one article URL,
 * which also un-merges any groups broken by the earlier bad repair.
 * Nothing is deleted.
 */
function repairTranslationGroups() {
  const db = loadNews();
  const byUrl = new Map();
  for (const a of db.articles) {
    const url = String(a.sourceUrl || '').trim().toLowerCase().split('#')[0].replace(/\/+$/, '');
    if (!url) continue;
    if (!byUrl.has(url)) byUrl.set(url, []);
    byUrl.get(url).push(a);
  }

  // A group id is trustworthy only if every article in it shares one URL.
  const groupUrls = new Map(); // gid -> Set(urls)
  for (const [url, list] of byUrl) {
    for (const a of list) {
      const gid = String(a.translationGroup || '').trim();
      if (!gid) continue;
      if (!groupUrls.has(gid)) groupUrls.set(gid, new Set());
      groupUrls.get(gid).add(url);
    }
  }

  let linked = 0;
  for (const [url, list] of byUrl) {
    if (list.length < 2) continue;
    // Prefer a group id that is not shared with any other article URL.
    const clean = list
      .map((a) => String(a.translationGroup || '').trim())
      .find((gid) => gid && groupUrls.get(gid) && groupUrls.get(gid).size === 1);
    const gid = clean || uid('tr');
    for (const a of list) {
      if (String(a.translationGroup || '').trim() !== gid) {
        a.translationGroup = gid;
        linked += 1;
      }
    }
  }

  if (linked) saveNews(db);
  return linked;
}

// De-duplication lives in lib/dedupe.js so the hosted server and the
// GitHub Pages export always agree on what counts as the same story.
const { dedupeFeed, storyKey, titleOverlap } = require('./lib/dedupe');

function sortArticles(list) {
  return list.slice().sort((x, y) => {
    const d = rankArticle(y) - rankArticle(x);
    if (d !== 0) return d;
    const tx = new Date(x.publishedAt || x.createdAt || 0).getTime();
    const ty = new Date(y.publishedAt || y.createdAt || 0).getTime();
    return ty - tx;
  });
}

/* ------------------------------------------------------------------ *
 *  Auto-fetch + poster orchestration
 * ------------------------------------------------------------------ */

function fmtDay(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function dateRangeLabel(items) {
  const dates = (items || [])
    .map((x) => new Date(x.publishedAt || x.fetchedAt || 0).getTime())
    .filter((t) => t > 0);
  if (!dates.length) return fmtDay(nowISO());
  const lo = Math.min(...dates);
  const hi = Math.max(...dates);
  const a = fmtDay(new Date(lo).toISOString());
  const b = fmtDay(new Date(hi).toISOString());
  return a === b ? a : a + ' – ' + b;
}

function collectPosterItems(options) {
  const o = options || {};
  const ids = Array.isArray(o.articleIds) ? o.articleIds.filter(Boolean) : [];
  let pool;

  if (o.source === 'fetched') {
    pool = loadFetched()
      .filter((x) => x.status !== 'dismissed')
      .map((x) => ({
        id: x.id,
        title: x.title,
        body: x.summary || x.body || '',
        excerpt: x.summary || '',
        image: x.image || '',
        category: x.category || 'general',
        lang: x.lang || 'en',
        publishedAt: x.publishedAt || x.fetchedAt
      }));
  } else if (o.source === 'mixed') {
    const published = loadNews().articles
      .filter((a) => a.status === 'published')
      .map((a) => Object.assign({}, a));
    const fetched = loadFetched()
      .filter((x) => x.status === 'new')
      .map((x) => ({
        id: x.id,
        title: x.title,
        body: x.summary || x.body || '',
        image: x.image || '',
        category: x.category || 'general',
        lang: x.lang || 'en',
        publishedAt: x.publishedAt || x.fetchedAt
      }));
    pool = published.concat(fetched);
  } else {
    // The weekly digest uses the same published stories the editor publishes
    // every day; nothing needs to be entered twice.
    pool = loadNews().articles
      .filter((a) => a.status === 'published')
      .map((a) => Object.assign({}, a));
  }

  if (ids.length) pool = pool.filter((x) => ids.includes(x.id));

  const windowDays = Number(o.windowDays);
  if (Number.isFinite(windowDays) && windowDays > 0) {
    const cutoff = Date.now() - windowDays * 24 * 60 * 60 * 1000;
    pool = pool.filter((x) => {
      const t = new Date(x.publishedAt || x.fetchedAt || 0).getTime();
      return Number.isFinite(t) && t >= cutoff;
    });
  }

  pool.sort((x, y) => {
    const rank = (a) => (a.category === 'vc' ? 1000 : 0) + (a.pinned ? 100 : 0);
    const d = rank(y) - rank(x);
    if (d) return d;
    return new Date(y.publishedAt || 0) - new Date(x.publishedAt || 0);
  });

  return pool.slice(0, Math.min(Number(o.limit || 8), 24));
}

/**
 * The commit this copy was started from, read straight from .git so the start
 * page can tell whether GitHub has something newer. Empty when the app runs
 * without its repository (for example a plain file copy).
 */
let localCommitCache = null;
function localCommit() {
  if (localCommitCache !== null) return localCommitCache;
  localCommitCache = '';
  try {
    const gitDir = path.join(ROOT, '.git');
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) {
      localCommitCache = head;
      return localCommitCache;
    }
    const ref = head.slice(5).trim();
    const refFile = path.join(gitDir, ref);
    if (fs.existsSync(refFile)) {
      localCommitCache = fs.readFileSync(refFile, 'utf8').trim();
    } else {
      const packed = path.join(gitDir, 'packed-refs');
      if (fs.existsSync(packed)) {
        const line = fs
          .readFileSync(packed, 'utf8')
          .split(/\r?\n/)
          .find((entry) => entry.endsWith(' ' + ref));
        if (line) localCommitCache = line.split(' ')[0];
      }
    }
  } catch {
    localCommitCache = '';
  }
  return localCommitCache;
}

async function buildPosterRenderOptions(options) {
  const o = Object.assign({}, options || {});
  const template = o.template || settings.autoFetch?.posterTemplate || 'masbat';
  const configuredLanguage = settings.autoFetch?.posterLanguage || 'ur';
  const language = ['ur', 'en', 'auto'].includes(o.language) ? o.language : configuredLanguage;
  o.language = language;
  if (!o.limit) {
    o.limit =
      template === 'masbat' ? 11
        : template === 'weekly' || template === 'column' ? 18
          : 8;
  }
  let items = o.customItems || collectPosterItems(o);
  // Poster Studio can frame published and fetched stories too. Those stories
  // stay server-side (articleIds) but the editor sends the chosen framing.
  if (!o.customItems && o.crops && typeof o.crops === 'object') {
    items = items.map((x) => {
      const crop = normalizeCrop(o.crops[x.id]);
      return crop ? Object.assign({}, x, { crop }) : x;
    });
  }
  const defaultTitles = {
    masbat: language === 'ur' ? 'روزانہ خبرنامہ' : 'BZU Live Daily',
    column: language === 'ur' ? 'ہفتہ وار خبریں' : 'BZU This Week',
    weekly: language === 'ur' ? 'ہفتہ وار خبریں' : 'BZU Weekly',
    spotlight: language === 'ur' ? 'وائس چانسلر اسپاٹ لائٹ' : 'VC Spotlight',
    single: language === 'ur' ? 'بی زیڈ یو لائیو' : 'BZU Live',
    grid: language === 'ur' ? 'ٹاپ اسٹوریز' : 'Top Stories at BZU'
  };
  const title = o.title || defaultTitles[template] || (o.source === 'fetched' ? 'BZU This Week' : 'BZU Weekly');

  if (language === 'en') {
    // When a story has both an English and an Urdu version, show only the
    // English one in English mode.
    const enGroups = new Set(
      items.filter((x) => x.lang !== 'ur' && x.translationGroup).map((x) => x.translationGroup)
    );
    items = items
      .filter((x) => x.lang !== 'ur' || !enGroups.has(x.translationGroup))
      .map((x) => Object.assign({}, x));
  } else if (language === 'ur') {
    // Urdu news sheet: if the same story is already available in Urdu, keep
    // the Urdu version and drop the English duplicate before translating.
    const urduGroups = new Set(
      items.filter((x) => x.lang === 'ur' && x.translationGroup).map((x) => x.translationGroup)
    );
    items = items.filter((x) => x.lang === 'ur' || !urduGroups.has(x.translationGroup));
    items = await Promise.all(
      items.map(async (x) => {
        const item = Object.assign({}, x);
        item.titleEn = item.title;
        item.bodyEn = item.body || item.excerpt || '';
        if (item.lang !== 'ur') {
          item.title = await translator.translateToUrdu(item.title);
          item.body = await translator.translateToUrdu(item.body || item.excerpt || '');
          item.excerpt = await translator.translateToUrdu(item.excerpt || '');
          item.lang = 'ur';
        }
        return item;
      })
    );
  } else {
    items = items.map((x) => Object.assign({}, x));
  }

  const maybeUrdu = async (value) =>
    language === 'ur' ? translator.translateToUrdu(value || '') : value || '';
  const leadTitle = await maybeUrdu(o.leadTitle || '');
  const leadSubtitle = await maybeUrdu(o.leadSubtitle || '');
  const leadDescription = await maybeUrdu(o.description || '');
  const posterSubtitle = await maybeUrdu(o.subtitle || '');

  const render = {
    template,
    style: poster.STYLE_KEYS.includes(o.style)
      ? o.style
      : poster.STYLE_KEYS.includes(settings.autoFetch && settings.autoFetch.posterStyle)
        ? settings.autoFetch.posterStyle
        : 'bzu',
    language,
    title,
    titleUr: language === 'ur',
    subtitle: posterSubtitle,
    description: leadDescription,
    leadTitle,
    leadSubtitle,
    leadDescription,
    dateISO: o.dateISO || nowISO(),
    dateLabel: o.dateLabel || dateRangeLabel(items),
    footerTitle: settings.siteName ? settings.siteName + ' Newsroom' : 'BZU Live Newsroom',
    footerSub: settings.university || 'Bahauddin Zakariya University, Multan',
    footerBadge: 'bzu.edu.pk',
    items: items.map((x) => ({
      id: x.id || '',
      title: x.title,
      body: x.body || x.excerpt || '',
      excerpt: x.excerpt || '',
      image: x.image || '',
      category: x.category || 'general',
      lang:
        language === 'ur'
          ? 'ur'
          : translator.hasUrdu(x.title) || x.lang === 'ur'
            ? 'ur'
            : 'en',
      crop: x.crop || null,
      publishedAt: x.publishedAt
    })),
    baseUrl: BASE_URL,
    logoUrl: BASE_URL + '/assets/logo.png',
    wordmarkUrl: BASE_URL + '/assets/bzu-live-wordmark.png',
    outDir: POSTER_DIR,
    profileDir: PROFILE_DIR
  };

  return { render, items, title, options: o };
}

async function makePoster(options) {
  const built = await buildPosterRenderOptions(options);
  const { render, items, title, options: o } = built;
  const meta = await poster.generatePoster(render);

  const record = Object.assign({}, meta, {
    createdAt: nowISO(),
    source: o.source || 'published',
    language: render.language,
    title: render.title,
    subtitle: o.subtitle || '',
    headlines: items.map((x) => x.title),
    dateLabel: o.dateLabel || dateRangeLabel(items)
  });

  const list = loadPosters();
  list.unshift(record);
  savePosters(list);
  return record;
}

function isoWeekKey(date) {
  const d = new Date(date || Date.now());
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
  return t.getUTCFullYear() + '-W' + String(week).padStart(2, '0');
}

/**
 * Every story published during the week is collected into one weekly sheet.
 * The digest is refreshed when the published list changes, when a new week
 * starts, or when the editor presses the weekly button — never on every poll.
 */
async function refreshWeeklyPosterIfNeeded(options) {
  const o = options || {};
  const cfg = settings.autoFetch || {};
  if (!o.force && cfg.weeklyEnabled === false) return null;
  if (weeklyGenerating) return null;

  const limit = Math.max(1, Number(cfg.weeklyLimit || 18));
  const windowDays = Math.max(1, Number(cfg.weeklyWindowDays || 7));
  const items = collectPosterItems({ source: 'weekly', limit, windowDays });
  if (!items.length) return null;

  const signature = items.map((x) => x.id + ':' + (x.publishedAt || '')).join('|');
  const weekKey = isoWeekKey();
  if (!o.force && signature === lastWeeklySignature && weekKey === lastWeeklyWeek) return null;

  weeklyGenerating = true;
  try {
    const language = ['ur', 'en', 'auto'].includes(cfg.weeklyLanguage)
      ? cfg.weeklyLanguage
      : cfg.posterLanguage || 'ur';
    const record = await makePoster({
      source: 'weekly',
      template: cfg.weeklyTemplate || 'column',
      language,
      limit,
      windowDays,
      title: o.title || (language === 'en' ? 'BZU This Week' : 'ہفتہ وار خبریں'),
      subtitle: o.subtitle || '',
      leadTitle: o.leadTitle || '',
      dateLabel: o.dateLabel || dateRangeLabel(items)
    });
    lastWeeklyPosterAt = nowISO();
    lastWeeklySignature = signature;
    lastWeeklyWeek = weekKey;
    saveFetchStatus({
      lastWeeklyPosterAt,
      lastWeeklySignature,
      lastWeeklyWeek,
      lastWeeklyCount: record.itemCount || items.length,
      lastWeeklyTemplate: record.template
    });
    console.log('[weekly] poster refreshed with ' + (record.itemCount || items.length) + ' stories');
    return record;
  } catch (err) {
    console.error('[weekly] generation failed:', err.message);
    return null;
  } finally {
    weeklyGenerating = false;
  }
}

async function importFetchedItem(item, options) {
  const o = options || {};
  let body = String(item.body || item.summary || '').trim();
  if (!body && item.url) body = await fetcher.fetchArticleBody(item.url, 'en');

  const group = item.translationGroup || uid('tr');
  const base = {
    title: item.title,
    body,
    excerpt: clip(body || item.title, 190),
    lang: item.lang || 'en',
    category: item.category || 'general',
    image: item.image || '',
    status: o.status || 'published',
    publishedAt: item.publishedAt || nowISO(),
    sourceUrl: item.url || '',
    source: item.source || 'BZU Auto Fetch',
    translationGroup: group
  };

  const article = normalizeArticle(base, null);
  const translations = [];

  // Official BZU stories carry an Urdu version. Publish it alongside the
  // English one so the feed serves both languages. The Urdu copy is only
  // created when there is a genuine Urdu headline — otherwise the Urdu twin
  // would be an English story tagged "ur", which is exactly what made the
  // same story appear twice in the poster list.
  const urduTitle =
    String(item.titleUr || '').trim() ||
    (translator.hasUrdu(item.title) ? String(item.title).trim() : '');

  if (
    settings.autoFetch.importUrdu !== false &&
    item.lang !== 'ur' &&
    urduTitle &&
    item.bodyUr &&
    String(item.bodyUr).trim()
  ) {
    translations.push(
      normalizeArticle(
        Object.assign({}, base, {
          title: urduTitle,
          body: String(item.bodyUr),
          excerpt: clip(String(item.bodyUr), 190),
          lang: 'ur'
        }),
        null
      )
    );
  }

  const db = loadNews();
  db.articles.unshift(article);
  for (const t of translations) db.articles.unshift(t);
  saveNews(db);

  const all = loadFetched();
  const rec = all.find((x) => x.id === item.id);
  if (rec) {
    rec.status = 'imported';
    rec.articleId = article.id;
    rec.urduArticleId = translations[0] ? translations[0].id : '';
    rec.importedAt = nowISO();
    saveFetched(all);
  }

  return Object.assign({}, article, {
    urduArticle: translations[0] || null
  });
}

async function backfillUrduTranslations() {
  let count = 0;
  const all = loadFetched();
  for (const item of all) {
    if (item.status !== 'imported' || !item.bodyUr || item.urduArticleId) continue;
    const db = loadNews();
    const en = db.articles.find((a) => a.id === item.articleId) || {};
    // Never create an "Urdu" twin that only carries an English headline.
    const urduTitle =
      String(item.titleUr || '').trim() ||
      (translator.hasUrdu(item.title) ? String(item.title).trim() : '');
    if (!urduTitle) continue;
    const ur = normalizeArticle(
      {
        title: urduTitle,
        body: String(item.bodyUr),
        excerpt: clip(String(item.bodyUr), 190),
        lang: 'ur',
        category: en.category || item.category || 'general',
        image: en.image || item.image || '',
        status: 'published',
        publishedAt: item.publishedAt || nowISO(),
        sourceUrl: item.url || '',
        source: item.source || 'BZU Auto Fetch',
        translationGroup: en.translationGroup || uid('tr')
      },
      null
    );
    db.articles.unshift(ur);
    saveNews(db);
    item.urduArticleId = ur.id;
    count++;
  }
  if (count) saveFetched(all);
  return count;
}

async function runFetchCycle(options) {
  const o = options || {};
  if (fetchRunning) {
    return { ok: true, skipped: true, reason: 'A fetch is already running.', found: 0, added: 0 };
  }
  fetchRunning = true;
  const cfg = settings.autoFetch || {};
  lastFetchAt = nowISO();
  saveFetchStatus({ lastFetchAt });
  const summary = {
    ok: false,
    found: 0,
    added: 0,
    imported: 0,
    urduAdded: 0,
    errors: [],
    sourceStatus: null,
    poster: null,
    weeklyPoster: null,
  };
  let generated = null;

  try {
    const result = await fetcher.runFetch({
      fetchedFile: FETCHED_FILE,
      uploadDir: UPLOAD_DIR,
      windowDays: cfg.windowDays || 14,
      sources: { official: cfg.official !== false, googleNews: cfg.googleNews !== false }
    });

    let imported = 0;
    if (cfg.autoPublish && result.items.length) {
      for (const item of result.items) {
        try {
          await importFetchedItem(item);
          imported++;
        } catch (err) {
          summary.errors.push('Import: ' + err.message);
          console.error('[fetch] import failed:', err.message);
        }
      }
    }

    const urduAdded = cfg.importUrdu !== false ? await backfillUrduTranslations() : 0;
    const todayKey = new Date().toISOString().slice(0, 10);

    // Keep the front page fresh: publish a new sheet when stories changed,
    // when the editor asks for one, or once per calendar day.
    const needPoster =
      cfg.autoPoster !== false &&
      (result.added > 0 ||
        imported > 0 ||
        urduAdded > 0 ||
        o.forcePoster ||
        lastPosterDay !== todayKey);

    if (needPoster) {
      try {
        generated = await makePoster({
          source: cfg.autoPublish ? 'published' : 'fetched',
          language: cfg.posterLanguage || 'ur'
        });
        lastPosterDay = todayKey;

      } catch (err) {
        summary.errors.push('Poster: ' + err.message);
        console.error('[poster] generation failed:', err.message);
      }
    }

    // The weekly sheet is built from every story published during the week,
    // including stories typed by the editor today.
    try {
      summary.weeklyPoster = await refreshWeeklyPosterIfNeeded();
    } catch (err) {
      summary.errors.push('Weekly poster: ' + err.message);
    }

    Object.assign(summary, {
      ok: result.ok,
      found: result.found,
      added: result.added,
      imported,
      urduAdded,
      errors: result.errors.concat(summary.errors),
      sourceStatus: result.sourceStatus || null,
      poster: generated
    });
  } catch (err) {
    summary.errors.push(err.message || String(err));
    console.error('[fetch] cycle failed:', err.message);
  } finally {
    nextFetchAt = new Date(Date.now() + fetchIntervalMs()).toISOString();
    saveFetchStatus({ nextFetchAt });
    fetchHistory.unshift({
      at: nowISO(),
      found: summary.found,
      added: summary.added,
      imported: summary.imported,
      urdu: summary.urduAdded,
      poster: !!summary.poster,
      weeklyPoster: !!summary.weeklyPoster,
      sourceStatus: summary.sourceStatus,
      errors: summary.errors
    });
    fetchHistory = fetchHistory.slice(0, 60);
    writeJSON(FETCHLOG_FILE, fetchHistory);
    console.log(
      '[fetch] checked=' + summary.found +
      ' new=' + summary.added +
      ' published=' + summary.imported +
      ' urdu=' + summary.urduAdded +
      ' poster=' + (summary.poster ? 'yes' : 'no') +
      ' next=' + nextFetchAt
    );
    fetchRunning = false;
  }

  return summary;
}


function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('400 — Bad request');
  }
  // The public news site has been removed — the poster tool is the app.
  if (rel === '/' ) rel = '/admin.html';
  if (rel === '/admin' || rel === '/admin/') rel = '/admin.html';

  // Runtime media lives on the data volume; fall back to the bundled folder
  // so installs made before the move keep serving their pictures.
  let roots = [path.resolve(PUBLIC_DIR)];
  if (rel.startsWith('/uploads/')) roots = [path.resolve(UPLOAD_DIR), path.resolve(BUNDLED_UPLOAD_DIR)];
  else if (rel.startsWith('/posters/')) roots = [path.resolve(POSTER_DIR), path.resolve(BUNDLED_POSTER_DIR)];

  const sub = rel.startsWith('/uploads/') ? rel.slice('/uploads'.length)
    : rel.startsWith('/posters/') ? rel.slice('/posters'.length)
    : rel;
  let filePath = path.resolve(path.join(roots[0], sub));
  const inside = (p, root) => p === root || p.startsWith(root + path.sep);
  if (!inside(filePath, roots[0])) {
    return json(res, 403, { error: 'Forbidden' });
  }

  fs.stat(filePath, (err, stat) => {
    if ((err || !stat.isFile()) && roots[1]) {
      const alt = path.resolve(path.join(roots[1], sub));
      if (inside(alt, roots[1])) {
        try {
          const s2 = fs.statSync(alt);
          if (s2.isFile()) return sendFile(res, alt, s2);
        } catch { /* fall through to 404 */ }
      }
    }
    if (err || !stat.isFile()) {
      // Unknown extension-less paths (including old article links) open the
      // poster tool instead of a removed news page.
      if (!path.extname(rel)) {
        return sendFile(res, path.join(PUBLIC_DIR, 'admin.html'));
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 — Not found');
    }
    sendFile(res, filePath, stat);
  });
}

function sendFile(res, filePath, stat) {
  // The SPA fallback calls sendFile without a stat object. Look it up instead
  // of writing an undefined Content-Length, which crashes the whole server.
  if (!stat) {
    fs.stat(filePath, (err, fresh) => {
      if (err || !fresh.isFile()) {
        if (!res.headersSent) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        return res.end('404 — Not found');
      }
      sendFile(res, filePath, fresh);
    });
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  // JS and CSS change often; never let a browser keep an old copy for a day.
  const cache =
    ext === '.html' || ext === '.js' || ext === '.css'
      ? 'no-cache'
      : 'public, max-age=86400';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': cache
  });
  fs.createReadStream(filePath).pipe(res);
}

/* ------------------------------------------------------------------ *
 *  API
 * ------------------------------------------------------------------ */

const loginAttempts = new Map();

function rateLimited(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return false;
  if (Date.now() - rec.first > 10 * 60 * 1000) {
    loginAttempts.delete(key);
    return false;
  }
  return rec.count >= 8;
}

function noteFailure(key) {
  const rec = loginAttempts.get(key) || { count: 0, first: Date.now() };
  rec.count += 1;
  loginAttempts.set(key, rec);
}

async function handleApi(req, res, pathname, query) {
  const method = req.method.toUpperCase();

  /* ---------------- auth ---------------- */

  if (pathname === '/api/login' && method === 'POST') {
    const ip = (req.socket.remoteAddress || '') + '';
    if (rateLimited(ip)) {
      return json(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
    }
    let body;
    try {
      body = await readBody(req, 64 * 1024);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const password = String(body.password || '');
    if (!verifyPassword(password, settings.admin)) {
      noteFailure(ip);
      return json(res, 401, { error: 'Wrong password.' });
    }
    const token = signToken({ u: 'admin', exp: Date.now() + TOKEN_TTL_MS });
    return send(res, 200, { ok: true, token }, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie':
        'bzu_admin=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + Math.floor(TOKEN_TTL_MS / 1000)
    });
  }

  if (pathname === '/api/logout' && method === 'POST') {
    return send(res, 200, { ok: true }, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': 'bzu_admin=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
    });
  }

  if (pathname === '/api/session' && method === 'GET') {
    const u = currentUser(req);
    return json(res, 200, { authenticated: !!u });
  }

  /* ---------------- public ---------------- */

  if (pathname === '/api/news' && method === 'GET') {
    const db = loadNews();
    const status = query.get('status') || 'published';
    const category = query.get('category') || '';
    const search = (query.get('q') || '').toLowerCase().trim();
    const limit = Math.min(Number(query.get('limit') || 200), 500);
    const lang = ['ur', 'en'].includes(query.get('lang')) ? query.get('lang') : '';
    // The admin panel needs every row (to edit both language copies),
    // the public feed gets one card per story.
    const raw = query.get('raw') === '1';

    let list = db.articles.filter((a) => {
      if (status === 'all') return true;
      return a.status === status;
    });
    if (category && category !== 'all') {
      list = list.filter((a) => a.category === category);
    }
    if (search) {
      list = list.filter(
        (a) =>
          (a.title || '').toLowerCase().includes(search) ||
          (a.body || '').toLowerCase().includes(search)
      );
    }

    if (!raw) list = dedupeFeed(list, lang);

    list = sortArticles(list).slice(0, limit);

    const isAdmin = !!currentUser(req);
    if (!isAdmin) {
      list = list.map((a) => ({
        id: a.id,
        title: a.title,
        excerpt: a.excerpt,
        body: a.body,
        lang: a.lang,
        category: a.category,
        image: a.image,
        pinned: a.pinned,
        featured: a.featured,
        publishedAt: a.publishedAt,
        views: a.views || 0,
        translationGroup: a.translationGroup || '',
        alsoAvailable: a.alsoAvailable || [],
        sourceUrl: a.sourceUrl || '',
        source: a.source || ''
      }));
    }

    return json(res, 200, {
      articles: list,
      settings: publicSettings(),
      total: list.length
    });
  }

  if (pathname === '/api/news/one' && method === 'GET') {
    const id = query.get('id');
    const db = loadNews();
    const a = db.articles.find((x) => x.id === id);
    if (!a) return json(res, 404, { error: 'Article not found' });
    if (a.status !== 'published' && !currentUser(req)) {
      return json(res, 404, { error: 'Article not found' });
    }
    a.views = (a.views || 0) + 1;
    saveNews(db);
    return json(res, 200, { article: a });
  }

  if (pathname === '/api/settings' && method === 'GET') {
    return json(res, 200, publicSettings());
  }

  /* ---------------- admin ---------------- */

  if (pathname === '/api/parse' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    let body;
    try {
      body = await readBody(req, 2 * 1024 * 1024);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const text = String(body.text || '');
    const drafts = parseBlob(text);
    return json(res, 200, { drafts, count: drafts.length });
  }

  if (pathname === '/api/upload' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    let body;
    try {
      body = await readBody(req, 14 * 1024 * 1024);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const dataUrl = String(body.dataUrl || '');
    const m = dataUrl.match(/^data:(image\/(png|jpeg|jpg|webp|gif));base64,(.+)$/i);
    if (!m) return json(res, 400, { error: 'Unsupported image format.' });
    const buf = Buffer.from(m[3], 'base64');
    if (buf.length > 10 * 1024 * 1024) {
      return json(res, 413, { error: 'Image is larger than 10 MB.' });
    }
    const extMap = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
    const ext = extMap[m[1].toLowerCase()] || 'png';
    const name = 'img_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex') + '.' + ext;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
    return json(res, 200, { ok: true, url: '/uploads/' + name, size: buf.length });
  }

  // Fetch a remote picture for the editor's zoom/crop tool. The browser cannot
  // read pixels from a cross-origin image, so the server proxies it first.
  if (pathname === '/api/image/fetch' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    let body;
    try {
      body = await readBody(req, 16 * 1024);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const raw = String(body.url || '');
    let target;
    try {
      target = new URL(raw);
    } catch {
      return json(res, 400, { error: 'Enter a valid picture URL.' });
    }
    if (!/^https?:$/.test(target.protocol)) {
      return json(res, 400, { error: 'Only http and https picture URLs are supported.' });
    }
    try {
      const response = await fetch(target.href, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) BZULive/1.0' }
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const type = String(response.headers.get('content-type') || '').toLowerCase();
      const map = {
        'image/jpeg': 'jpeg',
        'image/jpg': 'jpeg',
        'image/png': 'png',
        'image/webp': 'webp',
        'image/gif': 'gif'
      };
      const ext = map[type.split(';')[0]];
      if (!ext) throw new Error('That URL is not a supported image.');
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.length > 10 * 1024 * 1024) throw new Error('That picture is larger than 10 MB.');
      return json(res, 200, {
        ok: true,
        dataUrl: 'data:image/' + (ext === 'jpeg' ? 'jpeg' : ext) + ';base64,' + buf.toString('base64')
      });
    } catch (err) {
      return json(res, 400, { error: 'Could not load picture: ' + err.message });
    }
  }

  if (pathname === '/api/news' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const db = loadNews();
    const article = normalizeArticle(body, null);
    if (!article.title) return json(res, 400, { error: 'A headline is required.' });
    db.articles.unshift(article);
    saveNews(db);

    const weeklyPoster =
      article.status === 'published' ? await refreshWeeklyPosterIfNeeded() : null;
    return json(res, 201, { ok: true, article, weeklyPoster });
  }

  if (pathname === '/api/news/bulk' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const items = Array.isArray(body.articles) ? body.articles : [];
    if (!items.length) return json(res, 400, { error: 'No articles supplied.' });

    const db = loadNews();
    const created = [];
    for (const item of items) {
      const a = normalizeArticle(item, null);
      if (!a.title) continue;
      db.articles.unshift(a);
      created.push(a);
    }
    saveNews(db);

    const weeklyPoster = created.some((a) => a.status === 'published')
      ? await refreshWeeklyPosterIfNeeded()
      : null;
    return json(res, 201, {
      ok: true,
      count: created.length,
      articles: created,
      weeklyPoster
    });
  }

  const putMatch = pathname.match(/^\/api\/news\/([A-Za-z0-9_\-]+)$/);
  if (putMatch && (method === 'PUT' || method === 'PATCH')) {
    if (!requireAdmin(req, res)) return;
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const db = loadNews();
    const idx = db.articles.findIndex((a) => a.id === putMatch[1]);
    if (idx === -1) return json(res, 404, { error: 'Article not found' });
    db.articles[idx] = normalizeArticle(body, db.articles[idx]);
    saveNews(db);

    const weeklyPoster = nowPublished ? await refreshWeeklyPosterIfNeeded() : null;
    return json(res, 200, {
      ok: true,
      article: db.articles[idx],
      weeklyPoster
    });
  }

  if (putMatch && method === 'DELETE') {
    if (!requireAdmin(req, res)) return;
    const db = loadNews();
    const removed = db.articles.find((a) => a.id === putMatch[1]);
    if (!removed) return json(res, 404, { error: 'Article not found' });
    db.articles = db.articles.filter((a) => a.id !== putMatch[1]);
    saveNews(db);
    const weeklyPoster =
      removed.status === 'published' ? await refreshWeeklyPosterIfNeeded() : null;
    return json(res, 200, { ok: true, weeklyPoster });
  }

  if (pathname === '/api/settings' && method === 'PUT') {
    if (!requireAdmin(req, res)) return;
    let body;
    try {
      body = await readBody(req, 256 * 1024);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const allowed = [
      'siteName',
      'siteNameUr',
      'tagline',
      'taglineUr',
      'university',
      'tickerLabel',
      'tickerLabelEn',
      'contactEmail'
    ];
    for (const k of allowed) {
      if (typeof body[k] === 'string') settings[k] = body[k];
    }
    if (body.autoFetch && typeof body.autoFetch === 'object') {
      const af = body.autoFetch;
      const keys = [
        'enabled',
        'intervalHours',
        'windowDays',
        'official',
        'googleNews',
        'autoPoster',
        'posterTemplate',
        'posterLanguage',
        'posterStyle',
        'intervalMinutes',
        'autoPublish',
        'importUrdu',
        'weeklyEnabled',
        'weeklyTemplate',
        'weeklyLanguage',
        'weeklyWindowDays',
        'weeklyLimit'
      ];
      for (const k of keys) {
        if (af[k] !== undefined) settings.autoFetch[k] = af[k];
      }
    }
    if (body.newPassword) {
      const np = String(body.newPassword);
      if (np.length < 6) return json(res, 400, { error: 'Password must be at least 6 characters.' });
      settings.admin = hashPassword(np);
    }
    writeJSON(SETTINGS_FILE, settings);
    if (body.autoFetch) {
      // Apply the new interval immediately instead of waiting for a restart.
      scheduleNextFetch(3000);
    }
    return json(res, 200, { ok: true, settings: publicSettings() });
  }

  if (pathname === '/api/stats' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const db = loadNews();
    const byCat = {};
    for (const a of db.articles) byCat[a.category] = (byCat[a.category] || 0) + 1;
    return json(res, 200, {
      total: db.articles.length,
      published: db.articles.filter((a) => a.status === 'published').length,
      drafts: db.articles.filter((a) => a.status === 'draft').length,
      byCategory: byCat,
    });
  }

  /* ---------------- auto fetch + posters ---------------- */

  if (pathname === '/api/posters' && method === 'GET') {
    return json(res, 200, { posters: loadPosters().slice(0, 40) });
  }

  if (pathname === '/api/fetch/config' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(
      res,
      200,
      Object.assign({}, settings.autoFetch, {
        lastFetchAt,
        nextFetchAt,
        lastPosterDay,
        lastWeeklyPosterAt,
        lastWeeklyCount: fetchStatus.lastWeeklyCount || 0,
        lastWeeklyTemplate: fetchStatus.lastWeeklyTemplate || '',
        weeklyRunning: weeklyGenerating,
        running: fetchRunning,
        intervalMs: fetchIntervalMs(),
        history: fetchHistory.slice(0, 12)
      })
    );
  }

  if (pathname === '/api/fetch/run' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    let body = {};
    try {
      body = await readBody(req, 64 * 1024);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    try {
      const result = await runFetchCycle({ forcePoster: !!body.forcePoster });
      return json(res, 200, Object.assign({ ok: true }, result));
    } catch (err) {
      return json(res, 500, { error: String(err.message || err) });
    }
  }

  if (pathname === '/api/fetch/weekly' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    let body = {};
    try {
      body = await readBody(req, 64 * 1024);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    try {
      const weeklyPoster = await refreshWeeklyPosterIfNeeded({
        force: true,
        title: body.title || '',
        subtitle: body.subtitle || '',
        leadTitle: body.leadTitle || ''
      });
      if (!weeklyPoster) {
        return json(res, 400, { error: 'No published stories from this week are available yet.' });
      }
      return json(res, 200, { ok: true, poster: weeklyPoster });
    } catch (err) {
      return json(res, 500, { error: String(err.message || err) });
    }
  }

  if (pathname === '/api/fetched' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const status = query.get('status') || '';
    let list = loadFetched();
    if (status) list = list.filter((x) => x.status === status);
    return json(res, 200, { items: list.slice(0, 200), total: list.length });
  }

  if (pathname === '/api/fetched/import-all' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const pending = loadFetched().filter((x) => x.status === 'new');
    const imported = [];
    for (const item of pending.slice(0, 20)) {
      try {
        imported.push(await importFetchedItem(item));
      } catch (err) {
      console.error('[fetch] import failed:', err.message);
    }
  }
  const weeklyPoster = imported.length ? await refreshWeeklyPosterIfNeeded() : null;
  return json(res, 200, { ok: true, count: imported.length, articles: imported, weeklyPoster });
}

  const fetchedMatch = pathname.match(/^\/api\/fetched\/([A-Za-z0-9_-]+)\/(import|dismiss)$/);
  if (fetchedMatch && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const list = loadFetched();
    const item = list.find((x) => x.id === fetchedMatch[1]);
    if (!item) return json(res, 404, { error: 'Fetched item not found' });

    if (fetchedMatch[2] === 'dismiss') {
      item.status = 'dismissed';
      saveFetched(list);
      return json(res, 200, { ok: true });
    }

    let body = {};
    try {
      body = await readBody(req, 64 * 1024);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const article = await importFetchedItem(item, { status: body.status || 'published' });
    const weeklyPoster =
      article.status === 'published' ? await refreshWeeklyPosterIfNeeded() : null;
    return json(res, 200, { ok: true, article, weeklyPoster });
  }

  // Design catalogue for the poster studio: every layout, every style preset
  // and a set of ready-made starting points a user can load in one click.
  if (pathname === '/api/posters/designs' && method === 'GET') {
    const templates = [
      { id: 'masbat', name: 'Daily News Sheet', note: 'Newspaper front page · 11 stories' },
      { id: 'column', name: 'Column News Sheet', note: 'Three-column weekly newspaper · 18 stories' },
      { id: 'weekly', name: 'Weekly Roundup', note: 'One sheet for the whole week · 18 stories' },
      { id: 'spotlight', name: 'VC Spotlight', note: 'One big story + 4 briefs' },
      { id: 'single', name: 'Single Story', note: 'Big picture + headline' },
      { id: 'grid', name: 'Headlines Grid', note: '2-column wall · 8 stories' }
    ];
    const styles = poster.STYLE_KEYS.map((k) => {
      const s = poster.STYLES[k];
      return { id: k, name: s.label, note: s.note, bg: s.bg, bg2: s.bg2, accent: s.accent };
    });
    const presets = [
      {
        id: 'daily-urdu',
        name: 'Daily Urdu Bulletin',
        note: 'Everyday Urdu front page — the newsroom default.',
        template: 'masbat', style: 'bzu', language: 'ur', source: 'published',
        title: '', subtitle: ''
      },
      {
        id: 'daily-english',
        name: 'Daily English Bulletin',
        note: 'English front page for Facebook and sharing.',
        template: 'masbat', style: 'midnight', language: 'en', source: 'published',
        title: '', subtitle: ''
      },
      {
        id: 'vc-announcement',
        name: 'VC Announcement',
        note: 'One message from the Vice Chancellor, full bleed.',
        template: 'spotlight', style: 'emerald', language: 'en', source: 'published',
        title: 'Message from the Vice Chancellor', subtitle: 'Office of the Vice Chancellor, BZU'
      },
      {
        id: 'convocation',
        name: 'Convocation Special',
        note: 'Ceremony photo with the full story underneath.',
        template: 'single', style: 'maroon', language: 'en', source: 'published',
        title: 'Convocation 2026', subtitle: 'Bahauddin Zakariya University, Multan'
      },
      {
        id: 'weekly-columns',
        name: 'Weekly News Sheet',
        note: 'Every story published this week, laid out in three clean columns.',
        template: 'column', style: 'bzu', language: 'ur', source: 'published',
        title: 'ہفتہ وار خبریں', subtitle: 'اس ہفتے بی زیڈ یو میں'
      },
      {
        id: 'weekly-recap',
        name: 'Week in Review',
        note: 'A shorter list-style roundup of the week.',
        template: 'weekly', style: 'royal', language: 'ur', source: 'published',
        title: 'ہفتہ وار خبریں', subtitle: 'اس ہفتے بی زیڈ یو میں'
      },
      {
        id: 'headlines',
        name: 'Top Headlines Wall',
        note: 'A clean 2-column snapshot for stories and campus updates.',
        template: 'grid', style: 'slate', language: 'auto', source: 'published',
        title: 'Top Stories at BZU', subtitle: 'This week at Bahauddin Zakariya University'
      }
    ];
    return json(res, 200, { ok: true, templates, styles, presets });
  }

  if (pathname === '/api/posters/preview' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    let body;
    try {
      body = await readBody(req, 2 * 1024 * 1024);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    try {
      const built = await buildPosterRenderOptions(body || {});
      return json(res, 200, {
        ok: true,
        html: poster.renderPosterHTML(built.render),
        itemCount: built.items.length
      });
    } catch (err) {
      return json(res, 500, { error: String(err.message || err) });
    }
  }

  if (pathname === '/api/posters/generate' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    let body;
    try {
      body = await readBody(req, 256 * 1024);
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    try {
      const record = await makePoster(body || {});
      return json(res, 201, { ok: true, poster: record });
    } catch (err) {
      return json(res, 500, { error: String(err.message || err) });
    }
  }

  const posterMatch = pathname.match(/^\/api\/posters\/([A-Za-z0-9_-]+)$/);
  if (posterMatch && method === 'DELETE') {
    if (!requireAdmin(req, res)) return;
    const id = posterMatch[1];
    const list = loadPosters();
    const record = list.find((p) => p.id === id);
    if (!record) return json(res, 404, { error: 'Poster not found' });
    const filename = path.basename(record.file || '');
    const filePath = path.join(POSTER_DIR, filename);
    if (!/^poster_[a-z0-9]+\.(png|svg)$/.test(filename) || !filePath.startsWith(POSTER_DIR)) {
      return json(res, 400, { error: 'Invalid poster filename' });
    }
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    savePosters(list.filter((p) => p.id !== id));
    return json(res, 200, { ok: true });
  }

  if (pathname === '/api/version' && method === 'GET') {
    // Read-only and public: the start page may be opened straight from disk.
    res.setHeader('Access-Control-Allow-Origin', '*');
    return json(res, 200, {
      ok: true,
      version: require('./package.json').version,
      commit: localCommit(),
      repo: 'https://github.com/AwaisGardezi/bzu-live'
    });
  }

  if (pathname === '/api/health' && method === 'GET') {
    return json(res, 200, { ok: true, time: nowISO() });
  }

  return json(res, 404, { error: 'Unknown endpoint: ' + pathname });
}

/* ------------------------------------------------------------------ *
 *  Server
 * ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  try {
    const parsed = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    const pathname = parsed.pathname;

    if (pathname.startsWith('/api/')) {
      return await handleApi(req, res, pathname, parsed.searchParams);
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }

    return json(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error('[error]', err);
    try {
      json(res, 500, { error: 'Server error: ' + String(err.message || err) });
    } catch {
      /* response already sent */
    }
  }
});

// Automatic news fetching. The next run is scheduled from the CURRENT settings
// after every check, so changing the interval in the admin panel takes effect
// without restarting the server.
let fetchTimer = null;function scheduleNextFetch(delayMs) {
  if (fetchTimer) clearTimeout(fetchTimer);
  nextFetchAt = new Date(Date.now() + delayMs).toISOString();
  saveFetchStatus({ nextFetchAt });
  fetchTimer = setTimeout(async () => {
    try {
      if (settings.autoFetch.enabled) await runFetchCycle();
    } catch (err) {
      console.error('[fetch] scheduled run failed:', err.message);
    }
    scheduleNextFetch(fetchIntervalMs());
  }, delayMs);
}

// Check immediately on startup so a fresh install shows news without waiting.
scheduleNextFetch(5 * 1000);

server.listen(PORT, HOST, () => {
  const line = '═'.repeat(58);
  console.log('\n' + line);
  console.log('  BZU LIVE — University Newsroom');
  console.log(line);
  console.log('  Poster tool : http://localhost:' + PORT + '/');
  console.log('  Password    : ' + (process.env.ADMIN_PASSWORD ? '(from ADMIN_PASSWORD env)' : DEFAULT_PASSWORD));
  const intervalLabel =
    settings.autoFetch.intervalMinutes !== undefined
      ? settings.autoFetch.intervalMinutes + ' min'
      : settings.autoFetch.intervalHours + ' h';
  console.log('  Auto Fetch  : ' + (settings.autoFetch.enabled ? 'AUTO-CONFIGURED · every ' + intervalLabel + ' · ' + settings.autoFetch.posterLanguage.toUpperCase() + ' · ' + settings.autoFetch.posterTemplate + ' poster' : 'off'));
  console.log('  Posters     : ' + loadPosters().length + ' generated');
  console.log(line + '\n');

  // One-time consistency pass: stories imported before the dedupe fix were
  // stored twice (English + Urdu) without a shared group. Link them so the
  // poster list shows one card per story from the first request onwards.
  try {
    const linked = repairTranslationGroups();
    if (linked) console.log('  Duplicates  : linked ' + linked + ' language copies to their story');
  } catch (err) {
    console.warn('  Duplicates  : repair skipped (' + String(err.message || err) + ')');
  }
});
