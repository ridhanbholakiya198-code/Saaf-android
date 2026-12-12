/* SAAF bridge (saaf-bridge.js; NOT native-bridge.js — Capacitor overwrites that name) — runs only inside the Capacitor Android app.
   In a normal browser this file does nothing and the original web behaviour stays. */
(function () {
  'use strict';
  var C = window.Capacitor;
  if (!(C && C.isNativePlatform && C.isNativePlatform())) return;

  var g = function (id) { return document.getElementById(id); };
  var BS = C.registerPlugin('BarcodeScanner');
  var APP = C.registerPlugin('App');
  var HTTP = (C.Plugins && C.Plugins.CapacitorHttp) || C.registerPlugin('CapacitorHttp');

  /* ---------------------------------------------------------------- 1. Native barcode scan */
  function showMsg(t, withPhoto) {
    g('cam-msg').textContent = t;
    g('cam-msg-box').classList.remove('hidden');
    g('btn-fallback-photo').classList.toggle('hidden', !withPhoto);
  }
  var scanning = false;
  async function nativeScan() {
    if (scanning) return;
    scanning = true;
    g('cam-msg-box').classList.add('hidden');
    try {
      try {
        var av = await BS.isGoogleBarcodeScannerModuleAvailable();
        if (!av.available) { showMsg('Scanner module download ho raha hai. Thodi der baad dobara dabao.'); await BS.installGoogleBarcodeScannerModule(); return; }
      } catch (e) {}
      var r = await BS.scan({ formats: ['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E'] });
      var code = r && r.barcodes && r.barcodes[0] && r.barcodes[0].rawValue;
      if (!code) return; // user cancelled
      if (navigator.vibrate) navigator.vibrate(40);
      g('scan-hint').classList.add('hidden');
      g('scan-busy').classList.remove('hidden');
      var res = await fetchOpenFoodFacts(code);
      g('scan-busy').classList.add('hidden');
      if (res && !res.error) openTruthSheet(res);
      else showMsg('Barcode (' + code + ') DB mein nahi mila.', true);
    } catch (e) {
      var m = String((e && e.message) || e);
      if (!/cancel/i.test(m)) showMsg('Scanner nahi khul paya. Naam/Code ya Photo tab use karo.', true);
    } finally {
      scanning = false;
      g('scan-busy').classList.add('hidden');
    }
  }
  g('btn-start-cam').addEventListener('click', function (e) { e.stopImmediatePropagation(); nativeScan(); }, true);
  g('btn-fallback-photo').addEventListener('click', function (e) {
    e.stopImmediatePropagation();
    switchTab('paste');
    g('btn-photo').click();
  }, true);

  /* ---------------------------------------------------------------- 2. Offline label OCR (ML Kit, row-aligned) */
  var CAM = C.registerPlugin('Camera');
  var TR = C.registerPlugin('TextRecognition');

  // Group OCR lines that share (about) the same y-centre into one row, left to right: "Total Sugar g   3.2"
  function rowAlign(res) {
    var lines = [];
    ((res && res.blocks) || []).forEach(function (b) {
      var ls = (b.lines && b.lines.length) ? b.lines : [b];
      ls.forEach(function (l) {
        var r = l.boundingBox;
        if (!r || !l.text) return;
        lines.push({ t: String(l.text).replace(/\s*\n\s*/g, ' '), x: r.left, cy: (r.top + r.bottom) / 2, h: Math.max(1, r.bottom - r.top) });
      });
    });
    if (!lines.length) return (res && res.text) || '';
    lines.sort(function (a, b) { return a.cy - b.cy; });
    var rows = [];
    lines.forEach(function (l) {
      var row = rows[rows.length - 1];
      if (row && Math.abs(l.cy - row.cy) <= 0.5 * Math.max(l.h, row.h)) {
        row.items.push(l);
        row.cy = (row.cy * (row.items.length - 1) + l.cy) / row.items.length;
        row.h = Math.max(row.h, l.h);
      } else rows.push({ cy: l.cy, h: l.h, items: [l] });
    });
    return rows.map(function (r) {
      return r.items.sort(function (a, b) { return a.x - b.x; }).map(function (i) { return i.t; }).join('   ');
    }).join('\n');
  }

  g('btn-photo').addEventListener('click', async function (e) {
    e.stopImmediatePropagation();
    var st = g('photo-status');
    try {
      var ph = await CAM.getPhoto({ quality: 90, resultType: 'uri', source: 'PROMPT', correctOrientation: true, saveToGallery: false });
      if (!ph || !ph.path) throw new Error('no path');
      st.textContent = 'Packet padh raha hoon (offline)…';
      st.classList.remove('hidden');
      var res = await TR.processImage({ path: ph.path });
      var text = rowAlign(res);
      g('paste-ingredients').value = text;
      var raw = analyzeLabelText(text, {
        barcode: 'Photo OCR', name: 'Scanned Packet', brand: 'Offline OCR (ML Kit)', source: 'Photo Scan',
        claim: 'Phone par hi ML Kit OCR se padha gaya; rules local engine ne check kiye.'
      });
      if (!raw.ingredientsText && raw.sugarMissing && !raw.sodiumMg100 && !raw.calories100 && !raw.satFat100) {
        st.textContent = 'Photo se text nahi padh paya. Dobara saaf photo lo ya text paste karo.';
        return;
      }
      st.classList.add('hidden');
      openTruthSheet(evaluateProduct(raw));
    } catch (err) {
      var m = String((err && err.message) || err);
      if (/cancel/i.test(m)) { st.classList.add('hidden'); return; }
      st.textContent = 'Photo se text nahi padh paya. Dobara saaf photo lo ya text paste karo.';
      st.classList.remove('hidden');
    }
  }, true);

  /* ---------------------------------------------------------------- 3. CORS-free web fallback */
  var UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
  async function http(url, ms) {
    var r = await HTTP.get({ url: url, headers: { 'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9' }, connectTimeout: ms, readTimeout: ms, responseType: 'text' });
    if (r.status >= 400) throw new Error('HTTP ' + r.status);
    return typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
  }
  var PREF = ['bigbasket', 'jiomart', 'blinkit', 'zepto', 'amazon.in', 'openfoodfacts', 'swiggy', 'flipkart', 'nestle', 'britannia', 'parle', 'itcportal', 'dabur', 'mondelez', 'pepsico'];
  var SKIP = /youtube|facebook|instagram|twitter|pinterest|\.pdf(\?|$)/i;
  function ddgLinks(html) {
    var d = new DOMParser().parseFromString(html, 'text/html'), out = [];
    d.querySelectorAll('a.result__a').forEach(function (a) {
      var h = a.getAttribute('href') || '', m = h.match(/uddg=([^&]+)/);
      if (m) h = decodeURIComponent(m[1]);
      if (/^\/\//.test(h)) h = 'https:' + h;
      if (/^https?:/.test(h) && !SKIP.test(h)) out.push({ url: h, title: a.textContent.trim() });
    });
    var score = function (u) { for (var i = 0; i < PREF.length; i++) if (u.indexOf(PREF[i]) >= 0) return i; return 99; };
    return out.sort(function (a, b) { return score(a.url) - score(b.url); });
  }
  function cleanTitle(t) { return String(t || '').split(/\s[-|–:]\s/)[0].trim().slice(0, 60); }
  function triedGet() { try { return JSON.parse(localStorage.getItem('saaf_web_tried') || '{}'); } catch (e) { return {}; } }

  async function webLookup(barcode, name) {
    var tried = triedGet();
    if (tried[barcode] && Date.now() - tried[barcode] < 6 * 3600 * 1000) return null;
    tried[barcode] = Date.now();
    try { localStorage.setItem('saaf_web_tried', JSON.stringify(tried)); } catch (e) {}
    var q = [name, barcode, 'ingredients nutrition India'].filter(Boolean).join(' ');
    var html = await http('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), 9000);
    var links = ddgLinks(html).slice(0, 5);
    var toks = String(name || '').toLowerCase().split(/\s+/).filter(function (w) { return w.length > 2; }).slice(0, 2);
    var best = null;
    for (var i = 0; i < links.length; i++) {
      try {
        var page = await http(links[i].url, 8000);
        var low = page.toLowerCase();
        var relevant = low.indexOf(barcode) >= 0 || (toks.length > 0 && toks.every(function (t) { return low.indexOf(t) >= 0; }));
        if (!relevant) continue;
        var p = parseLabelText(page.slice(0, 700000), { web: true });
        p.title = cleanTitle(links[i].title);
        if (p.ingredients) { best = p; break; }
        if (!best && p.sugar != null) best = p;
      } catch (e) {}
    }
    return best;
  }

  function mergeWeb(base, f) {
    var raw = Object.assign({}, base);
    if (f.ingredients) raw.ingredientsText = f.ingredients;
    if (base.sugarMissing && f.sugar != null) { raw.sugarPer100 = f.sugar; raw.sugarMissing = false; }
    if (!base.sodium100 && f.sodiumMg != null) raw.sodiumMg100 = f.sodiumMg;
    if (!base.satFat100 && f.satFat != null) raw.satFat100 = f.satFat;
    if (!base.calories100 && f.kcal != null) raw.calories100 = f.kcal;
    if (String(base.servingLabel).indexOf('Standard') === 0 && f.pack > 0) {
      raw.servingSize = f.pack; raw.unit = f.unit; raw.servingLabel = '1 Pack (' + f.pack + f.unit + ')';
    }
    raw.source = 'Web search se (verify karo)';
    raw.claimVsReality = 'Open Food Facts mein poora data nahi tha; public web page se mila. Pack ke label se match karke dekho.';
    var ev = evaluateProduct(raw);
    saveToOfflineCache(ev);
    return ev;
  }
  async function enrich(base) {
    var f = await webLookup(base.barcode, base.name && !/^Product \d+/.test(base.name) ? base.name : '');
    if (!f) return null;
    if (!base.name || /^Product \d+/.test(base.name)) base = Object.assign({}, base, { name: f.title || base.name });
    if (!f.ingredients && f.sugar == null) return null;
    return mergeWeb(base, f);
  }

  window.addEventListener('load', function () {
    var origFetch = window.fetchOpenFoodFacts;
    window.fetchOpenFoodFacts = async function (code) {
      var r = await origFetch(code);
      if (r !== null) return r;
      try {
        var cc = String(code).replace(/\D/g, '');
        var base = evaluateProduct({
          barcode: cc, name: 'Product ' + cc, brand: 'Web search • ' + cc, source: 'Web search', sugarMissing: true,
          sugarPer100: 0, sodiumMg100: 0, satFat100: 0, calories100: 0, servingSize: 100, servingLabel: 'Standard 100',
          ingredientsText: '', unit: '', extraFlags: []
        });
        var w = await enrich(base);
        if (w) return w;
      } catch (e) {}
      return r;
    };

    var origOpen = window.openTruthSheet;
    window.openTruthSheet = function (p) {
      origOpen(p);
      if (p && (p.ingMissing || p.sugarMissing) && /^\d{6,14}$/.test(String(p.barcode || ''))) bgEnrich(p);
    };
    async function bgEnrich(p) {
      var tag = g('verdict-source'), keep = tag.textContent;
      tag.textContent = 'Web se ingredients dhundh raha hoon…';
      try {
        var w = await enrich(p);
        var cur = state.currentProduct;
        if (w && cur && cur.barcode === p.barcode && cur.name === p.name && !g('truth-sheet').classList.contains('hidden')) {
          state.currentProduct = w; renderTruthCard(); recordHistory(w);
        } else tag.textContent = keep;
      } catch (e) { tag.textContent = keep; }
    }
  });


  /* ---------------------------------------------------------------- 4. Native share (image + text) */
  var SH = C.registerPlugin('Share');
  var FS = C.registerPlugin('Filesystem');
  function blobToB64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1]); };
      r.onerror = rej;
      r.readAsDataURL(blob);
    });
  }
  window.SAAF_NATIVE = {
    shareImage: async function (blob, text) {
      try {
        var f = await FS.writeFile({ path: 'saaf-share.png', data: await blobToB64(blob), directory: 'CACHE' });
        await SH.share({ title: 'SAAF', text: text, files: [f.uri], dialogTitle: 'SAAF share karo' });
      } catch (e) {
        if (/cancel/i.test(String((e && e.message) || e))) return;
        try { await SH.share({ title: 'SAAF', text: text, dialogTitle: 'SAAF share karo' }); } catch (e2) {}
      }
    }
  };
  window.__saafBridge = 'ok';

  /* ---------------------------------------------------------------- Android back button */
  try {
    APP.addListener('backButton', function () {
      var open = ['details-modal', 'lang-modal'].map(g).find(function (m) { return !m.classList.contains('hidden'); });
      if (open) { open.classList.add('hidden'); return; }
      if (!g('truth-sheet').classList.contains('hidden')) { backToHome(); return; }
      if (state.activeTab !== 'scan') { switchTab('scan'); return; }
      APP.exitApp();
    });
  } catch (e) {}
})();
