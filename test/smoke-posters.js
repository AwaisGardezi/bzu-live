/* Smoke test for auto-fetch + poster engine. Run: node test/smoke-posters.js */
'use strict';

let token = '';
let failures = 0;
const BASE = process.env.BASE || 'http://localhost:5173';

function ok(name, cond, detail) {
  if (cond) console.log('  PASS  ' + name);
  else {
    failures++;
    console.log('  FAIL  ' + name + (detail ? ' — ' + detail : ''));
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
  console.log('\nBZU Live — auto-fetch + poster smoke test\n');

  let r = await call('/api/login', {
    method: 'POST',
    body: { password: process.env.PASSWORD || 'bzulive2026' }
  });
  ok('login', r.status === 200);
  token = r.data.token || '';

  r = await call('/api/fetch/config');
  ok('auto-fetch config', r.status === 200 && r.data.posterTemplate === 'masbat', JSON.stringify(r.data.posterTemplate));
  ok('auto-fetch enabled', r.data.enabled === true);
  ok('auto-fetch interval configured', Number(r.data.intervalMinutes) >= 1, String(r.data.intervalMinutes));
  ok('fetch status persisted', !!r.data.nextFetchAt, String(r.data.nextFetchAt));

  r = await call('/api/fetched');
  ok('fetched news queue', r.status === 200 && r.data.items.length >= 1, 'got ' + (r.data.items || []).length);
  ok('fetched items have source', (r.data.items || []).some((x) => x.source && x.url));

  r = await call('/api/posters');
  ok('auto poster exists', r.status === 200 && r.data.posters.length >= 1);
  ok(
    'daily and weekly sheets exist',
    (r.data.posters || []).some((p) => p.template === 'masbat') &&
      (r.data.posters || []).some((p) => p.template === 'column')
  );

  const customItems = [
    { title: 'Vice Chancellor addresses the annual research symposium', category: 'vc', lang: 'en', image: '' },
    { title: 'فیکلٹی آف سائنس کا سالانہ ریسرچ سمپوزیم', category: 'faculty', lang: 'ur', image: '' }
  ];

  r = await call('/api/posters/preview', {
    method: 'POST',
    body: { template: 'masbat', customItems, leadTitle: 'میری اپنی سرخی برائے پوسٹر' }
  });
  const html = r.data.html || '';
  ok('preview HTML returned', r.status === 200 && html.length > 3000);
  ok('Urdu masthead with official BZU logo', html.includes('logo.png') && html.includes('Bahauddin Zakariya University logo'));
  ok('BZU Live wordmark in masthead', html.includes('bzu-live-wordmark.png'));
  ok('news-sheet ribbon present', html.includes('آج کی دوسری خبریں'));
  ok('one row per story layout', html.includes('class="mgrid rows-') && html.includes('class="mcell"') && !html.includes('grid-template-columns:1fr 1fr'));
  ok('old read-more line removed', !html.includes('mlead-more'));
  ok('newsroom footer sign-off', html.includes('BZU LIVE NEWSROOM'));
  ok('no WhatsApp sign-off in footer', !/whatsapp|واٹس ایپ/i.test(html));
  ok('old Facebook footer removed', !html.includes('facebook.com/bzulive'));
  ok('logo fallback when no image', html.includes('logo-fallback'));
  ok('lead headline override works', html.includes('میری اپنی سرخی برائے پوسٹر'));
  ok('English news translated to Urdu', !html.includes('Vice Chancellor addresses the annual research symposium'));
  ok('Urdu news remains on the sheet', html.includes('فیکلٹی آف سائنس'));

  r = await call('/api/posters/preview', {
    method: 'POST',
    body: {
      template: 'masbat',
      language: 'ur',
      customItems: [
        { title: 'BZU scholarship programme for talented students', category: 'notice', lang: 'ur', translationGroup: 'dup-check', image: '' },
        { title: 'English duplicate of the scholarship programme', category: 'notice', lang: 'en', translationGroup: 'dup-check', image: '' },
        { title: 'Unique campus story that should stay', category: 'event', lang: 'en', image: '' }
      ]
    }
  });
  const dedupeHtml = r.data.html || '';
  ok('Urdu poster drops translated duplicate', !dedupeHtml.includes('English duplicate of the scholarship programme') && (dedupeHtml.match(/class="mcell"/g) || []).length === 1);

  r = await call('/api/posters/preview', {
    method: 'POST',
    body: {
      template: 'masbat',
      language: 'en',
      customItems
    }
  });
  const enHtml = (r.data.html || '').toUpperCase();
  ok('English poster option renders LTR', enHtml.includes('MORE NEWS TODAY') && enHtml.includes('BZU-LIVE-WORDMARK.PNG'));
  ok('English poster has no Urdu ribbon', !enHtml.includes('آج کی دوسری خبریں'));
  ok('English poster keeps English headline', enHtml.includes('VICE CHANCELLOR ADDRESSES THE ANNUAL RESEARCH SYMPOSIUM'));

  for (const template of ['column', 'weekly', 'spotlight', 'single', 'grid']) {
    r = await call('/api/posters/preview', {
      method: 'POST',
      body: { template, language: 'ur', customItems }
    });
    const tplHtml = r.data.html || '';
    ok(template + ' template preview', r.status === 200 && tplHtml.length > 2500, String(tplHtml.length));
    ok(
      template + ' template has no WhatsApp sign-off',
      tplHtml.includes('bzu.edu.pk') && !/whatsapp|واٹس ایپ/i.test(tplHtml)
    );
  }

  r = await call('/api/posters/preview', {
    method: 'POST',
    body: { template: 'column', language: 'en', customItems }
  });
  const colHtml = r.data.html || '';
  ok('column template has English masthead', colHtml.includes('WEEKLY NEWS'));
  ok('column template keeps English dates', ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].some((m) => colHtml.includes(' ' + m + ' 20')));

  r = await call('/api/posters/preview', {
    method: 'POST',
    body: {
      template: 'masbat',
      language: 'auto',
      customItems: [
        {
          title: 'Story with custom picture framing',
          category: 'vc',
          lang: 'en',
          image: '/assets/logo.png',
          crop: { zoom: 2, x: 25, y: 75 }
        }
      ]
    }
  });
  const cropHtml = r.data.html || '';
  ok(
    'picture crop is applied to the poster',
    cropHtml.includes('data-crop="2,25,75"') && cropHtml.includes('data-crop-src=') && !cropHtml.includes('background-size:200.00% 200.00%')
  );

  // Framing must survive every template, including the text-led weekly and
  // column sheets where the framed story is not the lead story.
  const croppedPair = [
    { title: 'Lead story', category: 'vc', lang: 'en', image: '/assets/logo.png' },
    {
      title: 'Framed second story',
      category: 'faculty',
      lang: 'en',
      image: '/assets/logo.png',
      crop: { zoom: 2.5, x: 75, y: 25 }
    }
  ];
  for (const tpl of ['weekly', 'column']) {
    const rr = await call('/api/posters/preview', {
      method: 'POST',
      body: { template: tpl, language: 'en', customItems: croppedPair }
    });
    const html = rr.data.html || '';
    ok(
      tpl + ' template frames non-lead stories',
      html.includes('data-crop="2.5,75,25"') && html.includes('data-crop-src=') && !html.includes('background-size:250.00% 250.00%')
    );
  }

  r = await call('/api/posters/generate', {
    method: 'POST',
    body: { template: 'masbat', customItems, title: 'Smoke test poster' }
  });
  ok('custom poster generated', r.status === 201 && !!r.data.poster, JSON.stringify(r.data));
  ok('poster is PNG', r.data.poster && r.data.poster.format === 'png', r.data.poster && r.data.poster.format);
  const posterId = r.data.poster && r.data.poster.id;

  r = await call('/api/posters');
  ok('poster listed publicly', r.data.posters.some((p) => p.id === posterId));

  if (posterId) {
    r = await call('/api/posters/' + posterId, { method: 'DELETE' });
    ok('poster delete works', r.status === 200);
  }

  console.log('\n' + (failures ? failures + ' test(s) failed' : 'All poster tests passed') + '\n');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
