/**
 * BZU Live — news poster / template engine
 *
 * Renders editorial PNG posters (1080 x 1350) from news items.
 * Uses an installed Chromium/Edge/Chrome in headless mode when available;
 * falls back to a self-contained SVG poster when no browser is found.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');

const W = 1080;
const H = 1350;

const UR_MONTHS = [
  'جنوری', 'فروری', 'مارچ', 'اپریل', 'مئی', 'جون',
  'جولائی', 'اگست', 'ستمبر', 'اکتوبر', 'نومبر', 'دسمبر'
];

function urduDate(iso) {
  const d = new Date(iso || Date.now());
  if (isNaN(d)) return '';
  return d.getDate() + ' ' + UR_MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}

function urduDateHTML(iso) {
  const d = new Date(iso || Date.now());
  if (isNaN(d)) return '';
  return (
    '<span dir="ltr" style="unicode-bidi:isolate">' +
    d.getDate() +
    ' <span dir="rtl">' +
    UR_MONTHS[d.getMonth()] +
    '</span> ' +
    d.getFullYear() +
    '</span>'
  );
}

function englishDate(iso, short) {
  const d = new Date(iso || Date.now());
  if (isNaN(d)) return '';
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: short ? 'short' : 'long',
    year: 'numeric'
  });
}

/**
 * Cover-fit CSS for a picture slot. The crop (zoom + focal point) is applied
 * by frameScript() with exact pixel maths once the layout is known, so the
 * printed framing matches the crop editor and the picture is never stretched.
 */
function bgStyle(url, crop) {
  if (!url) return '';
  const safe = esc(url);
  const c = crop || {};
  const zoom = Math.max(1, Math.min(4, Number(c.zoom) || 1));
  const fx = Math.max(0, Math.min(100, Number(c.x === undefined ? 50 : c.x)));
  const fy = Math.max(0, Math.min(100, Number(c.y === undefined ? 50 : c.y)));
  if (zoom <= 1.001) {
    return `background-image:url('${safe}');background-repeat:no-repeat;background-size:cover;background-position:center`;
  }
  const px = Math.max(0, Math.min(100, ((fx / 100) * zoom - 0.5) / (zoom - 1) * 100));
  const py = Math.max(0, Math.min(100, ((fy / 100) * zoom - 0.5) / (zoom - 1) * 100));
  return (
    `background-image:url('${safe}');background-size:${(zoom * 100).toFixed(2)}% ${(zoom * 100).toFixed(2)}%;` +
    `background-position:${px.toFixed(2)}% ${py.toFixed(2)}%`
  );
}

function issueNumber() {
  const now = new Date();
  const start = Date.UTC(now.getFullYear(), 0, 1);
  return String(Math.floor((Date.now() - start) / 86400000) + 1).padStart(3, '0');
}

const CAT_LABEL = {
  vc: 'VICE CHANCELLOR',
  faculty: 'FACULTY',
  admission: 'ADMISSIONS',
  result: 'RESULTS',
  event: 'EVENTS',
  notice: 'NOTICE',
  general: 'CAMPUS NEWS'
};

const CAT_LABEL_UR = {
  vc: 'وائس چانسلر',
  faculty: 'فیکلٹی',
  admission: 'داخلہ',
  result: 'نتائج',
  event: 'تقریب',
  notice: 'نوٹس',
  general: 'کیمپس خبریں'
};

function urduShortDate(iso) {
  const d = new Date(iso || Date.now());
  if (isNaN(d)) return '';
  return d.getDate() + ' ' + UR_MONTHS[d.getMonth()];
}

function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clip(str, n) {
  const s = String(str || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s;
}

function plain(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * News bodies often start with the same sentence as the headline. Poster
 * layouts need a short, readable deck — not a copy of the headline — so we
 * drop paragraphs that repeat the heading and keep the first useful ones.
 */
function summaryText(item, title, max) {
  const raw = String((item && (item.body || item.excerpt || item.summary)) || '');
  const heading = plain(title).toLowerCase();
  const headingStart = heading.slice(0, Math.min(70, heading.length));
  const parts = raw
    .split(/\n{2,}|\r?\n/)
    .map(plain)
    .filter(Boolean);
  const useful = parts.filter((p) => {
    const low = p.toLowerCase();
    if (!headingStart) return true;
    if (low === heading) return false;
    if (low.startsWith(headingStart)) return false;
    return true;
  });
  const text = useful.join(' ') || parts.join(' ') || '';
  return clip(text, max || 160);
}

function absUrl(url, baseUrl) {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/')) return baseUrl.replace(/\/+$/, '') + url;
  return url;
}

/**
 * Small picture slot used by the weekly and column newspaper templates.
 * It honours the same crop metadata as the large lead picture, so framing a
 * story visibly changes every template that shows that story's picture.
 */
function pictureThumb(o, item, size, radius, index) {
  const r = radius === undefined ? 10 : radius;
  const box =
    'width:' + size + 'px;height:' + size + 'px;flex:0 0 ' + size + 'px;' +
    'border-radius:' + r + 'px;overflow:hidden;';
  const image = absUrl(item.image, o.baseUrl);
  if (!image) {
    const inner = Math.max(18, size - 14);
    return (
      '<div' + picAttrs('', null, index) + ' style="' + box + 'background:rgba(255,255,255,.07);display:flex;align-items:center;justify-content:center">' +
      '<img src="' + esc(o.logoUrl) + '" alt="" style="width:' + inner + 'px;height:' + inner + 'px;object-fit:contain;opacity:.72" />' +
      '</div>'
    );
  }
  return '<div' + picAttrs(image, item.crop, index, item.id) + ' style="' + box + bgStyle(image) + '"></div>';
}

/**
 * data-* attributes that tell frameScript() how a picture must be framed.
 * data-pic is the story's position, so the editor can open the crop tool with
 * the exact shape the poster gives that slot.
 */
function picAttrs(url, crop, index, id) {
  let out = ' data-pic="' + (Number(index) || 0) + '"';
  if (id) out += ' data-story-id="' + esc(id) + '"';
  if (!url) return out;
  out += ' data-crop-src="' + esc(url) + '"';
  const c = crop || {};
  const zoom = Number(c.zoom);
  if (!isFinite(zoom) || zoom <= 1.001) return out;
  const clamp = (v, d) => Math.max(0, Math.min(100, isFinite(Number(v)) ? Number(v) : d));
  const z = Math.max(1, Math.min(4, zoom));
  return out + ' data-crop="' + z + ',' + clamp(c.x, 50) + ',' + clamp(c.y, 50) + '"';
}

/**
 * Places every framed picture with exact pixel maths: the picture keeps its
 * aspect ratio, is scaled to cover the slot times the zoom, and is moved so
 * the chosen focal point sits in the middle. This is the same formula the crop
 * editor draws with, so the poster shows exactly the framing that was chosen.
 */
function frameScript() {
  const js = [
    '(function(){',
    'function num(v,d){var n=parseFloat(v);return isFinite(n)?n:d}',
    'function frame(el){',
    'var spec=el.getAttribute("data-crop"),src=el.getAttribute("data-crop-src");',
    'if(!spec||!src)return;',
    'var p=spec.split(",");',
    'var z=Math.min(4,Math.max(1,num(p[0],1)));',
    'var fx=Math.min(100,Math.max(0,num(p[1],50)));',
    'var fy=Math.min(100,Math.max(0,num(p[2],50)));',
    'var cw=el.clientWidth,ch=el.clientHeight;',
    'if(!cw||!ch)return;',
    'var probe=new Image();',
    'probe.onload=function(){',
    'var iw=probe.naturalWidth,ih=probe.naturalHeight;',
    'if(!iw||!ih)return;',
    'var s=Math.max(cw/iw,ch/ih)*z;',
    'var dw=iw*s,dh=ih*s;',
    'var dx=Math.min(0,Math.max(cw-dw,cw/2-(fx/100)*dw));',
    'var dy=Math.min(0,Math.max(ch-dh,ch/2-(fy/100)*dh));',
    'el.style.backgroundSize=dw.toFixed(2)+"px "+dh.toFixed(2)+"px";',
    'el.style.backgroundPosition=dx.toFixed(2)+"px "+dy.toFixed(2)+"px";',
    '};',
    'probe.src=src;',
    '}',
    'function run(){var l=document.querySelectorAll("[data-crop]");for(var i=0;i<l.length;i++)frame(l[i])}',
    'if(document.readyState==="complete")run();else window.addEventListener("load",run);',
    'window.addEventListener("resize",run);',
    'setTimeout(run,400);',
    '})();'
  ].join('');
  return '<script>' + js + '<' + '/script>';
}

function findBrowser() {
  const candidates = [
    process.env.BROWSER_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean);

  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function execFileAsync(cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeout || 60000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(err);
      resolve({ stdout, stderr });
    });
  });
}

