/**
 * BZU Live — automatic BZU news fetcher
 *
 * Sources:
 *   1. https://bzu.edu.pk/latest-news.php  (official campus news)
 *   2. Google News RSS, strictly filtered for BZU / Bahauddin Zakariya University
 *
 * No third-party packages. HTML/XML are parsed with targeted regular expressions
 * matched against the current official markup.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const OFFICIAL_LIST = 'https://bzu.edu.pk/latest-news.php';
const OFFICIAL_BASE = 'https://bzu.edu.pk/';
const RSS_URLS = [
  'https://news.google.com/rss/search?q=%22Bahauddin+Zakariya+University%22+when%3A21d&hl=en&gl=PK&ceid=PK%3Aen',
  'https://news.google.com/rss/search?q=%22BZU+Multan%22+when%3A21d&hl=en&gl=PK&ceid=PK%3Aen',
  'https://news.google.com/rss/search?q=%22Bahauddin+Zakariya+University%22+when%3A21d&hl=ur&gl=PK&ceid=PK%3Aur'
];

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  '#39': "'",
  '#039': "'",
  '#8217': '’',
  '#8216': '‘',
  '#8220': '“',
  '#8221': '”',
  '#8230': '…',
  '#160': ' '
};

function decodeEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(parseInt(num, 10)))
    .replace(/&([a-z0-9#]+);/gi, (m, name) => {
      const named = ENTITIES[name.toLowerCase()] ?? ENTITIES[name];
      return named === undefined ? m : named;
    });
}

function stripTags(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function clip(str, n) {
  const s = stripTags(str);
  if (s.length <= n) return s;
  return s.slice(0, n).replace(/\s+\S*$/, '') + '…';
}

function hash(str) {
  return crypto.createHash('sha1').update(String(str)).digest('hex').slice(0, 16);
}

function escapeRe(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTitle(title) {
  return stripTags(title)
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectLang(text) {
  const urdu = (String(text).match(/[\u0600-\u06FF]/g) || []).length;
  const latin = (String(text).match(/[A-Za-z]/g) || []).length;
  if (urdu === 0) return 'en';
  if (latin === 0) return 'ur';
  return urdu >= latin * 0.4 ? 'ur' : 'en';
}

function guessCategory(text) {
  const t = String(text);
  if (/(vice\s*chancellor|\bvc\b|وائس چانسلر)/i.test(t)) return 'vc';
  if (/(admission|merit\s*list|enrol|داخلہ|میرٹ)/i.test(t)) return 'admission';
  if (/(result|exam|marksheet|نتیجہ|امتحان)/i.test(t)) return 'result';
  if (/(seminar|conference|workshop|ceremony|convocation|award|win|رینک|ایوارڈ|سیمینار|تقریب)/i.test(t)) return 'event';
  if (/(notice|closed|holiday|schedule|tender|vacancy|scholarship|نوٹس|چھٹی)/i.test(t)) return 'notice';
  if (/(faculty|department|professor|research|phd|dean|شعبہ|پروفیسر)/i.test(t)) return 'faculty';
  return 'general';
}

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

function parseOfficialDate(value) {
  const m = String(value || '').match(/(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})/);
  if (!m) return null;
  const month = MONTHS[m[2].toLowerCase().slice(0, 3)];
  if (month === undefined) return null;
  return new Date(Date.UTC(Number(m[3]), month, Number(m[1]), 7)).toISOString();
}

function mapOfficialCategory(label) {
  const s = String(label || '').toLowerCase();
  if (s.includes('admission')) return 'admission';
  if (s.includes('job') || s.includes('vacanc') || s.includes('scholar')) return 'notice';
  if (s.includes('result')) return 'result';
  return '';
}

async function getText(url, options) {
  const o = options || {};
  const attempts = o.attempts || 2;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const target = o.cacheBust ? url + (url.includes('?') ? '&' : '?') + '_=' + Date.now() : url;
      const res = await fetch(target, {
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache'
        },
        signal: AbortSignal.timeout(o.timeout || 20000)
      });
      if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 700 + i * 900));
    }
  }
  throw lastErr;
}

function parseOfficialListDate(block) {
  const dayMonth = block.match(/<span[^>]*class=["'][^"']*ln-date[^"']*["'][^>]*>[\s\S]*?<b>\s*(\d{1,2})\s*<\/b>[\s\S]*?<span>\s*([A-Za-z]{3,9})\s*<\/span>/i);
  if (dayMonth) {
    const day = Number(dayMonth[1]);
    const month = MONTHS[dayMonth[2].toLowerCase().slice(0, 3)];
    if (month !== undefined) {
      const now = new Date();
      let year = now.getUTCFullYear();
      let date = new Date(Date.UTC(year, month, day, 7));
      if (date.getTime() > Date.now() + 2 * 24 * 60 * 60 * 1000) {
        date = new Date(Date.UTC(year - 1, month, day, 7));
      }
      return date.toISOString();
    }
  }
  const full = block.match(/(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/);
  return full ? parseOfficialDate(full[1]) : null;
}

function parseOfficial(html) {
  const items = [];
  const openRe = /<a\b[^>]*class=["'][^"']*\bln-(?:card|featured)\b[^"']*["'][^>]*>/gi;
  let m;
  while ((m = openRe.exec(html)) !== null) {
    const openTag = m[0];
    const start = openRe.lastIndex;
    const nextOpen = /<a\b[^>]*class=["'][^"']*\bln-(?:card|featured)\b/i.exec(html.slice(start));
    const end = nextOpen ? start + nextOpen.index : Math.min(html.length, start + 14000);
    const block = html.slice(start, end);

    const href =
      (openTag.match(/href=["']([^"']+)["']/i) || [])[1] ||
      (block.match(/href=["']([^"']*newsID=\d+[^"']*)["']/i) || [])[1] ||
      '';
    if (!href) continue;

    const imgM = block.match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i);
    const catM = block.match(/<span[^>]*class=["'][^"']*ln-cat[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const titleM = block.match(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/i);
    const paraM = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const altM = block.match(/<img[^>]+alt=["']([^"']+)["']/i);

    const title = titleM ? stripTags(titleM[1]) : altM ? stripTags(altM[1]) : '';
    if (!title) continue;

    const newsId = (href.match(/newsID=(\d+)/i) || [])[1] || hash(href);
    const summary = paraM ? stripTags(paraM[1]) : '';
    const rawCat = catM ? stripTags(catM[1]) : '';
    const publishedAt = parseOfficialListDate(block);

    let image = '';
    if (imgM) {
      try {
        image = new URL(decodeEntities(imgM[1]), OFFICIAL_BASE).href;
      } catch {
        image = '';
      }
    }

    let url = href;
    try {
      url = new URL(href, OFFICIAL_BASE).href;
    } catch {
      /* keep raw */
    }

    const category = guessCategory(title + ' ' + summary) || mapOfficialCategory(rawCat) || 'general';

    items.push({
      guid: 'bzu-official-' + newsId,
      title,
      summary,
      body: summary,
      url,
      image,
      source: 'BZU Official Website',
      sourceUrl: url,
      category,
      lang: detectLang(title + ' ' + summary),
      publishedAt: publishedAt || new Date().toISOString(),
      officialCategory: rawCat
    });
  }
  return items;
}

