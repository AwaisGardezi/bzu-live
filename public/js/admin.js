/* ============================================================
   BZU Live — Newsroom control panel
   ============================================================ */

(function () {
  'use strict';

  const TOKEN_KEY = 'bzu_admin_token';
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const CAT_LABEL = {
    vc: 'Vice Chancellor',
    faculty: 'Faculty',
    admission: 'Admissions',
    result: 'Results',
    event: 'Events',
    notice: 'Notices',
    general: 'General'
  };

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    editingId: null,
    imageUrl: '',
    crop: null,
    drafts: [],
    articles: [],
    pickerItems: {}
  };

  // Framings chosen in the Studio picker belong to the story, so they are kept
  // in the browser and come back after a refresh.
  const STORY_CROPS_KEY = 'bzu_story_crops_v1';

  function savedStoryCrops() {
    try {
      const all = JSON.parse(localStorage.getItem(STORY_CROPS_KEY) || '{}');
      return all && typeof all === 'object' ? all : {};
    } catch {
      return {};
    }
  }

  function rememberStoryCrop(id, crop) {
    const all = savedStoryCrops();
    if (crop && Number(crop.zoom) > 1.001) all[id] = crop;
    else delete all[id];
    try {
      localStorage.setItem(STORY_CROPS_KEY, JSON.stringify(all));
    } catch {
      /* storage blocked or full — the framing still applies this session */
    }
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d)) return '—';
    return d.toLocaleString('en-GB', {
      day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  }

  function catSelect(value, id) {
    const opts = Object.keys(CAT_LABEL)
      .map(
        (k) =>
          '<option value="' + k + '"' + (k === value ? ' selected' : '') + '>' +
          CAT_LABEL[k] + '</option>'
      )
      .join('');
    return (
      '<select class="select" data-draft="' + id + '" data-field="category" style="height:34px;font-size:12px">' +
      opts + '</select>'
    );
  }

  function langSelect(value, id) {
    return (
      '<select class="select" data-draft="' + id + '" data-field="lang" style="height:34px;font-size:12px">' +
      '<option value="ur"' + (value === 'ur' ? ' selected' : '') + '>Urdu</option>' +
      '<option value="en"' + (value === 'en' ? ' selected' : '') + '>English</option>' +
      '</select>'
    );
  }

  function toast(msg, kind) {
    const wrap = $('#toastWrap');
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .3s, transform .3s';
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      setTimeout(() => el.remove(), 320);
    }, 2800);
  }

  function showError(sel, msg) {
    const el = $(sel);
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('show', !!msg);
  }

  async function api(path, options) {
    const opts = Object.assign({}, options || {});
    opts.headers = Object.assign({}, opts.headers || {});
    if (state.token) opts.headers.Authorization = 'Bearer ' + state.token;
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, opts);
    let data;
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (res.status === 401) {
      logout(true);
      throw new Error('Session expired. Please sign in again.');
    }
    if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ')');
    return data;
  }

  /* ---------------------------------------------------------- *
   *  Auth
   * ---------------------------------------------------------- */

  async function checkSession() {
    if (!state.token) {
      showLogin();
      return;
    }
    try {
      const r = await fetch('/api/session', {
        headers: { Authorization: 'Bearer ' + state.token }
      });
      const d = await r.json();
      if (d.authenticated) showApp();
      else showLogin();
    } catch {
      showLogin();
    }
  }

  function showLogin() {
    $('#loginScreen').classList.remove('hidden');
    $('#adminApp').classList.add('hidden');
  }

  function showApp() {
    $('#loginScreen').classList.add('hidden');
    $('#adminApp').classList.remove('hidden');
    switchView('quick');
    loadSettings();
  }

  function logout(expired) {
    localStorage.removeItem(TOKEN_KEY);
    state.token = '';
    showLogin();
    if (expired) showError('#loginError', 'Your session expired. Please sign in again.');
  }

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('#loginError', '');
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: $('#loginPassword').value })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Login failed');
      state.token = data.token;
      localStorage.setItem(TOKEN_KEY, data.token);
      $('#loginPassword').value = '';
      showApp();
      toast('Welcome to Poster Studio', 'ok');
    } catch (err) {
      showError('#loginError', err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  });

  $('#logoutBtn').addEventListener('click', async () => {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    logout(false);
  });

  /* ---------------------------------------------------------- *
   *  Navigation
   * ---------------------------------------------------------- */

  function switchView(view) {
    $$('.view').forEach((v) => v.classList.add('hidden'));
    const target = $('#view-' + view);
    if (target) target.classList.remove('hidden');
    $$('.admin-nav[data-view]').forEach((b) =>
      b.classList.toggle('active', b.dataset.view === view)
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });

    if (view === 'fetch') {
      loadFetchConfig();
      loadFetchedList();
      loadPosterGallery('fetch');
    }
    if (view === 'studio') {
      loadStoryPicker();
      loadPosterGallery('studio');
      setTimeout(updatePreview, 60);
    }
    if (view === 'settings') loadSettings();
  }

  $$('.admin-nav[data-view]').forEach((b) =>
    b.addEventListener('click', () => switchView(b.dataset.view))
  );

  $$('[data-go]').forEach((b) =>
    b.addEventListener('click', () => switchView(b.dataset.go))
  );

  /* ---------------------------------------------------------- *
   *  Shared picture helpers (poster editor)
   * ---------------------------------------------------------- */

  // Cover-fit CSS, used until the exact framing below is applied.
  function cropBg(url) {
    return (
      "background-image:url('" + url + "');background-repeat:no-repeat;" +
      'background-size:cover;background-position:center'
    );
  }

  // The crop is stored as {zoom, x, y}. Keep it on the element so the same
  // pixel maths can frame the thumbnail once the sizes are known.
  function cropDataAttrs(url, crop) {
    let out = ' data-crop-src="' + esc(url) + '"';
    const c = crop || {};
    const zoom = Number(c.zoom);
    if (!isFinite(zoom) || zoom <= 1.001) return out;
    const fx = Math.max(0, Math.min(100, c.x === undefined ? 50 : Number(c.x)));
    const fy = Math.max(0, Math.min(100, c.y === undefined ? 50 : Number(c.y)));
    return out + ' data-crop="' + Math.min(4, Math.max(1, zoom)) + ',' + fx + ',' + fy + '"';
  }

  // Exact framing maths, identical to poster.js: keep the picture's aspect
  // ratio, scale it to cover the slot times the zoom, then move the chosen
  // focal point to the middle of the slot.
  const picSizeCache = new Map();
  function framePicture(el, crop) {
    const c = crop || {};
    const zoom = Math.max(1, Math.min(4, Number(c.zoom) || 1));
    const fx = Math.max(0, Math.min(100, c.x === undefined ? 50 : Number(c.x)));
    const fy = Math.max(0, Math.min(100, c.y === undefined ? 50 : Number(c.y)));
    const src = el.getAttribute('data-crop-src');
    if (!src) return;
    const paint = (iw, ih) => {
      if (!iw || !ih) return;
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      if (!cw || !ch) return;
      const s = Math.max(cw / iw, ch / ih) * zoom;
      const dw = iw * s;
      const dh = ih * s;
      const dx = Math.min(0, Math.max(cw - dw, cw / 2 - (fx / 100) * dw));
      const dy = Math.min(0, Math.max(ch - dh, ch / 2 - (fy / 100) * dh));
      el.style.backgroundSize = dw.toFixed(2) + 'px ' + dh.toFixed(2) + 'px';
      el.style.backgroundPosition = dx.toFixed(2) + 'px ' + dy.toFixed(2) + 'px';
    };
    const cached = picSizeCache.get(src);
    if (cached) return paint(cached.w, cached.h);
    const probe = new Image();
    probe.onload = () => {
      picSizeCache.set(src, { w: probe.naturalWidth, h: probe.naturalHeight });
      paint(probe.naturalWidth, probe.naturalHeight);
    };
    probe.src = src;
  }

  function parseCropAttr(el) {
    const spec = el.getAttribute('data-crop');
    if (!spec) return null;
    const p = spec.split(',');
    return { zoom: Number(p[0]), x: Number(p[1]), y: Number(p[2]) };
  }

  function applyCropFrames(root) {
    $$('[data-crop-src]', root || document).forEach((el) =>
      framePicture(el, parseCropAttr(el))
    );
  }

  function readAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read the image.'));
      reader.readAsDataURL(file);
    });
  }

  /* ---------------------------------------------------------- *
   *  Settings
   * ---------------------------------------------------------- */

  async function loadSettings() {
    try {
      const s = await api('/api/settings');
      $('#sSiteName').value = s.siteName || '';
      $('#sSiteNameUr').value = s.siteNameUr || '';
      $('#sTagline').value = s.tagline || '';
      $('#sTaglineUr').value = s.taglineUr || '';
      $('#sUniversity').value = s.university || '';
      $('#sTickerEn').value = s.tickerLabelEn || '';
      $('#sEmail').value = s.contactEmail || '';
    } catch (err) {
      toast(err.message, 'bad');
    }
    // Check once per visit; the button re-checks on demand.
    if (!versionChecked) {
      versionChecked = true;
      checkVersion();
    }
  }

  $('#settingsSave').addEventListener('click', async () => {
    showError('#settingsError', '');
    const payload = {
      siteName: $('#sSiteName').value.trim(),
      siteNameUr: $('#sSiteNameUr').value.trim(),
      tagline: $('#sTagline').value.trim(),
      taglineUr: $('#sTaglineUr').value.trim(),
      university: $('#sUniversity').value.trim(),
      tickerLabelEn: $('#sTickerEn').value.trim(),
      contactEmail: $('#sEmail').value.trim()
    };
    const password = $('#sPassword').value.trim();
    if (password) {
      if (password.length < 6) {
        showError('#settingsError', 'Password must be at least 6 characters.');
        return;
      }
      payload.newPassword = password;
    }
    try {
      await api('/api/settings', { method: 'PUT', body: payload });
      $('#sPassword').value = '';
      toast('Settings saved', 'ok');
    } catch (err) {
      showError('#settingsError', err.message);
      toast(err.message, 'bad');
    }
  });

  /* ---------------------------------------------------------- *
   *  Version
   * ---------------------------------------------------------- */

  const REPO_COMMIT_API = 'https://api.github.com/repos/AwaisGardezi/bzu-live/commits/main';
  const shortSha = (sha) => String(sha || '').slice(0, 7);
  let versionChecked = false;

  function setVersionState(text, kind) {
    const el = $('#vText');
    if (!el) return;
    el.textContent = text;
    el.className = 'version-text' + (kind ? ' ' + kind : '');
  }

  async function checkVersion() {
    const btn = $('#vCheck');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Checking…';
    }
    setVersionState('Checking for updates…');
    try {
      const local = await api('/api/version');
      $('#vCommit').textContent = shortSha(local.commit) || 'no git copy';
      $('#vVersion').textContent = local.version ? 'v' + local.version : '';
      let remote = null;
      try {
        remote = await fetch(REPO_COMMIT_API, {
          headers: { Accept: 'application/vnd.github+json' },
          cache: 'no-store'
        }).then((r) => r.json());
      } catch {
        /* offline or blocked */
      }
      if (!remote || !remote.sha) {
        $('#vRemote').textContent = 'unavailable';
        setVersionState('Could not check GitHub. This copy is ' + (shortSha(local.commit) || 'unknown') + '.', 'bad');
        $('#vSteps').classList.add('hidden');
        return;
      }
      $('#vRemote').textContent = shortSha(remote.sha);
      if (remote.sha === local.commit) {
        setVersionState('You are up to date.', 'ok');
        $('#vSteps').classList.add('hidden');
      } else {
        setVersionState('A newer version is on GitHub.', 'bad');
        $('#vSteps').classList.remove('hidden');
      }
    } catch (err) {
      setVersionState(err.message, 'bad');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Check for updates';
      }
    }
  }

  $('#vCheck').addEventListener('click', checkVersion);
  $('#vCopy').addEventListener('click', async () => {
    const btn = $('#vCopy');
    try {
      await navigator.clipboard.writeText('git pull');
      btn.textContent = 'Copied';
    } catch {
      btn.textContent = 'Copy failed';
    }
    setTimeout(() => (btn.textContent = 'Copy'), 1600);
  });

  /* ---------------------------------------------------------- *
   *  Poster editor — add / delete / reorder / crop stories
   * ---------------------------------------------------------- */

  state.quickItems = [];
  state.quickPoster = null;

  const QUICK_TEMPLATES = ['masbat', 'column', 'weekly', 'spotlight', 'single', 'grid'];
  const savedQuickTemplate = localStorage.getItem('bzu_quick_template');
  state.quickTemplate = QUICK_TEMPLATES.includes(savedQuickTemplate) ? savedQuickTemplate : 'masbat';

  function syncQuickTemplateCards() {
    $$('#qTemplateGrid .template-card').forEach((card) =>
      card.classList.toggle('active', card.dataset.qtemplate === state.quickTemplate)
    );
  }

  $$('#qTemplateGrid .template-card').forEach((card) =>
    card.addEventListener('click', () => {
      state.quickTemplate = card.dataset.qtemplate || 'masbat';
      localStorage.setItem('bzu_quick_template', state.quickTemplate);
      syncQuickTemplateCards();
      queuePreview();
    })
  );
  syncQuickTemplateCards();

  function quickUid() {
    return 'q_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function quickStory(patch) {
    return Object.assign(
      {
        id: quickUid(),
        title: '',
        body: '',
        excerpt: '',
        category: 'general',
        lang: 'en',
        image: '',
        crop: null,
        publishedAt: new Date().toISOString()
      },
      patch || {}
    );
  }

  function guessQuickLang(text) {
    return /[\u0600-\u06FF]/.test(String(text || '')) ? 'ur' : 'en';
  }

  function draftToStory(d) {
    return quickStory({
      title: d.title || '',
      body: d.body || '',
      excerpt: d.excerpt || '',
      category: d.category || 'general',
      lang: d.lang || guessQuickLang(d.title),
      image: d.image || '',
      publishedAt: d.publishedAt || new Date().toISOString()
    });
  }

  function catOptions(value) {
    return Object.keys(CAT_LABEL)
      .map(
        (k) =>
          '<option value="' + k + '"' + (k === value ? ' selected' : '') + '>' +
          CAT_LABEL[k] + '</option>'
      )
      .join('');
  }

  function renderQuickStories() {
    const host = $('#qStories');
    if (!host) return;
    const arr = state.quickItems || [];
    if (!arr.length) {
      host.innerHTML =
        '<div class="empty" style="padding:20px"><h3>No stories yet</h3>' +
        '<p>Add news, paste a list, or fill from the latest BZU news.</p></div>';
      return;
    }
    host.innerHTML = arr
      .map((it, i) => {
        return (
          '<div class="editor-story" data-index="' + i + '">' +
            '<div class="es-head">' +
              '<span class="es-num">' + (i + 1) + '</span>' +
              (i === 0 ? '<span class="es-lead">LEAD STORY</span>' : '') +
              '<select class="select" data-field="category">' + catOptions(it.category) + '</select>' +
              '<select class="select" data-field="lang">' +
                '<option value="ur"' + (it.lang === 'ur' ? ' selected' : '') + '>Urdu</option>' +
                '<option value="en"' + (it.lang !== 'ur' ? ' selected' : '') + '>English</option>' +
              '</select>' +
              '<span class="es-tools">' +
                '<button class="icon-btn" data-act="up" title="Move up"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
                '<button class="icon-btn" data-act="down" title="Move down"' + (i === arr.length - 1 ? ' disabled' : '') + '>↓</button>' +
                '<button class="icon-btn danger" data-act="delete" title="Delete this story">✕</button>' +
              '</span>' +
            '</div>' +
            '<input class="input ur" data-field="title" value="' + esc(it.title) + '" placeholder="Headline" />' +
            '<textarea class="textarea ur" data-field="body" rows="2" placeholder="Details (optional)">' + esc(it.body || '') + '</textarea>' +
            '<div class="es-pic">' +
              '<div class="es-thumb"' +
                (it.image
                  ? ' data-act="crop" role="button" tabindex="0" title="Click to crop this picture"' + cropDataAttrs(it.image, it.crop) + ' style="' + esc(cropBg(it.image)) + '"'
                  : '') +
                '>' +
                (it.image ? '' : '<span>◈</span>') +
              '</div>' +
              '<span class="es-pic-name">' + (it.image ? 'Picture attached' : 'No picture — BZU logo will be used') + '</span>' +
              (it.crop && Number(it.crop.zoom) > 1.001
                ? '<span class="framed-badge">✧ Framed ' + Number(it.crop.zoom).toFixed(2) + '×</span>'
                : '') +
              '<button class="btn btn-outline btn-sm" data-act="pick">Choose picture</button>' +
              (it.image
                ? '<button class="btn btn-outline btn-sm" data-act="crop">Crop picture</button>' +
                  '<button class="btn btn-outline btn-sm" data-act="unpic">Remove</button>'
                : '') +
              '<input type="file" accept="image/*" data-file hidden />' +
            '</div>' +
          '</div>'
        );
      })
      .join('');
    requestAnimationFrame(() => applyCropFrames(host));
  }

  function posterBody() {
    const override = $('#qLeadTitle') ? $('#qLeadTitle').value.trim() : '';
    return {
      template: state.quickTemplate,
      language: $('#qLanguage') ? $('#qLanguage').value : 'ur',
      customItems: (state.quickItems || []).map((x, i) => ({
        id: x.id,
        title: i === 0 && override ? override : x.title,
        body: x.body || '',
        excerpt: x.excerpt || x.body || '',
        image: x.image || '',
        category: x.category || 'general',
        lang: x.lang || 'en',
        crop: x.crop || null,
        publishedAt: x.publishedAt || new Date().toISOString()
      })),
      leadTitle: override
    };
  }

  function fitEditorPreview() {
    const frame = $('.editor-preview');
    const el = $('#qPreview');
    if (!frame || !el) return;
    const scale = Math.min(frame.clientWidth / 1080, frame.clientHeight / 1350);
    el.style.transform = 'scale(' + Math.max(0.1, scale) + ')';
  }

  let previewTimer = null;
  function queuePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      try {
        const r = await api('/api/posters/preview', { method: 'POST', body: posterBody() });
        $('#qPreview').srcdoc = r.html;
        fitEditorPreview();
      } catch {
        /* the error is shown when the user generates the poster */
      }
    }, 450);
  }

  $('#qLanguage').value = localStorage.getItem('bzu_poster_lang') || 'ur';
  $('#qLanguage').addEventListener('change', () => {
    localStorage.setItem('bzu_poster_lang', $('#qLanguage').value);
    queuePreview();
  });
  $('#qLeadTitle').addEventListener('input', queuePreview);
  window.addEventListener('resize', fitEditorPreview);

  const storiesHost = $('#qStories');

  storiesHost.addEventListener('input', (e) => {
    const card = e.target.closest('.editor-story');
    if (!card) return;
    const field = e.target.dataset.field;
    if (!field) return;
    state.quickItems[Number(card.dataset.index)][field] = e.target.value;
    queuePreview();
  });

  storiesHost.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-file]')) return;
    const card = e.target.closest('.editor-story');
    const index = Number(card.dataset.index);
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const dataUrl = await readAsDataURL(file);
      const up = await api('/api/upload', { method: 'POST', body: { dataUrl } });
      state.quickItems[index].image = up.url;
      state.quickItems[index].crop = null;
      renderQuickStories();
      queuePreview();
      toast('Picture added — click the picture to frame it', 'ok');
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  storiesHost.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const card = e.target.closest('.editor-story');
    const index = Number(card.dataset.index);
    const item = state.quickItems[index];
    const act = btn.dataset.act;

    if (act === 'pick') {
      card.querySelector('[data-file]').click();
      return;
    }
    if (act === 'unpic') {
      item.image = '';
      item.crop = null;
      renderQuickStories();
      queuePreview();
      return;
    }
    if (act === 'delete') {
      if (!window.confirm('Remove this story from the poster?')) return;
      state.quickItems.splice(index, 1);
      renderQuickStories();
      queuePreview();
      return;
    }
    if (act === 'up' || act === 'down') {
      const target = act === 'up' ? index - 1 : index + 1;
      if (target < 0 || target >= state.quickItems.length) return;
      const tmp = state.quickItems[index];
      state.quickItems[index] = state.quickItems[target];
      state.quickItems[target] = tmp;
      renderQuickStories();
      queuePreview();
      return;
    }
    if (act === 'crop') {
      await openCrop(index);
    }
  });

  storiesHost.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.es-thumb[data-act]')) {
      e.preventDefault();
      e.target.click();
    }
  });

  /* ---------------- zoom & crop modal ---------------- */

  const cropState = {
    img: null,
    zoom: 1,
    x: 50,
    y: 50,
    aspect: 1,
    dragging: false,
    lastX: 0,
    lastY: 0,
    onApply: null
  };
  const cropCanvas = $('#cropCanvas');
  const DEFAULT_CROP_ZOOM = 1.2;

  // Fallback shapes for every template. The real slot is measured from the
  // live preview when possible, so the crop window is the exact shape the
  // poster gives that story (row heights change with the story count).
  const POSTER_IMAGE_ASPECT = {
    masbat: { lead: 1.06, thumb: 2 },
    column: { lead: 1.67, thumb: 1.32 },
    weekly: { lead: 1, thumb: 1 },
    spotlight: { lead: 2.46, thumb: 2.46 },
    single: { lead: 2.04, thumb: 2.04 },
    grid: { lead: 1.95, thumb: 1.95 }
  };

  function previewDocument(selector) {
    const frame = $(selector || '#qPreview');
    try {
      return frame && frame.contentDocument ? frame.contentDocument : null;
    } catch {
      return null;
    }
  }

  // Read the real width and height of the picture slot this story uses in the
  // live preview, so the crop window matches the poster exactly.
  function measurePreviewSlot(slot, selector) {
    const doc = previewDocument(selector);
    if (!doc) return 0;
    let el = null;
    try {
      if (slot && slot.id) el = doc.querySelector('[data-story-id="' + slot.id + '"]');
      // Only fall back to the position when the story has no id: the poster
      // order is sorted on the server, so a position can point elsewhere.
      if (!el && slot && !slot.id && slot.index !== undefined) {
        el = doc.querySelector('[data-pic="' + slot.index + '"]');
      }
    } catch {
      return 0;
    }
    if (!el) return 0;
    const w = el.clientWidth || el.offsetWidth;
    const h = el.clientHeight || el.offsetHeight;
    if (!w || !h) return 0;
    return w / h;
  }

  async function cropAspectFor(template, slot, selector) {
    let measured = measurePreviewSlot(slot, selector);
    // The preview can still be loading when the crop tool is opened right
    // after a change, so give it a moment before using the fallback shape.
    for (let i = 0; i < 8 && !measured; i++) {
      await new Promise((resolve) => setTimeout(resolve, 75));
      measured = measurePreviewSlot(slot, selector);
    }
    if (measured > 0.2 && measured < 8) return Math.round(measured * 10000) / 10000;
    const shapes = POSTER_IMAGE_ASPECT[template] || POSTER_IMAGE_ASPECT.masbat;
    return Number(slot && slot.index) === 0 ? shapes.lead : shapes.thumb;
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  // The Shape box must show the poster slot's real shape. When it is not one
  // of the preset options, add it so the box never looks empty.
  function syncAspectSelect() {
    const sel = $('#cropAspect');
    if (!sel) return;
    if (cropState.aspect === 'free') {
      sel.value = 'free';
      return;
    }
    const value = String(cropState.aspect);
    let custom = sel.querySelector('option[data-auto]');
    const exists = Array.prototype.some.call(sel.options, (o) => o.value === value);
    if (!exists) {
      if (!custom) {
        custom = document.createElement('option');
        custom.setAttribute('data-auto', '1');
        sel.appendChild(custom);
      }
      custom.value = value;
      custom.textContent = 'Poster shape · ' + Number(cropState.aspect).toFixed(2) + ':1';
    } else if (custom) {
      custom.remove();
    }
    sel.value = value;
  }

  function syncCropControls() {
    const z = clamp(Number(cropState.zoom) || DEFAULT_CROP_ZOOM, 1, 4);
    $('#cropZoom').value = String(z);
    $('#cropZoomValue').textContent = z.toFixed(2) + '×';
    syncAspectSelect();
  }

  // At 1× a cover image fills the frame exactly, so dragging has no visible
  // effect. Keep a small default zoom so every picture can be positioned.
  function ensureCropZoom() {
    if (cropState.zoom <= 1.001) {
      cropState.zoom = DEFAULT_CROP_ZOOM;
      syncCropControls();
    }
  }

  function cropDims() {
    const stage = $('#cropStage');
    const maxW = Math.max(220, stage.clientWidth - 24);
    const maxH = Math.max(180, stage.clientHeight - 24);
    const ratio =
      cropState.aspect === 'free'
        ? cropState.img && cropState.img.width / cropState.img.height
        : cropState.aspect || 1;
    let w = maxW;
    let h = w / ratio;
    if (h > maxH) {
      h = maxH;
      w = h * ratio;
    }
    return { w: Math.round(w), h: Math.round(h) };
  }

  function drawCrop() {
    if (!cropState.img) return;
    const dim = cropDims();
    cropCanvas.width = dim.w;
    cropCanvas.height = dim.h;
    const ctx = cropCanvas.getContext('2d');
    ctx.fillStyle = '#0d1740';
    ctx.fillRect(0, 0, dim.w, dim.h);
    const base = Math.max(dim.w / cropState.img.width, dim.h / cropState.img.height);
    const scale = base * cropState.zoom;
    const dw = cropState.img.width * scale;
    const dh = cropState.img.height * scale;
    const dx = clamp(dim.w / 2 - (cropState.x / 100) * dw, dim.w - dw, 0);
    const dy = clamp(dim.h / 2 - (cropState.y / 100) * dh, dim.h - dh, 0);
    ctx.drawImage(cropState.img, dx, dy, dw, dh);
  }

  async function imageToDataUrl(url) {
    if (/^data:image\//i.test(url)) return url;
    if (url.charAt(0) === '/') {
      return await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          c.getContext('2d').drawImage(img, 0, 0);
          resolve(c.toDataURL('image/jpeg', 0.92));
        };
        img.onerror = () => reject(new Error('Could not open this picture.'));
        img.src = url;
      });
    }
    const r = await api('/api/image/fetch', { method: 'POST', body: { url } });
    return r.dataUrl;
  }

  async function openCropWith(opts) {
    if (!opts || !opts.image) return;
    try {
      const dataUrl = await imageToDataUrl(opts.image);
      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Could not open this picture.'));
        image.src = dataUrl;
      });
      const c = opts.crop || {};
      const hadCrop = Number(c.zoom) > 1.001;
      cropState.img = img;
      cropState.onApply = opts.onApply || null;
      cropState.zoom = hadCrop ? clamp(Number(c.zoom), 1, 4) : DEFAULT_CROP_ZOOM;
      cropState.x = c.x === undefined ? 50 : clamp(Number(c.x), 0, 100);
      cropState.y = c.y === undefined ? 50 : clamp(Number(c.y), 0, 100);
      cropState.aspect = opts.aspect === 'free' ? 'free' : Number(opts.aspect) || 1;
      // Only offer "No framing" when the picture is already framed.
      const clearBtn = $('#cropClear');
      if (clearBtn) clearBtn.classList.toggle('hidden', !hadCrop);
      syncCropControls();
      $('#cropModal').classList.remove('hidden');
      requestAnimationFrame(drawCrop);
    } catch (err) {
      toast(err.message, 'bad');
    }
  }

  async function openCrop(index) {
    const item = state.quickItems[index];
    if (!item || !item.image) return;
    await openCropWith({
      image: item.image,
      crop: item.crop,
      aspect: await cropAspectFor(state.quickTemplate, { id: item.id, index }, '#qPreview'),
      onApply: (crop) => {
        item.crop = crop;
        renderQuickStories();
        queuePreview();
        toast(crop ? 'Framing saved to this story' : 'Framing reset', 'ok');
      }
    });
  }

  // Custom stories in Poster Studio use the same framer, with the shape of
  // the slot the studio preview gives that story.
  async function openCustomCrop(index) {
    const draft = state.customDrafts[index];
    if (!draft || !draft.image) return;
    await openCropWith({
      image: draft.image,
      crop: draft.crop,
      aspect: await cropAspectFor(state.template, { id: draft.id, index }, '#posterPreview'),
      onApply: (crop) => {
        draft.crop = crop;
        renderCustomStories();
        updatePreview();
        toast(crop ? 'Framing saved to this story' : 'Framing reset', 'ok');
      }
    });
  }

  function closeCrop() {
    $('#cropModal').classList.add('hidden');
    cropState.img = null;
    cropState.dragging = false;
    cropState.onApply = null;
  }

  $('#cropClose').addEventListener('click', closeCrop);
  $('#cropCancel').addEventListener('click', closeCrop);
  $('#cropClear').addEventListener('click', () => {
    const fn = cropState.onApply;
    closeCrop();
    if (fn) fn(null);
  });

  $('#cropReset').addEventListener('click', () => {
    cropState.zoom = DEFAULT_CROP_ZOOM;
    cropState.x = 50;
    cropState.y = 50;
    syncCropControls();
    drawCrop();
  });
  $('#cropZoom').addEventListener('input', (e) => {
    cropState.zoom = clamp(Number(e.target.value) || DEFAULT_CROP_ZOOM, 1, 4);
    syncCropControls();
    drawCrop();
  });
  $('#cropZoomIn').addEventListener('click', () => {
    cropState.zoom = clamp(cropState.zoom + 0.25, 1, 4);
    syncCropControls();
    drawCrop();
  });
  $('#cropZoomOut').addEventListener('click', () => {
    cropState.zoom = clamp(cropState.zoom - 0.25, 1, 4);
    syncCropControls();
    drawCrop();
  });
  $('#cropAspect').addEventListener('change', (e) => {
    cropState.aspect = e.target.value === 'free' ? 'free' : Number(e.target.value) || 1;
    syncCropControls();
    drawCrop();
  });

  $('#cropStage').addEventListener('pointerdown', (e) => {
    if (!cropState.img) return;
    e.preventDefault();
    ensureCropZoom();
    cropState.dragging = true;
    cropState.lastX = e.clientX;
    cropState.lastY = e.clientY;
    $('#cropStage').classList.add('dragging');
    try {
      $('#cropStage').setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture is optional; the stage still receives drag events */
    }
    $('#cropStage').focus({ preventScroll: true });
  });
  $('#cropStage').addEventListener('pointermove', (e) => {
    if (!cropState.dragging || !cropState.img) return;
    e.preventDefault();
    const dim = cropDims();
    const base = Math.max(dim.w / cropState.img.width, dim.h / cropState.img.height);
    const dw = cropState.img.width * base * cropState.zoom;
    const dh = cropState.img.height * base * cropState.zoom;
    cropState.x = clamp(cropState.x - ((e.clientX - cropState.lastX) / dw) * 100, 0, 100);
    cropState.y = clamp(cropState.y - ((e.clientY - cropState.lastY) / dh) * 100, 0, 100);
    cropState.lastX = e.clientX;
    cropState.lastY = e.clientY;
    drawCrop();
  });
  ['pointerup', 'pointercancel'].forEach((evt) =>
    $('#cropStage').addEventListener(evt, () => {
      cropState.dragging = false;
      $('#cropStage').classList.remove('dragging');
    })
  );
  $('#cropStage').addEventListener('keydown', (e) => {
    if (!cropState.img) return;
    const step = e.shiftKey ? 6 : 2;
    let handled = true;
    if (e.key === 'ArrowLeft') cropState.x = clamp(cropState.x + step, 0, 100);
    else if (e.key === 'ArrowRight') cropState.x = clamp(cropState.x - step, 0, 100);
    else if (e.key === 'ArrowUp') cropState.y = clamp(cropState.y + step, 0, 100);
    else if (e.key === 'ArrowDown') cropState.y = clamp(cropState.y - step, 0, 100);
    else handled = false;
    if (!handled) return;
    e.preventDefault();
    ensureCropZoom();
    drawCrop();
  });

  $('#cropApply').addEventListener('click', () => {
    const crop =
      cropState.zoom > 1.001
        ? {
            zoom: Math.round(cropState.zoom * 1000) / 1000,
            x: Math.round(cropState.x * 100) / 100,
            y: Math.round(cropState.y * 100) / 100
          }
        : null;
    const fn = cropState.onApply;
    closeCrop();
    if (fn) fn(crop);
  });

  /* ---------------- fill / add / paste ---------------- */

  $('#qExample').addEventListener('click', () => {
    state.quickItems = [
      quickStory({ title: 'Vice Chancellor announces new research grants', body: 'Funding will be provided to research projects across all faculties of the university.', category: 'vc', lang: 'en' }),
      quickStory({ title: 'داخلہ جات 2027 کے لیے آن لائن درخواستیں شروع', body: 'طلبہ 28 دسمبر تک آن لائن درخواست جمع کروا سکتے ہیں۔', category: 'admission', lang: 'ur' }),
      quickStory({ title: 'Faculty of Science holds annual research symposium', body: 'Researchers from across the university presented their work.', category: 'faculty', lang: 'en' })
    ];
    renderQuickStories();
    queuePreview();
    toast('Example loaded — edit anything you like', 'ok');
  });

  $('#qFillFetched').addEventListener('click', async () => {
    try {
      const data = await api('/api/fetched');
      const items = (data.items || [])
        .filter((x) => x.status !== 'dismissed')
        .slice(0, 11)
        .map((x) =>
          quickStory({
            title: x.title || '',
            body: x.summary || x.body || '',
            image: x.image || '',
            category: x.category || 'general',
            lang: x.lang || guessQuickLang(x.title),
            publishedAt: x.publishedAt || x.fetchedAt
          })
        );
      if (!items.length) {
        toast('No fetched news yet — open Auto Fetch and press Fetch now.', 'bad');
        return;
      }
      state.quickItems = items;
      renderQuickStories();
      queuePreview();
      toast(items.length + ' BZU stories loaded — edit or delete any story.', 'ok');
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  $('#qAddStory').addEventListener('click', () => {
    state.quickItems.push(quickStory({ title: 'New news headline' }));
    renderQuickStories();
    queuePreview();
    const cards = $$('.editor-story');
    if (cards.length) cards[cards.length - 1].querySelector('[data-field="title"]').focus();
  });

  $('#qPasteToggle').addEventListener('click', () => {
    $('#qPasteBox').classList.toggle('hidden');
  });

  $('#qSplitPaste').addEventListener('click', async () => {
    const text = $('#qText').value.trim();
    if (!text) {
      toast('Paste some news first.', 'bad');
      return;
    }
    try {
      const parsed = await api('/api/parse', { method: 'POST', body: { text } });
      const drafts = parsed.drafts || [];
      if (!drafts.length) throw new Error('No news could be detected in that text.');
      state.quickItems = state.quickItems.concat(drafts.map(draftToStory));
      renderQuickStories();
      queuePreview();
      toast(drafts.length + ' stories added — edit them on the left.', 'ok');
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  /* ---------------- generate ---------------- */

  $('#qGenerate').addEventListener('click', async () => {
    showError('#qError', '');
    if (!state.quickItems.length) {
      const text = $('#qText').value.trim();
      if (!text) {
        showError('#qError', 'Add at least one story first.');
        return;
      }
      try {
        const parsed = await api('/api/parse', { method: 'POST', body: { text } });
        state.quickItems = (parsed.drafts || []).map(draftToStory);
        renderQuickStories();
      } catch (err) {
        showError('#qError', err.message);
        return;
      }
    }

    const btn = $('#qGenerate');
    btn.disabled = true;
    btn.textContent = 'Making your poster…';
    try {
      const result = await api('/api/posters/generate', {
        method: 'POST',
        body: posterBody()
      });
      state.quickPoster = result.poster;
      $('#qResultEmpty').classList.add('hidden');
      $('#qResult').classList.remove('hidden');
      $('#qResultImg').src = result.poster.file;
      $('#qDownload').href = result.poster.file;
      $('#qDownload').download = result.poster.file.split('/').pop();

      toast('Your poster is ready — download it below', 'ok');
    } catch (err) {
      showError('#qError', err.message);
      toast(err.message, 'bad');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Create my poster';
    }
  });

  renderQuickStories();

  /* ---------------------------------------------------------- *
   *  Auto fetch
   * ---------------------------------------------------------- */

  async function loadFetchConfig() {
    try {
      const c = await api('/api/fetch/config');
      $('#afEnabled').checked = !!c.enabled;
      $('#afInterval').value = c.intervalMinutes || 30;
      $('#afWindow').value = c.windowDays || 14;
      $('#afOfficial').checked = c.official !== false;
      $('#afGoogle').checked = c.googleNews !== false;
      $('#afPoster').checked = c.autoPoster !== false;
      $('#afPublish').checked = !!c.autoPublish;
      $('#afUrdu').checked = c.importUrdu !== false;
      $('#afTemplate').value = c.posterTemplate || 'masbat';
      $('#afLanguage').value = c.posterLanguage || 'ur';
      $('#afWeeklyEnabled').checked = c.weeklyEnabled !== false;
      $('#afWeeklyTemplate').value = c.weeklyTemplate || 'column';
      $('#afWeeklyLanguage').value = c.weeklyLanguage || c.posterLanguage || 'ur';
      $('#afWeeklyDays').value = c.weeklyWindowDays || 7;
      $('#afWeeklyLimit').value = c.weeklyLimit || 18;
      renderFetchStatus(c);
    } catch (err) {
      toast(err.message, 'bad');
    }
  }

  function renderFetchStatus(c) {
    if (!c) return;
    const on = $('#fsEnabled');
    const every = c.intervalMinutes ? c.intervalMinutes + ' min' : c.intervalHours + ' h';
    on.textContent = c.enabled
      ? 'ON · every ' + every + (c.autoConfigured ? ' · auto-configured' : '')
      : 'OFF';
    on.className = c.enabled ? 'on' : 'off';
    $('#fsLast').textContent = c.lastFetchAt ? fmtDate(c.lastFetchAt) : 'Not checked yet';
    $('#fsNext').textContent = c.nextFetchAt ? fmtDate(c.nextFetchAt) : '—';
    const last = (c.history || [])[0];
    $('#fsResult').textContent = last
      ? last.found + ' found · ' + last.added + ' new · ' + last.imported + ' published' +
        (last.weeklyPoster ? ' · weekly sheet' : '')
      : 'No runs yet';
    const ws = $('#fsWeekly');
    if (ws) {
      ws.textContent = c.weeklyEnabled === false
        ? 'OFF'
        : c.lastWeeklyPosterAt
          ? fmtDate(c.lastWeeklyPosterAt) + ' · ' + (c.lastWeeklyCount || 0) + ' stories'
          : c.weeklyRunning
            ? 'Building…'
            : 'Waiting for today’s news';
    }
  }

  $('#fetchConfigBtn').addEventListener('click', () => {
    $('#fetchConfigPanel').classList.toggle('hidden');
  });

  $('#afSave').addEventListener('click', async () => {
    try {
      await api('/api/settings', {
        method: 'PUT',
        body: {
          autoFetch: {
            enabled: $('#afEnabled').checked,
            intervalMinutes: Number($('#afInterval').value) || 30,
            windowDays: Number($('#afWindow').value) || 14,
            official: $('#afOfficial').checked,
            googleNews: $('#afGoogle').checked,
            autoPoster: $('#afPoster').checked,
            autoPublish: $('#afPublish').checked,
            importUrdu: $('#afUrdu').checked,
            posterTemplate: $('#afTemplate').value,
            posterLanguage: $('#afLanguage').value,
            weeklyEnabled: $('#afWeeklyEnabled').checked,
            weeklyTemplate: $('#afWeeklyTemplate').value,
            weeklyLanguage: $('#afWeeklyLanguage').value,
            weeklyWindowDays: Number($('#afWeeklyDays').value) || 7,
            weeklyLimit: Number($('#afWeeklyLimit').value) || 18
          }
        }
      });
      toast('Automation settings saved', 'ok');
      loadFetchConfig();
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  $('#fetchNowBtn').addEventListener('click', async () => {
    const btn = $('#fetchNowBtn');
    btn.disabled = true;
    btn.textContent = 'Fetching…';
    try {
      const r = await api('/api/fetch/run', { method: 'POST', body: {} });
      const box = $('#fetchResult');
      box.style.display = 'block';
      box.className = 'alert ' + (r.added ? 'ok' : '');
      box.textContent =
        'Checked ' + r.found + ' stories · ' + r.added + ' new' +
        (r.imported ? ' · ' + r.imported + ' published' : '') +
        (r.poster ? ' · poster generated' : '') +
        (r.weeklyPoster ? ' · weekly sheet updated' : '') +
        (r.errors && r.errors.length ? ' · ' + r.errors.join('; ') : '');
      toast(r.added ? r.added + ' new BZU stories found' : 'No new stories found', r.added ? 'ok' : '');
      loadFetchedList();
      loadPosterGallery('fetch');
      loadFetchConfig();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Fetch now';
    }
  });

  $('#weeklyNowBtn').addEventListener('click', async () => {
    const btn = $('#weeklyNowBtn');
    btn.disabled = true;
    btn.textContent = 'Building…';
    try {
      const r = await api('/api/fetch/weekly', { method: 'POST', body: {} });
      const box = $('#fetchResult');
      box.style.display = 'block';
      box.className = 'alert ok';
      box.textContent = 'Weekly sheet ready with ' + (r.poster.itemCount || 0) + ' stories.';
      toast('Weekly sheet created', 'ok');
      loadPosterGallery('fetch');
      loadPosterGallery('studio');
      loadFetchConfig();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Build weekly sheet';
    }
  });

  $('#importAllBtn').addEventListener('click', async () => {
    const btn = $('#importAllBtn');
    btn.disabled = true;
    btn.textContent = 'Importing…';
    try {
      const r = await api('/api/fetched/import-all', { method: 'POST', body: {} });
      toast(r.count + ' stories added to the poster news list', 'ok');
      loadFetchedList();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Import all new';
    }
  });

  async function loadFetchedList() {
    try {
      const data = await api('/api/fetched');
      $('#fetchedBody').innerHTML = data.items.length
        ? data.items
            .map(
              (x) =>
                '<tr>' +
                '<td>' + (x.image ? '<img class="thumb-xs" src="' + esc(x.image) + '" alt="" />' : '<span class="muted" style="font-size:11px">None</span>') + '</td>' +
                '<td class="cell-title">' + esc(x.title) + '</td>' +
                '<td><span class="tag">' + esc(x.source || 'BZU') + '</span></td>' +
                '<td><span class="tag">' + esc(x.category || 'general') + '</span></td>' +
                '<td class="mono">' + fmtDate(x.publishedAt || x.fetchedAt) + '</td>' +
                '<td><span class="status-dot ' + (x.status === 'new' ? 'draft' : x.status === 'imported' ? 'pub' : '') + '">' + esc(x.status) + '</span></td>' +
                '<td><div class="row-actions">' +
                (x.status === 'new'
                  ? '<button class="btn btn-outline btn-sm" data-fetch-import="' + esc(x.id) + '">Import</button>' +
                    '<button class="icon-btn danger" data-fetch-dismiss="' + esc(x.id) + '" title="Dismiss">✕</button>'
                  : '<span class="muted" style="font-size:11px">' + (x.status === 'imported' ? 'Saved' : 'Hidden') + '</span>') +
                '</div></td>' +
                '</tr>'
            )
            .join('')
        : '<tr><td colspan="7" class="muted" style="text-align:center;padding:26px">No fetched stories yet. Click “Fetch now”.</td></tr>';
    } catch (err) {
      toast(err.message, 'bad');
    }
  }

  $('#fetchedBody').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.fetchImport) {
      try {
        await api('/api/fetched/' + b.dataset.fetchImport + '/import', { method: 'POST', body: {} });
        toast('Story added to the poster news list', 'ok');
        loadFetchedList();
      } catch (err) {
        toast(err.message, 'bad');
      }
    }
    if (b.dataset.fetchDismiss) {
      try {
        await api('/api/fetched/' + b.dataset.fetchDismiss + '/dismiss', { method: 'POST', body: {} });
        toast('Story dismissed', 'ok');
        loadFetchedList();
      } catch (err) {
        toast(err.message, 'bad');
      }
    }
  });

  /* ---------------------------------------------------------- *
   *  Poster studio
   * ---------------------------------------------------------- */

  state.template = 'masbat';
  state.style = 'bzu';
  state.selection = [];
  state.customDrafts = [];
  state.lastPoster = null;
  state.designs = null;

  $$('#templateGrid .template-card').forEach((card) =>
    card.addEventListener('click', () => {
      $$('#templateGrid .template-card').forEach((c) => c.classList.remove('active'));
      card.classList.add('active');
      state.template = card.dataset.template;
      updatePreview();
    })
  );

  /* --------------------------------------------------------- *
   *  Design catalogue — style swatches + starter templates
   * --------------------------------------------------------- */

  const DESIGN_STYLE_FALLBACK = [
    { id: 'bzu', name: 'BZU Classic', bg: '#0b1440', accent: '#e0bc68' },
    { id: 'midnight', name: 'Midnight Ink', bg: '#0a0c14', accent: '#f2b544' },
    { id: 'emerald', name: 'Emerald Campus', bg: '#04251d', accent: '#e8cf7a' },
    { id: 'maroon', name: 'Maroon Press', bg: '#2a0a12', accent: '#f3d9a4' },
    { id: 'slate', name: 'Slate Pro', bg: '#0d1219', accent: '#7dd3fc' },
    { id: 'royal', name: 'Royal Purple', bg: '#1a0b2e', accent: '#f5d089' }
  ];

  function renderStyleSwatches(styles) {
    const box = $('#styleGrid');
    if (!box) return;
    box.innerHTML = styles
      .map(
        (s) =>
          '<button type="button" class="style-chip' +
          (s.id === state.style ? ' active' : '') +
          '" data-style="' + esc(s.id) + '" title="' + esc(s.note || s.name) + '">' +
          '<span class="sw" style="background:linear-gradient(135deg,' + esc(s.bg) + ',' + esc(s.accent) + ')"></span>' +
          '<span class="nm">' + esc(s.name) + '</span></button>'
      )
      .join('');
    $$('.style-chip').forEach((chip) =>
      chip.addEventListener('click', () => {
        $$('.style-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        state.style = chip.dataset.style;
        updatePreview();
      })
    );
  }

  function renderPresets(presets) {
    const box = $('#presetGrid');
    if (!box) return;
    box.innerHTML = presets
      .map(
        (p) =>
          '<button type="button" class="preset-card" data-preset="' + esc(p.id) + '">' +
          '<strong>' + esc(p.name) + '</strong><small>' + esc(p.note) + '</small></button>'
      )
      .join('');
    $$('.preset-card').forEach((card) =>
      card.addEventListener('click', () => {
        const p = presets.find((x) => x.id === card.dataset.preset);
        if (p) applyPreset(p);
      })
    );
  }

  function applyPreset(p) {
    state.template = p.template || 'masbat';
    $$('#templateGrid .template-card').forEach((c) =>
      c.classList.toggle('active', c.dataset.template === state.template)
    );
    if (p.style) {
      state.style = p.style;
      $$('.style-chip').forEach((c) =>
        c.classList.toggle('active', c.dataset.style === state.style)
      );
    }
    if (p.language && $('#pLanguage')) $('#pLanguage').value = p.language;
    if (p.source && $('#pSource')) {
      $('#pSource').value = p.source;
      $('#pSource').dispatchEvent(new Event('change'));
    }
    if (p.title !== undefined && $('#pTitle')) $('#pTitle').value = p.title;
    if (p.subtitle !== undefined && $('#pSubtitle')) $('#pSubtitle').value = p.subtitle;
    updatePreview();
    const frame = $('.preview-frame');
    if (frame) frame.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('Template "' + (p.name || '') + '" loaded', 'ok');
  }

  async function loadDesigns() {
    try {
      const r = await api('/api/posters/designs');
      state.designs = r;
      renderStyleSwatches(r.styles && r.styles.length ? r.styles : DESIGN_STYLE_FALLBACK);
      renderPresets(r.presets || []);
    } catch (err) {
      renderStyleSwatches(DESIGN_STYLE_FALLBACK);
    }
  }

  $('#pSaveStyle') &&
    $('#pSaveStyle').addEventListener('click', async () => {
      const btn = $('#pSaveStyle');
      btn.disabled = true;
      try {
        await api('/api/settings', {
          method: 'PUT',
          body: { autoFetch: { posterStyle: state.style, posterTemplate: state.template } }
        });
        toast('Saved as the default design', 'ok');
      } catch (err) {
        toast(err.message, 'bad');
      } finally {
        btn.disabled = false;
      }
    });

  function posterPayload() {
    const source = $('#pSource').value;
    const payload = {
      source,
      template: state.template,
      style: state.style || 'bzu',
      language: $('#pLanguage') ? $('#pLanguage').value : 'ur',
      title: $('#pTitle').value.trim() || 'BZU This Week',
      subtitle: $('#pSubtitle').value.trim(),
      leadTitle: $('#pLeadTitle').value.trim(),
      leadSubtitle: $('#pLeadSubtitle').value.trim(),
      description: $('#pDescription').value.trim()
    };
    if (source === 'custom') {
      payload.customItems = state.customDrafts
        .filter((d) => d.title)
        .map((d) => ({
          id: d.id,
          title: d.title,
          body: d.body || '',
          excerpt: d.excerpt || '',
          image: d.image || '',
          crop: d.crop || null,
          category: d.category || 'general',
          lang: d.lang || 'en',
          publishedAt: d.publishedAt || new Date().toISOString()
        }));
    } else {
      payload.articleIds = state.selection.slice(0, 18).map((x) => x.id);
      // Framing chosen in the Studio for published and fetched stories.
      const crops = {};
      state.selection.forEach((s) => {
        if (s.crop && Number(s.crop.zoom) > 1.001) crops[s.id] = s.crop;
      });
      if (Object.keys(crops).length) payload.crops = crops;
    }
    return payload;
  }

  function adjustPreview() {
    const frame = $('.preview-frame');
    const el = $('#posterPreview');
    if (!frame || !el) return;
    const scale = Math.min(frame.clientWidth / 1080, frame.clientHeight / 1350);
    el.style.zoom = String(Math.max(0.1, scale));
  }

  async function updatePreview() {
    try {
      const r = await api('/api/posters/preview', {
        method: 'POST',
        body: posterPayload()
      });
      $('#posterPreview').srcdoc = r.html;
      setTimeout(adjustPreview, 40);
      showError('#posterError', '');
    } catch (err) {
      showError('#posterError', err.message);
    }
  }

  $('#pPreview').addEventListener('click', updatePreview);
  window.addEventListener('resize', adjustPreview);

  $('#pGenerate').addEventListener('click', async () => {
    const btn = $('#pGenerate');
    btn.disabled = true;
    btn.textContent = 'Generating…';
    try {
      const r = await api('/api/posters/generate', {
        method: 'POST',
        body: posterPayload()
      });
      state.lastPoster = r.poster;
      $('#pDownload').classList.remove('hidden');
      $('#pDownload').href = r.poster.file;
      $('#pDownload').download = r.poster.file.split('/').pop();
      toast(
        r.poster.format === 'png' ? 'Poster picture ready' : 'Poster saved (SVG fallback)',
        'ok'
      );
      loadPosterGallery('studio');
      loadPosterGallery('fetch');
      if (r.poster.renderError) toast('Renderer note: ' + r.poster.renderError);
    } catch (err) {
      showError('#posterError', err.message);
      toast(err.message, 'bad');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Generate picture';
    }
  });

  function renderSelectedStories() {
    const box = $('#selectedStories');
    if (!box) return;
    const isCustom = $('#pSource') && $('#pSource').value === 'custom';
    const list = isCustom ? state.customDrafts : state.selection;
    const count = $('#selectedCount');
    if (count) count.textContent = list.length + (list.length === 1 ? ' story' : ' stories');
    box.innerHTML = list
      .map(
        (x, i) =>
          '<span class="selected-chip">' +
          '<b class="chip-no">' + (i + 1) + '</b>' +
          '<span title="' + esc(x.title || '') + '">' + esc(clipText(x.title || 'Untitled story', 60)) + '</span>' +
          '<button type="button" data-drop="' + i + '" title="Remove from this poster">✕</button>' +
          '</span>'
      )
      .join('');
  }

  function clipText(value, max) {
    const s = String(value || '');
    return s.length > max ? s.slice(0, max) + '…' : s;
  }

  $('#selectedStories').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-drop]');
    if (!btn) return;
    const i = Number(btn.dataset.drop);
    const isCustom = $('#pSource').value === 'custom';
    if (isCustom) {
      const removed = state.customDrafts.splice(i, 1)[0];
      renderCustomStories();
      if (removed) {
        $$('[data-story]').forEach((input) => {
          if (input.dataset.story === removed.id) input.checked = false;
        });
      }
    } else {
      const removed = state.selection.splice(i, 1)[0];
      if (removed) {
        $$('[data-story]').forEach((input) => {
          if (input.dataset.story === removed.id) input.checked = false;
        });
      }
    }
    renderSelectedStories();
    updatePreview();
  });

  async function loadStoryPicker() {
    const source = $('#pSource').value;
    const box = $('#storyPicker');
    $('#customNewsField').style.display = source === 'custom' ? 'block' : 'none';
    if (source === 'custom') {
      box.innerHTML = '';
      renderCustomStories();
      renderSelectedStories();
      return;
    }

    try {
      let items = [];
      if (source === 'mixed') {
        const [pub, fetched] = await Promise.all([
          api('/api/news?status=published&limit=100'),
          api('/api/fetched?status=new')
        ]);
        items = (pub.articles || []).concat(fetched.items || []);
      } else {
        const data = await api(
          source === 'fetched' ? '/api/fetched?status=new' : '/api/news?status=published&limit=100'
        );
        items = data.articles || data.items || [];
      }
      const saved = savedStoryCrops();
      const payloads = {};
      items.forEach((a) => {
        const picked = state.selection.find((s) => s.id === a.id);
        payloads[a.id] = {
          id: a.id,
          title: a.title,
          body: a.body || a.summary || '',
          excerpt: a.excerpt || a.summary || '',
          image: a.image || '',
          crop: (picked && picked.crop) || saved[a.id] || a.crop || null,
          category: a.category || 'general',
          lang: a.lang || 'en',
          publishedAt: a.publishedAt || a.fetchedAt
        };
      });
      state.pickerItems = payloads;

      box.innerHTML =
        '<div style="display:flex;gap:10px;padding:9px 12px;border-bottom:1px solid var(--line);background:#f7f9fd">' +
        '<button class="btn btn-outline btn-sm" id="pickAll">Select all</button>' +
        '<button class="btn btn-outline btn-sm" id="pickNone">Clear</button>' +
        '<span class="muted" style="font-size:11.5px;margin-left:auto;align-self:center">Pick up to 18 stories</span>' +
        '</div>' +
        items
          .map((a) => {
            const ur = a.lang === 'ur';
            const id = a.id;
            const row = payloads[id];
            const framed = row.crop && Number(row.crop.zoom) > 1.001;
            return (
              '<div class="story-row" data-row="' + esc(id) + '">' +
              '<input type="checkbox" data-story="' + esc(id) + '" ' + (state.selection.some((s) => s.id === id) ? 'checked' : '') + ' />' +
              (row.image
                ? '<span class="sr-thumb"' + cropDataAttrs(row.image, row.crop) + ' style="' + esc(cropBg(row.image)) + '"></span>'
                : '<span class="sr-thumb sr-thumb-empty">BZU</span>') +
              '<span class="sr-text"><span class="sr-title ' + (ur ? 'urdu-title' : '') + '"' + (ur ? ' dir="rtl"' : '') + '>' +
              esc(a.title) + '</span><span class="sr-meta">' +
              esc(CAT_LABEL[a.category] || 'News') + ' · ' + fmtDate(a.publishedAt || a.fetchedAt) + '</span></span>' +
              (row.image
                ? '<span class="framed-badge sr-framed' + (framed ? '' : ' hidden') + '">' +
                    (framed ? '✧ Framed ' + Number(row.crop.zoom).toFixed(2) + '×' : '') + '</span>' +
                  '<button type="button" class="btn btn-outline btn-sm sr-crop" data-crop-story="' + esc(id) + '">' +
                    (framed ? 'Re-crop' : 'Crop') + '</button>'
                : '') +
              '</div>'
            );
          })
          .join('');
      requestAnimationFrame(() => applyCropFrames(box));

      renderSelectedStories();

      $$('[data-story]', box).forEach((input) => {
        input.addEventListener('change', () => {
          const id = input.dataset.story;
          if (input.checked) {
            if (!state.selection.some((s) => s.id === id)) {
              if (state.selection.length >= 18) {
                input.checked = false;
                toast('This poster already has 18 stories — remove one first.', 'bad');
                return;
              }
              state.selection.push(payloads[id]);
            }
          } else {
            state.selection = state.selection.filter((s) => s.id !== id);
          }
          renderSelectedStories();
          updatePreview();
        });
      });

      $('#pickAll').addEventListener('click', () => {
        state.selection = items.slice(0, 18).map((a) => payloads[a.id]);
        $$('[data-story]', box).forEach((i) => {
          i.checked = state.selection.some((s) => s.id === i.dataset.story);
        });
        renderSelectedStories();
        updatePreview();
      });

      $('#pickNone').addEventListener('click', () => {
        state.selection = [];
        $$('[data-story]', box).forEach((i) => (i.checked = false));
        renderSelectedStories();
        updatePreview();
      });
    } catch (err) {
      toast(err.message, 'bad');
    }
  }

  // Crop a published or fetched story straight from the picker. Selecting it
  // first means the story is part of the poster, so the framing is saved with
  // the rest of the poster choices.
  async function openStoryCrop(id) {
    const payload = state.pickerItems && state.pickerItems[id];
    if (!payload || !payload.image) return;
    let index = state.selection.findIndex((s) => s.id === id);
    if (index < 0) {
      if (state.selection.length >= 18) {
        toast('This poster already has 18 stories — remove one first.', 'bad');
        return;
      }
      state.selection.push(payload);
      index = state.selection.length - 1;
      const box = $('#storyPicker').querySelector('[data-story="' + id + '"]');
      if (box) box.checked = true;
      renderSelectedStories();
    }
    await openCropWith({
      image: payload.image,
      crop: payload.crop,
      aspect: await cropAspectFor(state.template, { id, index }, '#posterPreview'),
      onApply: (crop) => {
        payload.crop = crop;
        rememberStoryCrop(id, crop);
        updatePickerCropRow(id);
        updatePreview();
        toast(crop ? 'Framing saved to this story' : 'Framing reset', 'ok');
      }
    });
  }

  function updatePickerCropRow(id) {
    const row = $('#storyPicker').querySelector('[data-row="' + id + '"]');
    if (!row) return;
    const payload = state.pickerItems[id];
    const crop = payload && payload.crop;
    const framed = crop && Number(crop.zoom) > 1.001;
    const badge = row.querySelector('.sr-framed');
    if (badge) {
      badge.textContent = framed ? '✧ Framed ' + Number(crop.zoom).toFixed(2) + '×' : '';
      badge.classList.toggle('hidden', !framed);
    }
    const button = row.querySelector('[data-crop-story]');
    if (button) button.textContent = framed ? 'Re-crop' : 'Crop';
    const thumb = row.querySelector('.sr-thumb');
    if (thumb && payload) {
      if (framed) thumb.setAttribute('data-crop', crop.zoom + ',' + crop.x + ',' + crop.y);
      else thumb.removeAttribute('data-crop');
      framePicture(thumb, crop);
    }
  }

  $('#storyPicker').addEventListener('click', async (e) => {
    const cropBtn = e.target.closest('[data-crop-story]');
    if (cropBtn) {
      e.preventDefault();
      e.stopPropagation();
      await openStoryCrop(cropBtn.dataset.cropStory);
      return;
    }
    const row = e.target.closest('.story-row');
    if (!row || e.target.matches('input')) return;
    const checkbox = row.querySelector('[data-story]');
    if (!checkbox) return;
    checkbox.checked = !checkbox.checked;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
  });

  $('#pSource').addEventListener('change', () => {
    loadStoryPicker();
    updatePreview();
  });

  $('#pParseCustom').addEventListener('click', async () => {
    const text = $('#pCustomNews').value.trim();
    if (!text) {
      toast('Paste some news first.', 'bad');
      return;
    }
    try {
      const data = await api('/api/parse', { method: 'POST', body: { text } });
      state.customDrafts = (data.drafts || []).map((d, i) =>
        Object.assign({}, d, {
          id: 'custom_' + i,
          image: d.image || '',
          crop: null,
          publishedAt: new Date().toISOString()
        })
      );
      renderCustomStories();
      renderSelectedStories();
      $('#pCustomCount').textContent = state.customDrafts.length + ' stories ready';
      toast(state.customDrafts.length + ' stories added to the poster', 'ok');
      updatePreview();
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  function renderCustomStories() {
    const box = $('#customStoryList');
    if (!box) return;
    box.innerHTML = state.customDrafts.length
      ? state.customDrafts
          .map(
            (d, i) =>
              '<div class="draft" style="padding:12px">' +
              '<div class="draft-head"><span class="draft-index">' + (i + 1) + '</span>' +
              '<span class="tag">' + (d.lang === 'ur' ? 'Urdu' : 'English') + '</span>' + catSelect(d.category, 'c' + i) +
              '<button type="button" class="draft-remove" data-custom-del="' + i + '" title="Delete this story">✕</button>' + '</div>' +
              '<input class="input" data-custom-title="' + i + '" value="' + esc(d.title) + '" style="margin-bottom:8px" />' +
              '<textarea class="textarea" data-custom-body="' + i + '" rows="2" style="min-height:60px">' + esc(d.body) + '</textarea>' +
              '<div class="es-pic">' +
                '<div class="es-thumb"' +
                  (d.image
                    ? ' data-custom-crop="' + i + '" role="button" tabindex="0" title="Click to crop this picture"' + cropDataAttrs(d.image, d.crop) + ' style="' + esc(cropBg(d.image)) + '"'
                    : '') +
                '>' +
                (d.image ? '' : '<span>◈</span>') +
                '</div>' +
                '<span class="es-pic-name">' + (d.image ? 'Picture attached' : 'No picture — BZU logo will be used') + '</span>' +
                (d.crop && Number(d.crop.zoom) > 1.001
                  ? '<span class="framed-badge">✧ Framed ' + Number(d.crop.zoom).toFixed(2) + '×</span>'
                  : '') +
                '<button type="button" class="btn btn-outline btn-sm" data-custom-pic="' + i + '">Choose picture</button>' +
                (d.image
                  ? '<button type="button" class="btn btn-outline btn-sm" data-custom-crop="' + i + '">Crop picture</button>' +
                    '<button type="button" class="btn btn-outline btn-sm" data-custom-unpic="' + i + '">Remove</button>'
                  : '') +
                '<input type="file" accept="image/*" data-custom-file="' + i + '" hidden />' +
              '</div>' +
              '</div>'
          )
          .join('')
      : '';
    requestAnimationFrame(() => applyCropFrames(box));
  }

  $('#customStoryList').addEventListener('input', (e) => {
    const t = e.target.dataset.customTitle;
    const b = e.target.dataset.customBody;
    if (t !== undefined) state.customDrafts[Number(t)].title = e.target.value;
    if (b !== undefined) state.customDrafts[Number(b)].body = e.target.value;
  });

  $('#customStoryList').addEventListener('change', async (e) => {
    const c = e.target.dataset.draft;
    if (c && String(c).startsWith('c')) {
      state.customDrafts[Number(String(c).slice(1))].category = e.target.value;
      return;
    }
    const picIndex = e.target.dataset.customFile;
    if (picIndex === undefined) return;
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const dataUrl = await readAsDataURL(file);
      const up = await api('/api/upload', { method: 'POST', body: { dataUrl } });
      const draft = state.customDrafts[Number(picIndex)];
      if (!draft) return;
      draft.image = up.url;
      draft.crop = null;
      renderCustomStories();
      updatePreview();
      toast('Picture added — press Crop picture to frame it', 'ok');
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  $('#customStoryList').addEventListener('click', (e) => {
    const del = e.target.closest('[data-custom-del]');
    if (del) {
      state.customDrafts.splice(Number(del.dataset.customDel), 1);
      renderCustomStories();
      renderSelectedStories();
      updatePreview();
      return;
    }
    const pick = e.target.closest('[data-custom-pic]');
    if (pick) {
      const input = $('#customStoryList').querySelector(
        '[data-custom-file="' + pick.dataset.customPic + '"]'
      );
      if (input) input.click();
      return;
    }
    const cropBtn = e.target.closest('[data-custom-crop]');
    if (cropBtn) {
      openCustomCrop(Number(cropBtn.dataset.customCrop));
      return;
    }
    const unpic = e.target.closest('[data-custom-unpic]');
    if (unpic) {
      const draft = state.customDrafts[Number(unpic.dataset.customUnpic)];
      if (draft) {
        draft.image = '';
        draft.crop = null;
        renderCustomStories();
        updatePreview();
      }
    }
  });

  $('#customStoryList').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.es-thumb[data-custom-crop]')) {
      e.preventDefault();
      e.target.click();
    }
  });

  async function loadPosterGallery(which) {
    try {
      const data = await api('/api/posters');
      const target = which === 'fetch' ? '#posterGalleryFetch' : '#posterGalleryStudio';
      const el = $(target);
      if (!el) return;
      el.innerHTML = data.posters.length
        ? data.posters
            .map(
              (p) =>
                '<div class="poster-card">' +
                '<a href="' + esc(p.file) + '" target="_blank" rel="noopener"><img src="' + esc(p.file) + '" alt="' + esc(p.title) + '" /></a>' +
                '<div class="pc-body">' +
                '<div class="pc-title">' + esc(p.title || 'BZU Poster') + '</div>' +
                '<div class="pc-meta">' + fmtDate(p.createdAt) + ' · ' + esc(p.template) + ' · ' + p.itemCount + ' stories</div>' +
                '<div class="pc-actions">' +
                '<a class="btn btn-outline btn-sm" href="' + esc(p.file) + '" download>↓</a>' +
                '<button class="icon-btn danger" data-poster-del="' + esc(p.id) + '" title="Delete">✕</button>' +
                '</div></div></div>'
            )
            .join('')
        : '<p class="muted" style="font-size:13px">No posters generated yet.</p>';
    } catch (err) {
      toast(err.message, 'bad');
    }
  }

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-poster-del]');
    if (!b) return;
    if (!window.confirm('Delete this poster picture?')) return;
    try {
      await api('/api/posters/' + b.dataset.posterDel, { method: 'DELETE' });
      toast('Poster deleted', 'ok');
      loadPosterGallery('fetch');
      loadPosterGallery('studio');
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  /* ---------------------------------------------------------- */

  if ($('#styleGrid')) loadDesigns();
  checkSession();
})();