/* ------------------------------------------------------------------ *
 *  HTML templates
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 *  Style presets — a template gives the structure, a style gives the
 *  colours and the accent. baseCss() takes the preset so every layout
 *  (masbat, weekly, spotlight, single, grid) reskins in one place.
 * ------------------------------------------------------------------ */

const STYLES = {
  bzu: {
    label: 'BZU Classic',
    note: 'Navy + gold. The newsroom default.',
    bg: '#0b1440',
    bg2: '#22318a',
    accent: '#e0bc68',
    accentSoft: '#f0d79a',
    accentInk: '#241a00',
    glow: 'rgba(201,163,73,.20)',
    glow2: 'rgba(34,49,138,.55)',
    topBar: 'linear-gradient(90deg,#c9a349,#f0d79a 45%,#c9a349)',
    panel: '#17236b'
  },
  midnight: {
    label: 'Midnight Ink',
    note: 'Near-black print look, amber accent.',
    bg: '#0a0c14',
    bg2: '#1b2130',
    accent: '#f2b544',
    accentSoft: '#ffd98a',
    accentInk: '#1a1204',
    glow: 'rgba(242,181,68,.18)',
    glow2: 'rgba(62,74,110,.45)',
    topBar: 'linear-gradient(90deg,#f2b544,#ffe9b8 50%,#f2b544)',
    panel: '#141a26'
  },
  emerald: {
    label: 'Emerald Campus',
    note: 'Academic green with gold.',
    bg: '#04251d',
    bg2: '#0d5240',
    accent: '#e8cf7a',
    accentSoft: '#f7e9b4',
    accentInk: '#10240f',
    glow: 'rgba(232,207,122,.18)',
    glow2: 'rgba(13,82,64,.55)',
    topBar: 'linear-gradient(90deg,#c8a83c,#f4e3a1 50%,#c8a83c)',
    panel: '#0a3b30'
  },
  maroon: {
    label: 'Maroon Press',
    note: 'Deep red masthead, cream accent.',
    bg: '#2a0a12',
    bg2: '#6b1024',
    accent: '#f3d9a4',
    accentSoft: '#fff0d2',
    accentInk: '#2a0a12',
    glow: 'rgba(243,217,164,.16)',
    glow2: 'rgba(107,16,36,.5)',
    topBar: 'linear-gradient(90deg,#a8203c,#f3d9a4 50%,#a8203c)',
    panel: '#4a0d1c'
  },
  slate: {
    label: 'Slate Pro',
    note: 'Neutral grey, ice-blue accent.',
    bg: '#0d1219',
    bg2: '#334155',
    accent: '#7dd3fc',
    accentSoft: '#cfeeff',
    accentInk: '#062431',
    glow: 'rgba(125,211,252,.16)',
    glow2: 'rgba(51,65,85,.5)',
    topBar: 'linear-gradient(90deg,#38bdf8,#e0f2fe 50%,#38bdf8)',
    panel: '#1b2533'
  },
  royal: {
    label: 'Royal Purple',
    note: 'Violet with soft gold type.',
    bg: '#1a0b2e',
    bg2: '#4c1d95',
    accent: '#f5d089',
    accentSoft: '#ffeab8',
    accentInk: '#24123d',
    glow: 'rgba(245,208,137,.16)',
    glow2: 'rgba(76,29,149,.5)',
    topBar: 'linear-gradient(90deg,#c084fc,#f5d089 55%,#c084fc)',
    panel: '#301252'
  }
};

const STYLE_KEYS = Object.keys(STYLES);

function resolveStyle(id) {
  const key = STYLE_KEYS.includes(id) ? id : 'bzu';
  return Object.assign({ key }, STYLES[key]);
}

/** #rrggbb -> rgba(r,g,b,a) so presets can use flat hex colours. */
function hexA(hex, alpha) {
  const h = String(hex || '#000').replace('#', '');
  const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const r = parseInt(n.slice(0, 2), 16) || 0;
  const g = parseInt(n.slice(2, 4), 16) || 0;
  const b = parseInt(n.slice(4, 6), 16) || 0;
  return `rgba(${r},${g},${b},${alpha})`;
}

function baseCss(styleId) {
  const s = resolveStyle(styleId);
  return `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: ${W}px; height: ${H}px; overflow: hidden; }
    body {
      font-family: 'Inter', 'Segoe UI', Arial, sans-serif;
      background: ${s.bg}; color: #fff;
      background-image:
        radial-gradient(90% 55% at 100% 0%, ${s.glow}, transparent 60%),
        radial-gradient(70% 50% at 0% 100%, ${s.glow2}, transparent 65%);
      -webkit-font-smoothing: antialiased;
    }
    .page { position: relative; width: ${W}px; height: ${H}px; padding: 56px 60px 0; display: flex; flex-direction: column; }
    .page::before { content:""; position:absolute; left:60px; right:60px; top:0; height:6px;
      background: ${s.topBar}; }
    .topbar { display:flex; align-items:center; gap:18px; }
    .crest { width:82px; height:82px; object-fit:contain; background:#fff; border-radius:50%; padding:7px; flex:0 0 auto; }
    .brandbox { display:flex; flex-direction:column; }
    .brand { font-size:38px; font-weight:800; letter-spacing:-1.6px; line-height:1; }
    .brand span { color:${s.accent}; }
    .brandsub { font-size:13px; letter-spacing:2.6px; text-transform:uppercase; color:rgba(255,255,255,.6); margin-top:8px; }
    .topright { margin-left:auto; text-align:right; }
    .live { display:inline-flex; align-items:center; gap:8px; font-size:13px; font-weight:800; letter-spacing:2px; color:${s.accent}; }
    .live i { width:9px; height:9px; border-radius:50%; background:#ff5c5c; display:block; }
    .date { font-size:14px; color:rgba(255,255,255,.62); margin-top:8px; }
    .rule { height:1px; background:rgba(255,255,255,.14); margin:30px 0 26px; }
    .kicker { color:${s.accent}; font-size:14px; font-weight:800; letter-spacing:4px; text-transform:uppercase; }
    .kicker.ur { font-family:'Noto Nastaliq Urdu',serif; letter-spacing:0; font-size:19px; font-weight:400; }
    .headline { font-size:64px; line-height:1.06; font-weight:800; letter-spacing:-2.4px; margin-top:14px; }
    .headline.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:52px; line-height:1.6; letter-spacing:0; font-weight:400; }
    .subtitle { font-size:21px; line-height:1.5; color:rgba(255,255,255,.72); margin-top:16px; max-width:880px; }
    .subtitle.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:24px; line-height:2; }
    .pill { display:inline-flex; align-items:center; height:30px; padding:0 13px; border-radius:999px;
      font-size:11px; font-weight:800; letter-spacing:1.4px; background:${hexA(s.accent, 0.16)};
      color:${s.accentSoft}; border:1px solid ${hexA(s.accent, 0.4)}; }
    .pill.solid { background:${s.accent}; color:${s.accentInk}; border-color:${s.accent}; }
    .footer { margin-top:auto; height:112px; border-top:1px solid rgba(255,255,255,.14);
      display:flex; align-items:center; gap:18px; }
    .footer .mini { width:54px; height:54px; object-fit:contain; background:#fff; border-radius:50%; padding:4px; flex:0 0 auto; }
    .footer-brand { min-width:0; }
    .footer strong { display:block; font-size:19px; letter-spacing:-.4px; }
    .footer small { display:block; font-size:12.5px; color:rgba(255,255,255,.55); margin-top:4px; }
    .footer .right { margin-left:auto; text-align:right; font-size:13px; color:${s.accent}; font-weight:700; letter-spacing:.4px; }
    .item-title { font-size:23px; font-weight:700; line-height:1.32; letter-spacing:-.3px; }
    .item-title.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:25px; line-height:1.9; font-weight:400; }
    .num { font-size:20px; font-weight:800; color:${s.accent}; font-variant-numeric:tabular-nums; min-width:44px; }
  `;
}