function parseRss(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const block = m[1];
    const pick = (tag) => {
      const mm = block.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'i'));
      return mm ? decodeEntities(mm[1]).trim() : '';
    };

    const rawTitle = pick('title');
    const link = pick('link');
    const pubDate = pick('pubDate');
    const sourceRaw = (block.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || '';
    const source = stripTags(sourceRaw) || 'Google News';

    let title = stripTags(rawTitle);
    if (source && title.endsWith(' - ' + source)) {
      title = title.slice(0, -(source.length + 3)).trim();
    } else {
      title = title.replace(/\s+-\s+[^-]{2,60}$/, '').trim();
    }

    const description = stripTags(pick('description'));
    const combined = title + ' ' + description;

    // Strict relevance filter: Google returns other universities and city news too.
    if (!/(bzu|bahauddin\s*zakariya|زکریا|بہاؤالدین)/i.test(combined)) continue;

    const media =
      (block.match(/<media:content[^>]+url=["']([^"']+)["']/i) || [])[1] ||
      (block.match(/<enclosure[^>]+url=["']([^"']+)["']/i) || [])[1] ||
      '';
    const date = pubDate ? new Date(pubDate) : null;

    items.push({
      guid: 'gnews-' + hash(link || title),
      title,
      summary: description,
      body: '',
      url: link,
      image: media ? decodeEntities(media) : '',
      source,
      sourceUrl: link,
      category: guessCategory(title + ' ' + description),
      lang: detectLang(title + ' ' + description),
      publishedAt: date && !isNaN(date.getTime()) ? date.toISOString() : new Date().toISOString()
    });
  }
  return items;
}

