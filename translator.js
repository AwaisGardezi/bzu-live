/**
 * BZU Live — English → Urdu translation helper
 *
 * Uses the public Google Translate endpoint, with MyMemory as a fallback.
 * Results are cached on disk so the same news is never translated twice.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

function createTranslator(cacheFile) {
  let cache = {};
  try {
    cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  } catch {
    cache = {};
  }

  function save() {
    const keys = Object.keys(cache);
    if (keys.length > 600) {
      for (const k of keys.slice(0, keys.length - 600)) delete cache[k];
    }
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 2), 'utf8');
  }

  function hasUrdu(text) {
    return /[\u0600-\u06FF]/.test(String(text || ''));
  }

  async function requestGoogle(text) {
    const url =
      'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ur&dt=t&q=' +
      encodeURIComponent(text);
    const res = await fetch(url, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return (data[0] || []).map((x) => x[0] || '').join('');
  }

  async function requestMyMemory(text) {
    const url =
      'https://api.mymemory.translated.net/get?q=' +
      encodeURIComponent(text) +
      '&langpair=en|ur';
    const res = await fetch(url, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return data.responseData && data.responseData.translatedText
      ? data.responseData.translatedText
      : '';
  }

  async function translatePiece(text) {
    const value = String(text || '').trim();
    if (!value) return value;
    if (hasUrdu(value)) return value;

    const key = crypto.createHash('sha1').update(value).digest('hex').slice(0, 24);
    if (cache[key]) return cache[key];

    let out = '';
    try {
      out = await requestGoogle(value);
    } catch {
      try {
        out = await requestMyMemory(value);
      } catch {
        out = '';
      }
    }

    if (out && out.trim() && hasUrdu(out)) {
      out = out.trim();
      cache[key] = out;
      save();
      return out;
    }
    return value;
  }

  async function translateToUrdu(text) {
    const value = String(text || '');
    if (!value.trim() || hasUrdu(value)) return value;
    const paragraphs = value.split(/\n{2,}/);
    const translated = [];
    for (const p of paragraphs) {
      if (!p.trim()) {
        translated.push('');
        continue;
      }
      // Keep each request reasonably small for the public endpoints.
      const chunks = String(p).match(/[\s\S]{1,700}/g) || [p];
      const parts = [];
      for (const chunk of chunks) parts.push(await translatePiece(chunk));
      translated.push(parts.join(' '));
    }
    return translated.join('\n\n');
  }

  return { translateToUrdu, hasUrdu };
}

module.exports = { createTranslator };
