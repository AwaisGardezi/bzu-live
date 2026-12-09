/* End-to-end smoke test for BZU Live. Run: node test/smoke.js */
'use strict';

const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://localhost:5173';
let token = '';
let failures = 0;

function ok(name, cond, detail) {
  if (cond) {
    console.log('  PASS  ' + name);
  } else {
    failures++;
    console.log('  FAIL  ' + name + (detail ? ' → ' + detail : ''));
  }
}

async function call(p, opts) {
  const o = Object.assign({}, opts || {});
  o.headers = Object.assign({}, o.headers || {});
  if (token) o.headers.Authorization = 'Bearer ' + token;
  if (o.body && typeof o.body !== 'string') {
    o.headers['Content-Type'] = 'application/json';
    o.body = JSON.stringify(o.body);
  }
  const r = await fetch(BASE + p, o);
  const d = await r.json().catch(() => ({}));
  return { status: r.status, data: d };
}

(async () => {
  console.log('\nBZU Live smoke test — ' + BASE + '\n');

  let r = await call('/api/health');
  ok('health endpoint', r.status === 200 && r.data.ok);

  r = await call('/api/login', {
    method: 'POST',
    body: { password: process.env.PASSWORD || 'bzulive2026' }
  });
  ok('admin login', r.status === 200 && !!r.data.token, JSON.stringify(r.data));
  token = r.data.token || '';

  r = await call('/api/session');
  ok('session token valid', r.data.authenticated === true);

  const blob = [
    'Vice Chancellor inaugurates new science block',
    'The Vice Chancellor opened the new science block on Monday.',
    '',
    '---',
    '',
    'وائس چانسلر کی تحقیقی کانفرنس سے خطاب',
    'وائس چانسلر نے تحقیقی کانفرنس میں شرکت کی۔',
    '',
    '---',
    '',
    'Admissions open for PhD programme',
    'Applications are invited for the PhD programme.'
  ].join('\n');

  r = await call('/api/parse', { method: 'POST', body: { text: blob } });
  const drafts = r.data.drafts || [];
  ok('bulk parse separates 3 stories', drafts.length === 3, 'got ' + drafts.length);
  ok('first draft = Vice Chancellor', drafts[0] && drafts[0].category === 'vc');
  ok('second draft detected as Urdu', drafts[1] && drafts[1].lang === 'ur');
  ok('third draft detected as admission', drafts[2] && drafts[2].category === 'admission');

  const img = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'logo.png'));
  r = await call('/api/upload', {
    method: 'POST',
    body: { dataUrl: 'data:image/png;base64,' + img.toString('base64') }
  });
  ok('image upload', r.status === 200 && r.data.url && r.data.url.startsWith('/uploads/'), JSON.stringify(r.data));
  const imageUrl = r.data.url || '';

  r = await call('/api/news', {
    method: 'POST',
    body: {
      title: 'Test story with picture',
      body: 'A short body for the smoke test.',
      category: 'faculty',
      lang: 'en',
      image: imageUrl,
      status: 'published'
    }
  });
  ok('create single story', r.status === 201 && r.data.article && r.data.article.image === imageUrl);
  const createdId = (r.data.article && r.data.article.id) || '';

  r = await call('/api/news/bulk', {
    method: 'POST',
    body: { articles: drafts.map((d) => Object.assign({}, d, { status: 'published' })) }
  });
  ok('bulk publish', r.status === 201 && r.data.count === 3, JSON.stringify(r.data.count));
  const bulkIds = ((r.data && r.data.articles) || []).map((a) => a.id);

  r = await call('/api/news?status=published&limit=200');
  const list = r.data.articles || [];
  ok('Vice Chancellor news ranks first', list.length > 0 && list[0].category === 'vc', list[0] && list[0].category);
  ok('all seeded + new stories present', list.length >= 9, 'got ' + list.length);
  ok('text-only article has no image', list.some((a) => a.title.includes('شعبہ کمپیوٹر سائنس') && !a.image));

  r = await call('/api/settings', { method: 'GET' });
  ok('public settings', r.status === 200 && r.data.siteName === 'BZU Live');

  r = await call('/api/news/' + createdId, { method: 'DELETE' });
  ok('delete story', r.status === 200);

  // Remove only the stories this test created; real / auto-fetched news stays.
  for (const id of bulkIds) {
    await call('/api/news/' + id, { method: 'DELETE' });
  }

  console.log('\n' + (failures ? failures + ' test(s) failed' : 'All tests passed') + '\n');
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