async function fetchArticleBody(url, lang) {
  try {
    const html = await getText(url);
    const want = lang === 'ur' ? 'nd-urdu' : 'nd-en';
    const m = html.match(
      new RegExp('<div class="[^"]*\\bnd-body\\b[^"]*\\b' + want + '\\b[^"]*"[^>]*>([\\s\\S]*?)<\\/div>', 'i')
    );
    if (!m) return '';
    const paras = m[1]
      .split(/<\/p>/i)
      .map((p) => stripTags(p.replace(/^<p[^>]*>/i, '')))
      .filter((p) => p.length > 20);
    return paras.join('\n\n').slice(0, 12000);
  } catch {
    return '';
  }
}

async function fetchBilingualArticle(url) {
  try {
    const html = await getText(url);
    const read = (want) => {
      const m = html.match(
        new RegExp(
          '<div\\b[^>]*class=["\'][^"\']*\\bnd-body\\b[^"\']*\\b' + want + '\\b[^"\']*["\'][^>]*>([\\s\\S]*?)<\\/div>',
          'i'
        )
      );
      if (!m) return '';
      return m[1]
        .split(/<\/p>/i)
        .map((p) => stripTags(p.replace(/^<p[^>]*>/i, '')))
        .filter((p) => p.length > 20)
        .join('\n\n')
        .slice(0, 12000);
    };
    const urTitle = html.match(
      /<h[12][^>]*class=["'][^"']*\bnd-title\b[^"']*\bnd-urdu\b[^"']*["'][^>]*>([\s\S]*?)<\/h[12]>/i
    );
    const enTitle = html.match(
      /<h[12][^>]*class=["'][^"']*\bnd-title\b[^"']*\bnd-en\b[^"']*["'][^>]*>([\s\S]*?)<\/h[12]>/i
    );
    const published =
      html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']article:published_time["']/i) ||
      html.match(/"datePublished"\s*:\s*"([^"]+)"/i);
    const image =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    const desc =
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);

    const publishedDate = published ? new Date(decodeEntities(published[1])) : null;
    return {
      body: read('nd-en'),
      bodyUr: read('nd-urdu'),
      titleUr: urTitle ? stripTags(urTitle[1]) : '',
      title: enTitle ? stripTags(enTitle[1]) : '',
      publishedAt: publishedDate && !isNaN(publishedDate) ? publishedDate.toISOString() : '',
      image: image ? decodeEntities(image[1]) : '',
      description: desc ? decodeEntities(desc[1]) : ''
    };
  } catch {
    return { body: '', bodyUr: '', titleUr: '', title: '', publishedAt: '', image: '', description: '' };
  }
}

async function downloadImage(url, uploadDir) {
  if (!url) return '';
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(20000)
    });
    if (!res.ok) return '';
    const type = String(res.headers.get('content-type') || '');
    const match = type.match(/^image\/(png|jpeg|jpg|webp|gif)/i);
    if (!match) return '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024 || buf.length < 1000) return '';
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const dir = path.join(uploadDir, 'fetched');
    fs.mkdirSync(dir, { recursive: true });
    const name = 'fetch_' + hash(url) + '.' + ext;
    fs.writeFileSync(path.join(dir, name), buf);
    return '/uploads/fetched/' + name;
  } catch {
    return '';
  }
}