function commonHeader(o) {
  return `
    <div class="topbar">
      <img class="crest" src="${esc(o.logoUrl)}" alt="BZU" />
      <div class="brandbox">
        <div class="brand">BZU <span>Live</span></div>
        <div class="brandsub">Bahauddin Zakariya University · Multan</div>
      </div>
      <div class="topright">
        <span class="live"><i></i> BZU LIVE</span>
        <div class="date">${esc(o.dateLabel || '')}</div>
      </div>
    </div>
    <div class="rule"></div>
  `;
}

function commonFooter(o) {
  return `
    <div class="footer">
      <img class="mini" src="${esc(o.logoUrl)}" alt="BZU" />
      <div class="footer-brand">
        <strong>${esc(o.footerTitle || 'BZU Live Newsroom')}</strong>
        <small>${esc(o.footerSub || 'Bahauddin Zakariya University, Multan · Since 1975')}</small>
      </div>
      <div class="right">${esc(o.footerBadge || 'bzu.edu.pk')}</div>
    </div>
  `;
}

function weeklyTemplate(o) {
  const items = o.items.slice(0, 8);
  const vc = items.find((x) => x.category === 'vc');
  const rest = items.filter((x) => x !== vc).slice(0, vc ? 6 : 7);

  const vcBlock = vc
    ? `
      <div style="background:linear-gradient(120deg,rgba(224,188,104,.20),rgba(255,255,255,.05));
                  border:1px solid rgba(224,188,104,.42); border-radius:20px; padding:18px 22px; margin-bottom:18px;">
        <div style="display:flex;align-items:center;gap:16px">
          ${pictureThumb(o, vc, 64, 12, items.indexOf(vc))}
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px">
              <span class="pill solid">VICE CHANCELLOR</span>
              <span style="font-size:12px;color:rgba(255,255,255,.55)">وائس چانسلر</span>
            </div>
            <div class="item-title ${vc.lang === 'ur' ? 'ur' : ''}" dir="${vc.lang === 'ur' ? 'rtl' : 'ltr'}">
              ${esc(clip(vc.title, vc.lang === 'ur' ? 110 : 125))}
            </div>
          </div>
        </div>
      </div>`
    : '';

  const rows = rest
    .map(
      (it, i) => `
        <div style="display:flex;gap:12px;align-items:flex-start;padding:11px 0;border-bottom:1px solid rgba(255,255,255,.10);">
          <span class="num">${String(i + 1).padStart(2, '0')}</span>
          ${pictureThumb(o, it, 56, 10, items.indexOf(it))}
          <div style="min-width:0;flex:1">
            <div style="font-size:10.5px;font-weight:800;letter-spacing:1.6px;color:#e0bc68;margin-bottom:5px">
              ${esc(CAT_LABEL[it.category] || 'CAMPUS NEWS')}
            </div>
            <div class="item-title ${it.lang === 'ur' ? 'ur' : ''}" dir="${it.lang === 'ur' ? 'rtl' : 'ltr'}">
              ${esc(clip(it.title, it.lang === 'ur' ? 95 : 112))}
            </div>
          </div>
        </div>`
    )
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8" />
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&family=Noto+Nastaliq+Urdu:wght@400;600&display=swap" rel="stylesheet" />
    <style>${baseCss(o.style)}</style></head><body><div class="page">
      ${commonHeader(o)}
      <div class="kicker"><span dir="rtl" style="display:inline-block;font-family:'Noto Nastaliq Urdu',serif;font-size:18px;letter-spacing:0">ہفتہ وار خبریں</span> &nbsp;·&nbsp; WEEKLY ROUNDUP</div>
      <div class="headline ${o.titleUr ? 'ur' : ''}" dir="${o.titleUr ? 'rtl' : 'ltr'}">${esc(clip(o.title || 'BZU Weekly', 42))}</div>
      ${o.subtitle ? `<div class="subtitle ${o.subtitleUr ? 'ur' : ''}" dir="${o.subtitleUr ? 'rtl' : 'ltr'}">${esc(clip(o.subtitle, 150))}</div>` : ''}
      <div style="height:26px"></div>
      ${vcBlock}
      <div style="flex:1;min-height:0">${rows}</div>
      <div style="display:flex;gap:14px;margin-top:22px">
        <div style="flex:1;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:16px 20px">
          <div style="font-size:34px;font-weight:800;color:#e0bc68;line-height:1">${items.length}</div>
          <div style="font-size:10.5px;letter-spacing:1.6px;color:rgba(255,255,255,.55);margin-top:8px">STORIES THIS WEEK</div>
        </div>
        <div style="flex:1;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:16px 20px">
          <div style="font-size:34px;font-weight:800;color:#e0bc68;line-height:1">${items.filter((x) => x.category === 'vc').length}</div>
          <div style="font-size:10.5px;letter-spacing:1.6px;color:rgba(255,255,255,.55);margin-top:8px">VC UPDATES</div>
        </div>
        <div style="flex:1;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:16px 20px">
          <div style="font-size:34px;font-weight:800;color:#e0bc68;line-height:1">${new Set(items.map((x) => x.category)).size}</div>
          <div style="font-size:10.5px;letter-spacing:1.6px;color:rgba(255,255,255,.55);margin-top:8px">CATEGORIES</div>
        </div>
      </div>
      ${commonFooter(o)}
    </div></body></html>`;
}

function spotlightTemplate(o) {
  const main = o.items[0] || { title: o.title || 'BZU News', category: 'vc', lang: 'en' };
  const extras = o.items.slice(1, 5);
  const image = absUrl(main.image, o.baseUrl);
  const st = resolveStyle(o.style);
  const p = st.panel;

  return `<!doctype html><html><head><meta charset="utf-8" />
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&family=Noto+Nastaliq+Urdu:wght@400;600&display=swap" rel="stylesheet" />
    <style>${baseCss(o.style)}</style></head><body><div class="page">
      ${commonHeader(o)}
      <div style="display:flex;gap:14px;align-items:center;margin-bottom:22px">
        <span class="pill solid">VICE CHANCELLOR</span><span class="kicker">OFFICE OF THE VC</span>
      </div>
      <div class="headline ${main.lang === 'ur' ? 'ur' : ''}" dir="${main.lang === 'ur' ? 'rtl' : 'ltr'}" style="font-size:58px">
        ${esc(clip(main.title, main.lang === 'ur' ? 120 : 130))}
      </div>
      ${main.body ? `<div class="subtitle ${main.lang === 'ur' ? 'ur' : ''}" dir="${main.lang === 'ur' ? 'rtl' : 'ltr'}">${esc(clip(main.body, 260))}</div>` : ''}
      <div style="height:26px"></div>
      ${
        image
          ? `<div${picAttrs(image, main.crop, 0, main.id)} style="height:390px;border-radius:20px;overflow:hidden;background:${p};${bgStyle(image)};border:1px solid rgba(255,255,255,.14)"></div>`
          : `<div style="height:390px;border-radius:20px;background:radial-gradient(circle at 70% 20%,${hexA(st.accent,.22)},transparent 55%),${p};display:flex;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,.12)">
               <div style="font-size:120px;font-weight:800;color:rgba(255,255,255,.12);letter-spacing:-8px">BZU</div>
             </div>`
      }
      <div style="height:22px"></div>
      ${
        extras.length
          ? `<div style="display:flex;gap:14px;flex-wrap:wrap">${extras
              .map(
                (x) =>
                  `<span class="pill">${esc(CAT_LABEL[x.category] || 'NEWS')} · ${esc(clip(x.title, 34))}</span>`
              )
              .join('')}</div>`
          : ''
      }
      ${commonFooter(o)}
    </div></body></html>`;
}

function singleTemplate(o) {
  const main = o.items[0] || { title: o.title || 'BZU News', body: o.subtitle || '', lang: 'en' };
  const image = absUrl(main.image, o.baseUrl);
  const st = resolveStyle(o.style);
  const p = st.panel;
  return `<!doctype html><html><head><meta charset="utf-8" />
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&family=Noto+Nastaliq+Urdu:wght@400;600&display=swap" rel="stylesheet" />
    <style>${baseCss(o.style)}</style></head><body><div class="page" style="padding-top:48px">
      ${commonHeader(o)}
      <div style="display:flex;gap:12px;margin-bottom:20px">
        <span class="pill solid">${esc(CAT_LABEL[main.category] || 'CAMPUS NEWS')}</span>
        <span class="pill">${main.lang === 'ur' ? 'اردو' : 'ENGLISH'}</span>
      </div>
      ${
        image
          ? `<div${picAttrs(image, main.crop, 0, main.id)} style="height:470px;border-radius:22px;overflow:hidden;background:${p};${bgStyle(image)};border:1px solid rgba(255,255,255,.14)"></div>`
          : `<div style="height:300px;border-radius:22px;background:linear-gradient(135deg,${p},${st.bg});display:flex;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,.12)">
               <div style="font-size:110px;font-weight:800;color:rgba(255,255,255,.12);letter-spacing:-7px">BZU LIVE</div>
             </div>`
      }
      <div style="height:30px"></div>
      <div class="headline ${main.lang === 'ur' ? 'ur' : ''}" dir="${main.lang === 'ur' ? 'rtl' : 'ltr'}" style="font-size:${main.lang === 'ur' ? 46 : 52}px">
        ${esc(clip(main.title, main.lang === 'ur' ? 120 : 135))}
      </div>
      <div style="height:18px"></div>
      <div class="subtitle ${main.lang === 'ur' ? 'ur' : ''}" dir="${main.lang === 'ur' ? 'rtl' : 'ltr'}" style="font-size:19px">
        ${esc(clip(main.body || main.excerpt || '', 420))}
      </div>
      ${commonFooter(o)}
    </div></body></html>`;
}

function gridTemplate(o) {
  const items = o.items.slice(0, 8);
  const st = resolveStyle(o.style);
  const p = st.panel;
  // Seven or eight stories make four rows; tighten the cards so the wall
  // always stops above the footer instead of running off the page.
  const tight = items.length > 6;
  const cardH = tight ? 202 : 242;
  const titleSize = tight ? 18 : 20;
  const cards = items
    .map((it, i) => {
      const image = absUrl(it.image, o.baseUrl);
      return `
        <div style="height:${cardH}px;border-radius:18px;overflow:hidden;position:relative;border:1px solid rgba(255,255,255,.14);
                    background:${image ? p : `linear-gradient(140deg,${p},${st.bg})`};">
          ${
            image
              ? `<div${picAttrs(image, it.crop, i, it.id)} style="position:absolute;inset:0;${bgStyle(image)};opacity:.72"></div>`
              : ''
          }
          <div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(7,13,46,.64) 0%,rgba(7,13,46,.10) 30%,rgba(7,13,46,.72) 62%,rgba(7,13,46,.97) 100%)"></div>
          <div style="position:relative;padding:20px;height:100%;display:flex;flex-direction:column">
            <span style="font-size:10px;font-weight:800;letter-spacing:1.5px;color:#e0bc68;text-shadow:0 2px 8px rgba(0,0,0,.8)">${esc(CAT_LABEL[it.category] || 'NEWS')}</span>
            <div class="item-title ${it.lang === 'ur' ? 'ur' : ''}" dir="${it.lang === 'ur' ? 'rtl' : 'ltr'}"
                 style="font-size:${titleSize}px;margin-top:auto;text-shadow:0 2px 10px rgba(0,0,0,.62);${it.lang === 'ur' ? 'line-height:1.7' : ''}">
              ${esc(clip(it.title, it.lang === 'ur' ? 75 : 88))}
            </div>
            <div style="font-size:11px;color:rgba(255,255,255,.62);margin-top:10px;text-shadow:0 1px 5px rgba(0,0,0,.7)">${String(i + 1).padStart(2, '0')} · BZU LIVE</div>
          </div>
        </div>`;
    })
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8" />
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&family=Noto+Nastaliq+Urdu:wght@400;600&display=swap" rel="stylesheet" />
    <style>${baseCss(o.style)}</style></head><body><div class="page">
      ${commonHeader(o)}
      <div class="kicker">TOP STORIES · ٹاپ اسٹوریز</div>
      <div class="headline" style="font-size:52px">${esc(clip(o.title || 'This Week at BZU', 38))}</div>
      <div style="height:24px"></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;flex:1;min-height:0;align-content:start">${cards}</div>
      ${commonFooter(o)}
    </div></body></html>`;
}

