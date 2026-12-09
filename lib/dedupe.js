/**
 * Feed de-duplication.
 *
 * BZU publishes every official story in English and Urdu. The newsroom keeps
 * both copies (one per language) so editors can publish in either language,
 * but the public feed must show ONE card per story.
 *
 * Two articles are the same story when they share:
 *   1. the same translation group id, or
 *   2. the same source URL  (bzu.edu.pk/news.php?newsID=NNN), or
 *   3. a near-identical headline (the same story re-imported from elsewhere).
 *
 * The kept copy prefers the requested language, then published over draft,
 * then the most complete entry (picture + body), then the newest.
 *
 * Shared by server.js and scripts/static-export.js so the hosted admin panel
 * and the GitHub Pages build can never disagree about what is a duplicate.
 */

function normalizeForMatch(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670]/g, '') // Arabic diacritics
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function canvasSafe(str) {
  // Older Node builds without Unicode property escapes still work.
  return String(str || '')
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670]/g, '')
    .replace(/[^\w\u0600-\u06FF]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function norm(str) {
  try {
    return normalizeForMatch(str);
  } catch {
    return canvasSafe(str);
  }
}

function storyKey(a) {
  const raw = String(a.sourceUrl || a.url || '').trim().toLowerCase();
  if (!raw) return 't:' + norm(a.title);
  // The query string carries the article identity on BZU pages
  // (news.php?newsID=1507), so only drop the fragment and any tracking params.
  let url = raw.split('#')[0];
  url = url
    .replace(/([?&])(utm_[^=&]*|fbclid|gclid)=[^&]*/g, '$1')
    .replace(/[?&]+$/, '')
    .replace(/\/+$/, '');
  return 'u:' + url;
}

function titleTokens(str) {
  return new Set(norm(str).split(' ').filter((w) => w.length > 2));
}

function titleOverlap(a, b) {
  const A = titleTokens(a);
  const B = titleTokens(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  A.forEach((t) => {
    if (B.has(t)) hit += 1;
  });
  return hit / Math.min(A.size, B.size);
}

function storyScore(a, preferLang) {
  let s = 0;
  if (preferLang && a.lang === preferLang) s += 100;
  if (a.status === 'published') s += 40;
  if (a.pinned) s += 20;
  if (a.featured) s += 10;
  if (a.image) s += 8;
  s += Math.min(6, Math.floor(String(a.body || '').length / 400));
  return s;
}

/**
 * @param {Array} list        published articles (any order)
 * @param {string} preferLang 'ur' | 'en' | '' — which copy to keep on a tie
 * @returns {Array} one entry per story, each carrying `alsoAvailable`
 */
function dedupeFeed(list, preferLang) {
  const groups = [];

  for (const art of list) {
    const key = storyKey(art);
    const groupId = String(art.translationGroup || '').trim();
    let match = null;

    for (const g of groups) {
      if (g.keys.has(key)) { match = g; break; }
      if (groupId && g.groups.has(groupId)) { match = g; break; }
      if (titleOverlap(art.title, g.best.title) >= 0.62) { match = g; break; }
    }

    if (!match) {
      groups.push({
        keys: new Set([key]),
        groups: new Set(groupId ? [groupId] : []),
        best: art,
        members: [art]
      });
      continue;
    }

    match.keys.add(key);
    if (groupId) match.groups.add(groupId);
    match.members.push(art);
    if (storyScore(art, preferLang) > storyScore(match.best, preferLang)) {
      match.best = art;
    }
  }

  return groups.map((g) => {
    const keep = Object.assign({}, g.best);
    const siblings = g.members
      .filter((m) => m.id !== g.best.id)
      .map((m) => ({ id: m.id, lang: m.lang, title: m.title }));
    if (siblings.length) keep.alsoAvailable = siblings;
    return keep;
  });
}

module.exports = { dedupeFeed, storyKey, titleOverlap, norm };