async function runFetch({ fetchedFile, uploadDir, windowDays, sources }) {
  const days = Number(windowDays || 14);
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const src = Object.assign({ official: true, googleNews: true }, sources || {});

  const sourceStatus = {
    official: { ok: false, count: 0, error: '' },
    googleNews: { ok: false, count: 0, errors: [] }
  };
  const errors = [];
  const jobs = [];

  if (src.official) {
    jobs.push({
      key: 'official',
      promise: getText(OFFICIAL_LIST, { cacheBust: true, attempts: 3 })
    });
  }
  if (src.googleNews) {
    for (const url of RSS_URLS) {
      jobs.push({ key: 'googleNews', promise: getText(url, { attempts: 2 }) });
    }
  }

  const results = await Promise.allSettled(jobs.map((j) => j.promise));
  let items = [];

  results.forEach((result, i) => {
    const key = jobs[i].key;
    if (result.status === 'fulfilled') {
      const parsed = key === 'official' ? parseOfficial(result.value) : parseRss(result.value);
      items = items.concat(parsed);
      sourceStatus[key].ok = true;
      sourceStatus[key].count += parsed.length;
    } else if (key === 'official') {
      sourceStatus.official.error = result.reason && result.reason.message ? result.reason.message : String(result.reason);
    } else {
      sourceStatus.googleNews.errors.push(
        result.reason && result.reason.message ? result.reason.message : String(result.reason)
      );
    }
  });

  if (src.official && !sourceStatus.official.ok) {
    errors.push('Official site: ' + (sourceStatus.official.error || 'unreachable'));
  }
  if (src.googleNews && !sourceStatus.googleNews.ok) {
    errors.push('Google News: ' + (sourceStatus.googleNews.errors[0] || 'unreachable'));
  }

  // Remove duplicates inside this batch, prefer the official source.
  const seen = new Set();
  items = items.filter((it) => {
    const key = normalizeTitle(it.title);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Official BZU articles publish an English and an Urdu version. Fetch both
  // so the newsroom can publish in either language (or both), and pick up
  // the precise publication time and lead image from the article page.
  const officialItems = items.filter((it) => it.guid.startsWith('bzu-official-')).slice(0, 12);
  await Promise.all(
    officialItems.map(async (it) => {
      const bilingual = await fetchBilingualArticle(it.url);
      if (bilingual.titleUr) it.titleUr = bilingual.titleUr;
      if (bilingual.bodyUr) {
        it.bodyUr = bilingual.bodyUr;
        it.hasUrdu = true;
      }
      if (!it.body && bilingual.body) it.body = bilingual.body;
      if (!it.summary && bilingual.description) it.summary = bilingual.description;
      if (bilingual.publishedAt) it.publishedAt = bilingual.publishedAt;
      if (!it.image && bilingual.image) it.image = bilingual.image;
    })
  );

  // Keep only recent stories.
  items = items.filter((it) => {
    const t = new Date(it.publishedAt).getTime();
    return !t || t >= cutoff;
  });

  let stored = [];
  try {
    stored = JSON.parse(fs.readFileSync(fetchedFile, 'utf8'));
    if (!Array.isArray(stored)) stored = [];
  } catch {
    stored = [];
  }

  const known = new Set(stored.map((x) => x.guid + '|' + normalizeTitle(x.title)));

  const fresh = [];
  for (const it of items.slice(0, 40)) {
    const storedItem = stored.find(
      (x) => x.guid === it.guid || normalizeTitle(x.title) === normalizeTitle(it.title)
    );
    if (known.has(it.guid + '|' + normalizeTitle(it.title)) || storedItem) {
      // Enrich an existing story with its Urdu translation, better date,
      // full body or image if we did not have it the first time around.
      if (storedItem) {
        if (it.bodyUr && !storedItem.bodyUr) {
          storedItem.bodyUr = it.bodyUr;
          storedItem.titleUr = it.titleUr || '';
          storedItem.hasUrdu = true;
        }
        if (it.body && (!storedItem.body || storedItem.body.length < 200)) storedItem.body = it.body;
        if (it.summary && !storedItem.summary) storedItem.summary = it.summary;
        if (it.publishedAt) storedItem.publishedAt = it.publishedAt;
        if (!storedItem.image && it.image) {
          const downloaded = await downloadImage(it.image, uploadDir);
          storedItem.remoteImage = storedItem.remoteImage || it.image;
          storedItem.image = downloaded || it.image;
        }
      }
      continue;
    }

    const localImage = await downloadImage(it.image, uploadDir);
    fresh.push(
      Object.assign({}, it, {
        id: 'fetched_' + hash(it.guid || it.url || it.title),
        image: localImage || it.image || '',
        remoteImage: it.image || '',
        fetchedAt: new Date().toISOString(),
        status: 'new'
      })
    );
  }

  const all = fresh.concat(stored).slice(0, 400);
  fs.writeFileSync(fetchedFile, JSON.stringify(all, null, 2), 'utf8');

  const ok = (src.official && sourceStatus.official.ok) || (src.googleNews && sourceStatus.googleNews.ok);
  return {
    ok,
    found: items.length,
    added: fresh.length,
    errors,
    sourceStatus,
    items: fresh
  };
}

module.exports = {
  runFetch,
  fetchArticleBody,
  fetchBilingualArticle,
  downloadImage,
  decodeEntities,
  stripTags,
  detectLang,
  guessCategory,
  parseOfficial,
  parseRss,
  normalizeTitle
};