/* ------------------------------------------------------------------ *
 *  Daily news-sheet template — modelled on the Masbat Media layout
 * ------------------------------------------------------------------ */

function masbatCss() {
  return `
    * { box-sizing:border-box; margin:0; padding:0; }
    html, body { width:${W}px; height:${H}px; overflow:hidden; }
    body { font-family:'Inter','Segoe UI',Arial,sans-serif; background:#0b1f6b; color:#fff; -webkit-font-smoothing:antialiased; }

    /* Brand page shell — royal blue #14328d is the poster's signature colour */
    .mpage { width:${W}px; height:${H}px; display:flex; flex-direction:column; overflow:hidden;
      background:
        radial-gradient(54% 26% at 50% -6%, rgba(46,96,214,.52), transparent 72%),
        radial-gradient(92% 38% at 50% 104%, rgba(20,50,141,.94), transparent 70%),
        linear-gradient(180deg,#081750 0%,#0d2472 34%,#14328d 100%); }

    /* Masthead */
    .mhead { height:132px; flex:0 0 132px; display:flex; align-items:center; gap:20px; padding:0 36px; position:relative;
      background: radial-gradient(64% 150% at 10% 42%, rgba(58,122,244,.52), transparent 60%),
                  linear-gradient(100deg,#0f2a86 0%,#14328d 50%,#14328d 100%);
      box-shadow:0 14px 34px rgba(0,0,0,.20); }
    .mhead::after { content:""; position:absolute; left:0; right:0; bottom:0; height:4px;
      background:linear-gradient(90deg,#b8892f,#f5db99 42%,#e0bc68 70%,#b8892f); }
    .mhead-brand { display:flex; align-items:center; gap:16px; min-width:0; }
    .mcrest { width:92px; height:92px; flex:0 0 92px; object-fit:contain; background:#fff; border-radius:50%;
      padding:6px; box-shadow:0 8px 20px rgba(0,0,0,.32), 0 0 0 3px rgba(224,188,104,.55); }
    .mhead-name { min-width:0; display:flex; flex-direction:column; gap:6px; color:#fff; }
    .mhead-name strong { font-size:21px; font-weight:900; line-height:1.16; letter-spacing:.6px; }
    .mhead-name strong.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:27px; font-weight:600; line-height:1.6; letter-spacing:0; }
    .mhead-name span { font-size:10px; letter-spacing:2.2px; color:#e0bc68; text-transform:uppercase; }
    .mhead-name span.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:13.5px; letter-spacing:0; text-transform:none; line-height:1.7; }
    .mhead-right { margin-left:auto; flex:0 0 auto; display:flex; align-items:center; }
    .mhead-logo { display:flex; align-items:center; }
    .mhead-logo img { height:42px; width:auto; display:block; filter:drop-shadow(0 8px 20px rgba(0,0,0,.45)); }

    /* Lead story */
    .mlead { margin:16px 18px 12px; background:#fff; color:#111; border-radius:12px; overflow:hidden;
      height:310px; flex:0 0 310px; display:flex; flex-direction:row-reverse;
      box-shadow:0 10px 30px rgba(0,0,0,.26); position:relative; }
    .mpage.solo .mlead { flex:0 0 640px; height:640px; margin:auto 18px; }
    .mpage.solo .mlead-photo { width:44%; flex-basis:44%; }
    .mpage.solo .mlead-text { padding:34px 34px 30px; }
    .mpage.few .mlead { flex:0 0 var(--lead-h); height:var(--lead-h); }
    .mlead-text { flex:1; min-width:0; padding:22px 24px 18px; display:flex; flex-direction:column; justify-content:center; }
    .mlead-red { color:#d81b2d; font-size:35px; line-height:1.24; font-weight:800; letter-spacing:-.6px; }
    .mlead-red.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:35px; line-height:1.8; font-weight:400; letter-spacing:0; }
    .mlead-blue { color:#12308a; font-size:19px; line-height:1.5; font-weight:600; margin-top:10px; }
    .mlead-blue.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:22px; line-height:1.95; font-weight:400; }
    .mlead-desc { color:#4a4f5c; font-size:13.5px; line-height:1.6; margin-top:8px; }
    .mlead-desc.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:16px; line-height:2; }
    .mlead-photo { width:330px; flex:0 0 330px; position:relative; background-color:#12308a;
      background-size:cover; background-position:center; border-right:3px solid #e0bc68;
      display:flex; align-items:center; justify-content:center; overflow:hidden; }
    .mlead-photo .logo-fallback { width:100%; height:100%; display:flex; flex-direction:column;
      align-items:center; justify-content:center; gap:16px;
      background:
        radial-gradient(circle at 50% 32%, rgba(224,188,104,.34), transparent 56%),
        linear-gradient(155deg,#1b3a9e,#0a1a5e 72%); }
    .mlead-photo .logo-fallback img { width:176px; height:176px; object-fit:contain; background:#fff;
      border-radius:50%; padding:12px; box-shadow:0 12px 34px rgba(0,0,0,.35), 0 0 0 6px rgba(224,188,104,.22); }
    .mlead-photo .logo-fallback span { font-size:17px; font-weight:800; letter-spacing:3px; color:#e0bc68; }

    /* Section ribbon */
    .mribbon { height:62px; flex:0 0 62px; margin:0 18px; display:flex; align-items:center; justify-content:center; gap:14px;
      background:linear-gradient(90deg,#0a1652,#1b3ea6 50%,#0a1652);
      clip-path:polygon(0 0,100% 0,98.6% 100%,1.4% 100%);
      font-family:'Noto Nastaliq Urdu',serif; font-size:28px; color:#fff; position:relative; }
    .mribbon::before { content:""; width:7px; height:7px; flex:0 0 7px; border-radius:50%; background:#e0bc68;
      box-shadow:0 0 0 4px rgba(224,188,104,.18); }

    /* News list — one row per story */
    .mgrid { margin:10px 18px 10px; background:#fff; display:flex; flex-direction:column;
      flex:1 1 auto; min-height:0;
      box-shadow:0 10px 26px rgba(0,0,0,.22); border-radius:10px; overflow:hidden; }
    .mcell { flex:1 1 0; display:flex; align-items:center; gap:18px; padding:12px 20px; overflow:hidden;
      min-height:0; border-bottom:1px solid #e2e7f2; }
    .mcell:last-child { border-bottom:0; }
    .mgrid.fixed { flex:0 0 auto; }
    .mgrid.fixed .mcell { flex:0 0 var(--row-h); height:var(--row-h); }
    .mthumb { width:230px; flex:0 0 230px; height:100%; max-height:160px; align-self:center;
      background-color:#dbe3f5; background-size:cover;
      background-position:center; border-radius:9px; display:flex; align-items:center; justify-content:center;
      overflow:hidden; position:relative; box-shadow:0 4px 12px rgba(10,25,90,.16); }
    .mthumb::after { content:""; position:absolute; inset:0; border:1px solid rgba(10,25,90,.08); border-radius:7px; }
    .mthumb.nopic { background:linear-gradient(145deg,#e8eefb,#cfdaf3); }
    .mthumb.nopic img { width:66px; height:66px; object-fit:contain; opacity:.72; }
    .mcell-text { min-width:0; flex:1; display:flex; flex-direction:column; justify-content:center; text-align:right; }
    .mcell-title { color:#0e1a3c; font-size:18px; line-height:1.4; font-weight:700;
      display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
    .mcell-title.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:18.5px; line-height:1.8; font-weight:400;
      -webkit-line-clamp:2; }
    .mcell-date { margin-top:5px; color:#7a8299; font-size:10.5px; direction:ltr; }

    /* Keep one-row lists readable when there are only a few, or many, stories. */
    .mgrid.rows-1 .mcell-title { font-size:27px; }
    .mgrid.rows-1 .mcell-title.ur { font-size:28px; }
    .mgrid.rows-2 .mcell-title { font-size:23px; }
    .mgrid.rows-2 .mcell-title.ur { font-size:24px; }
    .mgrid.rows-3 .mcell-title { font-size:21px; }
    .mgrid.rows-3 .mcell-title.ur { font-size:22px; }
    .mgrid.rows-4 .mcell-title { font-size:19.5px; }
    .mgrid.rows-4 .mcell-title.ur { font-size:20px; }
    .mgrid.rows-7 .mcell { gap:13px; padding:8px 15px; }
    .mgrid.rows-7 .mthumb { width:140px; flex-basis:140px; max-height:96px; }
    .mgrid.rows-7 .mcell-title { font-size:16.5px; }
    .mgrid.rows-7 .mcell-title.ur { font-size:17px; }
    .mgrid.rows-8 .mcell { gap:12px; padding:7px 14px; }
    .mgrid.rows-8 .mthumb { width:124px; flex-basis:124px; max-height:80px; }
    .mgrid.rows-8 .mcell-title { font-size:15.5px; }
    .mgrid.rows-8 .mcell-title.ur { font-size:16px; }
    .mgrid.rows-7 .mcell-date,
    .mgrid.rows-8 .mcell-date { margin-top:3px; font-size:9.5px; }
    .mgrid.rows-9 .mcell,
    .mgrid.rows-10 .mcell { gap:11px; padding:5px 13px; }
    .mgrid.rows-9 .mthumb { width:106px; flex-basis:106px; max-height:62px; }
    .mgrid.rows-10 .mthumb { width:96px; flex-basis:96px; max-height:54px; }
    .mgrid.rows-9 .mcell-title { font-size:14.5px; line-height:1.35; }
    .mgrid.rows-9 .mcell-title.ur { font-size:15px; line-height:1.65; }
    .mgrid.rows-10 .mcell-title { font-size:13.5px; line-height:1.35; }
    .mgrid.rows-10 .mcell-title.ur { font-size:14px; line-height:1.65; }
    .mgrid.rows-9 .mcell-date,
    .mgrid.rows-10 .mcell-date { margin-top:2px; font-size:9px; }

    /* Brand sign-off */
    .mfoot { height:186px; flex:0 0 186px; margin:0 18px 16px; display:flex; align-items:center; gap:20px; padding:0 24px;
      background:linear-gradient(115deg,#0a1a5e 0%,#14328d 58%,#0d2472 100%);
      border-radius:12px; border-top:3px solid #e0bc68; box-shadow:0 12px 28px rgba(0,0,0,.26);
      position:relative; overflow:hidden; }
    .mfoot::after { content:""; position:absolute; right:-70px; top:-96px; width:330px; height:330px; border-radius:50%;
      background:radial-gradient(circle,rgba(58,122,244,.34),transparent 62%); }
    .mfoot-social { display:flex; flex-direction:column; gap:8px; flex:0 0 auto; position:relative; z-index:1; }
    .mfoot-social .hd { font-size:8.5px; letter-spacing:2.6px; color:#f5db99; text-transform:uppercase; }
    .msoc { display:flex; align-items:center; gap:9px; }
    .msoc .ic { width:28px; height:28px; flex:0 0 28px; border-radius:8px; background:#fff; color:#14328d;
      display:flex; align-items:center; justify-content:center; box-shadow:0 3px 10px rgba(0,0,0,.28); }
    .msoc .ic svg { width:17px; height:17px; display:block; }
    .msoc span { font-size:10.5px; font-weight:600; color:#fff; letter-spacing:.2px; white-space:nowrap; }
    .msep { width:1px; height:92px; flex:0 0 1px; position:relative; z-index:1;
      background:linear-gradient(180deg,transparent,rgba(224,188,104,.75),transparent); }
    .mfoot-note { flex:1 1 auto; min-width:0; text-align:right; position:relative; z-index:1; }
    .mfoot-note strong { display:block; font-size:18px; letter-spacing:2px; color:#f7cf4d; }
    .mfoot-note span { display:block; font-size:11px; letter-spacing:2.3px; color:rgba(255,255,255,.62);
      margin-top:9px; text-transform:uppercase; }
    /* English / as-written modes keep the same newspaper furniture but read LTR. */
    .mpage.en .mcell-text { text-align:left; }
    .mpage.en .mcell { flex-direction:row-reverse; }
    .mpage.en .mcell-title[dir="rtl"] { text-align:right; }
    .mpage.en .mcell-date { text-align:left; }
    .mpage.en .mcell-date.ur { text-align:right; }
    .mpage.en .mribbon { font-family:'Inter',sans-serif; font-size:20px; font-weight:800;
      letter-spacing:5px; color:#f7cf4d; }
    .mpage.en .mlead-red { font-size:32px; }
    .mpage.en .mlead-blue { font-size:19px; }
    .mpage.en .mhead-name strong { font-size:17px; letter-spacing:.5px; white-space:nowrap; }
  `;
}

function masbatTemplate(o) {
  const items = o.items.slice(0, 6);
  const lead = items[0] || { title: o.title || 'BZU News', category: 'vc', lang: 'en' };
  const others = items.slice(1, 6);
  const solo = others.length === 0;
  const rowCount = Math.min(others.length, 5);
  const fewRows = rowCount > 0 && rowCount <= 5;
  // For a short list, grow the lead card a little and keep the news rows
  // tidy instead of stretching two or three rows across the whole page.
  const leadHeight = fewRows ? Math.min(560, Math.max(310, 906 - rowCount * 115)) : 310;
  const rowHeight = fewRows ? Math.round((906 - leadHeight) / rowCount) : 0;
  const leadImg = absUrl(lead.image, o.baseUrl);
  const language = o.language === 'en' ? 'en' : 'ur';
  const modeClass = language === 'en' ? 'en' : '';
  const catLabel = (it) => (language === 'ur' ? CAT_LABEL_UR[it.category] : CAT_LABEL[it.category]) || (language === 'ur' ? 'کیمپس خبریں' : 'CAMPUS NEWS');
  const ribbonText = language === 'ur' ? 'آج کی دوسری خبریں' : 'MORE NEWS TODAY';
  const mastheadName = language === 'ur' ? 'بہاؤالدین زکریا یونیورسٹی' : 'BAHAUDDIN ZAKARIYA UNIVERSITY';
  const mastheadSub = language === 'ur'
    ? 'ملتان · بی زی یو لائیو نیوز روم'
    : 'MULTAN · BZU LIVE NEWSROOM';
  const leadTitle = o.leadTitle || lead.title || o.title || 'BZU News';
  const leadRed = lead.lang === 'ur'
    ? esc(clip(leadTitle, 105))
    : esc(clip(leadTitle, 115).toUpperCase());

  const leadSummary = o.leadSubtitle || summaryText(lead, leadTitle, 155);
  const leadDescription = o.description || '';

  const cells = others
    .map((it) => {
      const img = absUrl(it.image, o.baseUrl);
      const ur = it.lang === 'ur';
      return `
        <div class="mcell">
          <div class="mthumb ${img ? '' : 'nopic'}"${picAttrs(img, it.crop, items.indexOf(it), it.id)} ${img ? `style="${bgStyle(img)}"` : ''}>
            ${img ? '' : `<img src="${esc(o.logoUrl)}" alt="BZU" />`}
          </div>
          <div class="mcell-text">
            <div class="mcell-title ${ur ? 'ur' : ''}" dir="${ur ? 'rtl' : 'ltr'}">${esc(clip(it.title, ur ? 84 : 100))}</div>
            <div class="mcell-date ${ur ? 'ur' : ''}">${ur ? urduShortDate(it.publishedAt || Date.now()) : englishDate(it.publishedAt || Date.now(), true)}</div>
          </div>
        </div>`;
    })
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8" />
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800;900&family=Noto+Nastaliq+Urdu:wght@400;600&display=swap" rel="stylesheet" />
    <style>${baseCss(o.style)}${masbatCss()}</style></head><body><div class="mpage ${modeClass} ${solo ? 'solo' : ''} ${fewRows ? 'few' : ''}"${fewRows ? ` style="--lead-h:${leadHeight}px"` : ''}>
      <div class="mhead">
        <div class="mhead-brand">
          <img class="mcrest" src="${esc(o.logoUrl)}" alt="Bahauddin Zakariya University logo" />
          <div class="mhead-name">
            <strong class="${language === 'ur' ? 'ur' : ''}">${mastheadName}</strong>
            <span class="${language === 'ur' ? 'ur' : ''}">${esc(mastheadSub)}</span>
          </div>
        </div>
        <div class="mhead-right">
          <span class="mhead-logo"><img src="${esc(o.wordmarkUrl || o.logoUrl)}" alt="BZU Live" /></span>
        </div>
      </div>
      <div class="mlead">
        <div class="mlead-text">
          <div class="mlead-red ${lead.lang === 'ur' ? 'ur' : ''}" dir="${lead.lang === 'ur' ? 'rtl' : 'ltr'}">${leadRed}</div>
          ${leadSummary ? `<div class="mlead-blue ${lead.lang === 'ur' ? 'ur' : ''}" dir="${lead.lang === 'ur' ? 'rtl' : 'ltr'}">${esc(leadSummary)}</div>` : ''}
          ${leadDescription ? `<div class="mlead-desc ${lead.lang === 'ur' ? 'ur' : ''}" dir="${lead.lang === 'ur' ? 'rtl' : 'ltr'}">${esc(clip(leadDescription, 210))}</div>` : ''}
        </div>
        <div class="mlead-photo"${picAttrs(leadImg, lead.crop, 0, lead.id)} ${leadImg ? `style="${bgStyle(leadImg)}"` : ''}>
          ${
            leadImg
              ? ''
              : `<div class="logo-fallback"><img src="${esc(o.logoUrl)}" alt="Bahauddin Zakariya University" /><span>BZU LIVE</span></div>`
          }
        </div>
      </div>
      ${
        solo
          ? ''
          : `<div class="mribbon">${esc(ribbonText)}</div>
      <div class="mgrid rows-${rowCount} ${fewRows ? 'fixed' : ''}"${fewRows ? ` style="--row-h:${rowHeight}px"` : ''}>${cells}</div>`
      }
      <div class="mfoot">
        <div class="mfoot-social">
          <div class="hd">Follow BZU Live</div>
          <div class="msoc">
            <span class="ic"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.6 21v-7.1h2.5l.4-2.9h-2.9V9.2c0-.85.24-1.43 1.45-1.43h1.55V5.2c-.27-.04-1.2-.12-2.28-.12-2.26 0-3.8 1.38-3.8 3.9v2.02H8v2.9h2.52V21h3.08z"/></svg></span>
            <span>facebook.com/BZUPakistanOfficial</span>
          </div>
          <div class="msoc">
            <span class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="3.6" y="3.6" width="16.8" height="16.8" rx="5.2"/><circle cx="12" cy="12" r="4.05"/><circle cx="17.1" cy="6.9" r="1.15" fill="currentColor" stroke="none"/></svg></span>
            <span>instagram.com/bzu_live</span>
          </div>
          <div class="msoc">
            <span class="ic"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64c.3 0 .58.04.86.13V9.4a6.33 6.33 0 0 0-5.15 1.3 6.34 6.34 0 0 0 4.36 11.13 6.34 6.34 0 0 0 6.34-6.34V9.01a8.16 8.16 0 0 0 4.76 1.52v-3.4a4.85 4.85 0 0 1-.86-.44z"/></svg></span>
            <span>tiktok.com/@mian.salman.fakah</span>
          </div>
        </div>
        <span class="msep"></span>
        <div class="mfoot-note">
          <strong>BZU LIVE NEWSROOM</strong>
          <span>Bahauddin Zakariya University · Multan</span>
        </div>
      </div>
    </div></body></html>`;
}

/* ------------------------------------------------------------------ *
 *  Three-column weekly newspaper sheet
 * ------------------------------------------------------------------ */

function columnCss(styleId) {
  const s = resolveStyle(styleId);
  return `
    * { box-sizing:border-box; margin:0; padding:0; }
    html, body { width:${W}px; height:${H}px; overflow:hidden; }
    body { background:${s.bg}; color:#fff;
      background-image:radial-gradient(80% 45% at 100% 0%,${s.glow},transparent 65%),
                       radial-gradient(60% 40% at 0% 100%,${s.glow2},transparent 70%);
      font-family:'Inter','Segoe UI',Arial,sans-serif; -webkit-font-smoothing:antialiased; }
    .cpage { width:${W}px; height:${H}px; padding:30px 42px 0; display:flex; flex-direction:column; position:relative; }
    .cpage::before { content:""; position:absolute; left:42px; right:42px; top:0; height:6px; background:${s.topBar}; }
    .chead { height:106px; flex:0 0 106px; display:flex; align-items:center; gap:24px; border-bottom:3px solid #e0bc68; }
    .chead img { width:318px; height:auto; max-height:92px; object-fit:contain; object-position:left center; }
    .chead-title { margin-left:auto; text-align:right; }
    .chead-title strong { display:block; font-size:34px; letter-spacing:7px; color:#f7cf4d; line-height:1; }
    .chead-title span { display:block; font-size:10.5px; letter-spacing:2.4px; color:rgba(255,255,255,.62); margin-top:8px; }
    .cstrip { height:38px; flex:0 0 38px; display:flex; align-items:center; gap:14px; padding:0 4px;
      border-bottom:1px solid rgba(224,188,104,.42); font-size:11px; letter-spacing:1.5px; color:rgba(255,255,255,.72); }
    .cstrip b { color:#fff; font-weight:800; }
    .cstrip .gold { color:#f7cf4d; font-weight:800; }
    .cstrip i { width:4px; height:4px; border-radius:50%; background:${s.accent}; display:block; }
    .clead { height:268px; flex:0 0 268px; display:flex; gap:22px; padding:18px 0 16px; border-bottom:1px solid rgba(255,255,255,.14); }
    .clead-photo { width:390px; flex:0 0 390px; border-radius:10px; overflow:hidden; position:relative;
      border:2px solid rgba(224,188,104,.62); background:#14236b; }
    .clead-photo .fallback { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px;
      background:linear-gradient(135deg,#0a1a5e,#1d3a9a); }
    .clead-photo .fallback img { width:118px; height:118px; object-fit:contain; background:#fff; border-radius:50%; padding:8px; }
    .clead-photo .fallback span { font-size:13px; letter-spacing:4px; color:#f7cf4d; font-weight:800; }
    .clead-text { flex:1; min-width:0; display:flex; flex-direction:column; justify-content:center; }
    .clead-tag { display:inline-flex; align-self:flex-start; padding:5px 11px; border-radius:4px; background:#e0bc68;
      color:#0a1a5e; font-size:10px; font-weight:900; letter-spacing:1.8px; }
    .clead-title { font-size:34px; font-weight:800; line-height:1.22; letter-spacing:-.8px; margin-top:12px; }
    .clead-title.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:29px; line-height:1.65; font-weight:400; letter-spacing:0; }
    .clead-summary { font-size:13.5px; line-height:1.55; color:rgba(255,255,255,.74); margin-top:10px; }
    .clead-summary.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:18px; line-height:1.9; }
    .cbody { flex:1; min-height:0; display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:0 22px; padding:16px 0 10px; }
    .ccol { min-width:0; padding:0 18px 0 0; border-right:1px solid rgba(255,255,255,.13); display:flex; flex-direction:column; }
    .ccol:last-child { border-right:0; padding-right:0; }
    .ccol-head { height:28px; flex:0 0 28px; display:flex; align-items:center; font-size:10.5px; font-weight:900;
      letter-spacing:2.4px; color:#f7cf4d; border-bottom:2px solid rgba(224,188,104,.5); margin-bottom:6px; }
    .citem { flex:1 1 0; min-height:0; padding:8px 0 7px; border-bottom:1px dotted rgba(255,255,255,.15); display:flex; flex-direction:column; }
    .citem:last-child { border-bottom:0; }
    .citem-row { display:flex; gap:10px; align-items:flex-start; width:100%; min-width:0; }
    .citem-thumb { width:58px; height:44px; flex:0 0 58px; border-radius:6px; overflow:hidden; background:rgba(255,255,255,.08); display:flex; align-items:center; justify-content:center; }
    .citem-thumb img { width:32px; height:32px; object-fit:contain; opacity:.72; }
    .citem-text { flex:1; min-width:0; display:flex; flex-direction:column; height:100%; }
    .citem-cat { font-size:9px; font-weight:800; letter-spacing:1.5px; color:${s.accent}; }
    .citem-title { font-size:15.5px; font-weight:700; line-height:1.35; margin-top:4px; }
    .citem-title.ur { font-family:'Noto Nastaliq Urdu',serif; font-size:17px; line-height:1.65; font-weight:400; }
    .citem-date { font-size:9.5px; letter-spacing:.9px; color:rgba(255,255,255,.48); margin-top:auto; padding-top:4px; }
    .cfoot { height:146px; flex:0 0 146px; margin:0 -42px; padding:0 42px; display:flex; align-items:center; gap:20px;
      background:linear-gradient(115deg,#0a1a5e,#16338f 62%,#0d2472); border-top:3px solid #e0bc68; }
    .cfoot-brand { flex:1; min-width:0; }
    .cfoot-brand strong { display:block; font-size:20px; letter-spacing:-.4px; }
    .cfoot-brand small { display:block; font-size:11.5px; color:rgba(255,255,255,.62); margin-top:5px; }
    .cfoot-brand em { display:block; font-style:normal; font-size:10px; letter-spacing:2.2px; color:#f7cf4d; margin-top:11px; }
  `;
}

function columnTemplate(o) {
  const language = o.language === 'en' ? 'en' : o.language === 'ur' ? 'ur' : 'auto';
  const ur = (it) => language === 'ur' || (language === 'auto' && (it.lang === 'ur' || translatorLikeUrdu(it.title)));
  const items = o.items.slice(0, 18);
  const lead = items[0] || { title: o.title || 'BZU Weekly News', category: 'vc', lang: 'en' };
  const rest = items.slice(1, 18);
  const leadImg = absUrl(lead.image, o.baseUrl);
  const isUr = ur(lead);
  const label = (it) => {
    const cat = it.category || 'general';
    return (ur(it) ? CAT_LABEL_UR[cat] : CAT_LABEL[cat]) || (ur(it) ? 'کیمپس خبریں' : 'CAMPUS NEWS');
  };
  const colCount = 3;
  const columns = [];
  for (let i = 0; i < colCount; i++) {
    columns.push(rest.filter((_, idx) => idx % colCount === i));
  }
  const colNames =
    language === 'ur'
      ? ['مرکزی خبریں', 'فیکلٹی اور تعلیم', 'کیمپس اپ ڈیٹس']
      : language === 'en'
        ? ['LEAD STORIES', 'FACULTY & ACADEMICS', 'CAMPUS UPDATES']
        : ['TOP STORIES', 'FACULTY & ACADEMICS', 'CAMPUS UPDATES'];

  const columnsHTML = columns
    .map(
      (list, i) => `
        <div class="ccol">
          <div class="ccol-head">${esc(colNames[i])}</div>
          ${
            list.length
              ? list
                  .map(
                    (it) => `
                      <div class="citem">
                        <div class="citem-row">
                          ${pictureThumb(o, it, 58, 6, items.indexOf(it))}
                          <div class="citem-text">
                            <div class="citem-cat">${esc(label(it))}</div>
                            <div class="citem-title ${ur(it) ? 'ur' : ''}" dir="${ur(it) ? 'rtl' : 'ltr'}">${esc(clip(it.title, ur(it) ? 72 : 84))}</div>
                            <div class="citem-date">${esc(englishDate(it.publishedAt || o.dateISO || Date.now(), true))}</div>
                          </div>
                        </div>
                      </div>`
                  )
                  .join('')
              : `<div class="citem"><div class="citem-title" style="color:rgba(255,255,255,.38)">—</div></div>`
          }
        </div>`
    )
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8" />
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800;900&family=Noto+Nastaliq+Urdu:wght@400;600&display=swap" rel="stylesheet" />
    <style>${columnCss(o.style)}</style></head><body><div class="cpage">
      <div class="chead">
        <img src="${esc(o.wordmarkUrl || o.logoUrl)}" alt="BZU Live" />
        <div class="chead-title"><strong>WEEKLY NEWS</strong><span>BAHAUDDIN ZAKARIYA UNIVERSITY · MULTAN</span></div>
      </div>
      <div class="cstrip">
        <b>${esc(englishDate(o.dateISO || Date.now()))}</b><i></i>
        <span class="gold">VICE CHANCELLOR</span><i></i>
        <span>ISSUE <b>${esc(issueNumber())}</b></span><i></i>
        <span>${items.length} STORIES</span>
      </div>
      <div class="clead">
        <div class="clead-photo"${picAttrs(leadImg, lead.crop, 0, lead.id)} ${leadImg ? `style="${bgStyle(leadImg)}"` : ''}>
          ${
            leadImg
              ? ''
              : `<div class="fallback"><img src="${esc(o.logoUrl)}" alt="Bahauddin Zakariya University" /><span>BZU LIVE</span></div>`
          }
        </div>
        <div class="clead-text">
          <span class="clead-tag">${esc(label(lead))}</span>
          <div class="clead-title ${isUr ? 'ur' : ''}" dir="${isUr ? 'rtl' : 'ltr'}">${esc(clip(o.leadTitle || lead.title || o.title || '', isUr ? 155 : 165))}</div>
          ${
            (o.leadSubtitle || summaryText(lead, lead.title, 210))
              ? `<div class="clead-summary ${isUr ? 'ur' : ''}" dir="${isUr ? 'rtl' : 'ltr'}">${esc(clip(o.leadSubtitle || summaryText(lead, lead.title, 210), isUr ? 260 : 285))}</div>`
              : ''
          }
        </div>
      </div>
      <div class="cbody">${columnsHTML}</div>
      <div class="cfoot">
        <div class="cfoot-brand">
          <strong>${esc(o.footerTitle || 'BZU Live Newsroom')}</strong>
          <small>${esc(o.footerSub || 'Bahauddin Zakariya University, Multan')}</small>
          <em>${esc(o.footerBadge || 'bzu.edu.pk')}</em>
        </div>
      </div>
    </div></body></html>`;
}

function translatorLikeUrdu(text) {
  return /[\u0600-\u06FF]/.test(String(text || ''));
}

const TEMPLATES = {
  masbat: masbatTemplate,
  column: columnTemplate,
  weekly: weeklyTemplate,
  spotlight: spotlightTemplate,
  single: singleTemplate,
  grid: gridTemplate
};

function renderPosterHTML(options) {
  const o = Object.assign({}, options || {});
  const fn = TEMPLATES[o.template] || masbatTemplate;
  return fn(o).replace('</body>', frameScript() + '</body>');
}

/* ------------------------------------------------------------------ *
 *  SVG fallback (only used when no headless browser is available)
 * ------------------------------------------------------------------ */

function svgWrap(text, maxChars) {
  const s = String(text || '');
  const out = [];
  for (let i = 0; i < s.length; i += maxChars) out.push(s.slice(i, i + maxChars));
  return out.slice(0, 6);
}

function renderSVG(options) {
  const o = Object.assign({}, options || {});
  const items = (o.items || []).slice(0, 7);
  const lines = svgWrap(o.title || 'BZU Weekly', 30);
  const titleSvg = lines
    .map((l, i) => `<text x="60" y="${290 + i * 62}" fill="#fff" font-size="52" font-family="Arial" font-weight="bold">${esc(l)}</text>`)
    .join('');
  const rows = items
    .map(
      (it, i) => `
      <text x="60" y="${570 + i * 88}" fill="#e0bc68" font-size="18" font-family="Arial" font-weight="bold">${String(i + 1).padStart(2, '0')} · ${esc(CAT_LABEL[it.category] || 'NEWS')}</text>
      <text x="60" y="${600 + i * 88}" fill="#fff" font-size="21" font-family="Arial">${esc(clip(it.title, 78))}</text>`
    )
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0b1440"/><stop offset="1" stop-color="#22318a"/>
    </linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#bg)"/>
    <rect x="60" y="0" width="960" height="6" fill="#c9a349"/>
    <text x="60" y="90" fill="#fff" font-size="44" font-family="Arial" font-weight="bold">BZU <tspan fill="#e0bc68">Live</tspan></text>
    <text x="60" y="125" fill="#9fabca" font-size="15" font-family="Arial">BAHAUDDIN ZAKARIYA UNIVERSITY · MULTAN</text>
    <text x="60" y="215" fill="#e0bc68" font-size="15" font-family="Arial" letter-spacing="4">WEEKLY ROUNDUP</text>
    ${titleSvg}
    <text x="60" y="500" fill="#9fabca" font-size="18" font-family="Arial">${esc(o.dateLabel || '')}</text>
    ${rows}
    <line x1="60" y1="1210" x2="1020" y2="1210" stroke="#ffffff33"/>
    <text x="60" y="1270" fill="#fff" font-size="20" font-family="Arial" font-weight="bold">BZU Live Newsroom</text>
    <text x="60" y="1300" fill="#9fabca" font-size="15" font-family="Arial">bzu.edu.pk · Since 1975</text>
  </svg>`;
}

/* ------------------------------------------------------------------ *
 *  Generation entry point
 * ------------------------------------------------------------------ */

async function generatePoster(options) {
  const o = Object.assign({}, options || {});
  const outDir = o.outDir;
  const profileDir = o.profileDir;
  fs.mkdirSync(outDir, { recursive: true });
  if (profileDir) fs.mkdirSync(profileDir, { recursive: true });

  const id =
    'poster_' +
    Date.now().toString(36) +
    crypto.randomBytes(3).toString('hex');
  const html = renderPosterHTML(o);
  const browser = findBrowser();

  if (browser) {
    const tmpDir = path.join(os.tmpdir(), 'bzu-poster-' + id);
    fs.mkdirSync(tmpDir, { recursive: true });
    const htmlFile = path.join(tmpDir, 'poster.html');
    const pngFile = path.join(outDir, id + '.png');
    fs.writeFileSync(htmlFile, html, 'utf8');

    const args = [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--hide-scrollbars',
      '--disable-dev-shm-usage',
      '--force-device-scale-factor=1',
      '--window-size=' + W + ',' + H,
      '--virtual-time-budget=9000',
      '--user-data-dir=' + (profileDir || path.join(tmpDir, 'profile')),
      '--screenshot=' + pngFile,
      pathToFileURL(htmlFile).href
    ];

    try {
      await execFileAsync(browser, args, 70000);
      if (fs.existsSync(pngFile) && fs.statSync(pngFile).size > 2000) {
        return {
          id,
          file: '/posters/' + id + '.png',
          format: 'png',
          width: W,
          height: H,
          renderer: 'headless-browser',
          itemCount: (o.items || []).length,
          template: o.template || 'weekly',
          title: o.title || ''
        };
      }
    } catch (err) {
      o.renderError = String(err.message || err).slice(0, 300);
    }
  }

  // Fallback: vector poster (SVG) — still a usable image file.
  const svgFile = path.join(outDir, id + '.svg');
  fs.writeFileSync(svgFile, renderSVG(o), 'utf8');
  return {
    id,
    file: '/posters/' + id + '.svg',
    format: 'svg',
    width: W,
    height: H,
    renderer: 'svg-fallback',
    renderError: o.renderError || (!browser ? 'No headless browser found' : ''),
    itemCount: (o.items || []).length,
    template: o.template || 'masbat',
    title: o.title || ''
  };
}

module.exports = {
  generatePoster,
  renderPosterHTML,
  renderSVG,
  findBrowser,
  TEMPLATES,
  STYLES,
  STYLE_KEYS,
  resolveStyle,
  WIDTH: W,
  HEIGHT: H
};
