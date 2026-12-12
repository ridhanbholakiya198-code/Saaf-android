/* SAAF native bridge — runs only inside the Capacitor Android app.
   In a normal browser this file does nothing and the original web behaviour stays. */
(function () {
  'use strict';
  var C = window.Capacitor;
  if (!(C && C.isNativePlatform && C.isNativePlatform())) return;

  var g = function (id) { return document.getElementById(id); };
  var BS = C.registerPlugin('BarcodeScanner');
  var OCR = C.registerPlugin('SaafOcr');
  var APP = C.registerPlugin('App');
  var HTTP = C.Plugins.CapacitorHttp;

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
    g('photo-input').click();
  }, true);

  /* ---------------------------------------------------------------- label text parser (OCR + web pages) */
  var STOP = '(?:allergen|contains\\s+(?:permitted|added|no|milk|soy|wheat|nuts)|may contain|nutrition|nutritional|manufactured|marketed|mfd|best before|net\\s*(?:wt|weight|qty|quantity)|fssai|store in|storage|directions|customer care|use by|packed|consume)';
  function num(s) { return parseFloat(String(s).replace(',', '.')); }
  function parseLabelText(raw, opt) {
    opt = opt || {};
    var flat = String(raw || '').replace(/\\u0026/g, '&').replace(/\\"/g, '"').replace(/\\n/g, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ');
    var sep = opt.web ? '["\']?\\s*[:\\-–]\\s*["\']?' : '\\s*[:\\-–]?\\s*';
    var re = new RegExp('ingredients?' + sep + '(.{15,900}?)(?=\\s' + STOP + '\\b|["\']\\s*[,}]|$)', 'ig');
    var ing = '', m;
    while ((m = re.exec(flat))) {
      var c = m[1].trim().replace(/[.\s]+$/, '');
      if ((c.match(/,/g) || []).length >= 2 && c.length > 15) { ing = c; break; }
    }
    var part = flat, ni = flat.search(/nutrition|nutritional|per\s*100/i);
    if (ni >= 0) part = flat.slice(ni);
    function pick(rx, max) { var x = part.match(rx); if (!x) return null; var v = num(x[1]); return isFinite(v) && v >= 0 && v <= max ? v : null; }
    var sugar = pick(/sugars?\b[^0-9a-z]{0,12}(\d+(?:[.,]\d+)?)\s*g\b/i, 100);
    var satFat = pick(/saturated\s*fat[^0-9a-z]{0,12}(\d+(?:[.,]\d+)?)\s*g\b/i, 100);
    var kcal = pick(/(?:energy|calories)[^0-9]{0,15}(\d+(?:[.,]\d+)?)\s*kcal/i, 900);
    var sodiumMg = null, sm = part.match(/sodium\b[^0-9a-z]{0,12}(\d+(?:[.,]\d+)?)\s*(mg|g)\b/i);
    if (sm) { var sv = num(sm[1]) * (sm[2].toLowerCase() === 'g' ? 1000 : 1); if (sv >= 0 && sv <= 5000) sodiumMg = sv; }
    else { var salt = pick(/salt\b[^0-9a-z]{0,12}(\d+(?:[.,]\d+)?)\s*g\b/i, 20); if (salt != null) sodiumMg = salt * 400; }
    var pack = 0, unit = '', pm = flat.match(/(?:net\s*(?:wt|weight|qty|quantity|content|contents)?\.?|nett?\.?\s*wt\.?)\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(kg|gm|g|ml|l)\b/i);
    if (pm) {
      var u = pm[2].toLowerCase(); pack = parseFloat(pm[1]);
      if (u === 'kg' || u === 'l') pack *= 1000;
      unit = (u === 'ml' || u === 'l') ? 'ml' : 'g';
    }
    return { ingredients: ing, sugar: sugar, satFat: satFat, kcal: kcal, sodiumMg: sodiumMg, pack: pack, unit: unit, flat: flat };
  }

  /* ---------------------------------------------------------------- 2. Offline photo OCR (ML Kit) */
  function fileToB64(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        URL.revokeObjectURL(url);
        var max = 1800, w = img.width, h = img.height;
        if (w > max || h > max) { var s = max / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
        var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        cv.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL('image/jpeg', 0.9).split(',')[1]);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Image load failed')); };
      img.src = url;
    });
  }
  g('photo-input').addEventListener('change', async function (e) {
    if (e._gem) return; // let original Gemini handler run
    var input = e.target, file = input.files && input.files[0];
    if (!file) return;
    e.stopImmediatePropagation();
    var st = g('photo-status');
    st.textContent = 'Packet padh raha hoon (offline)…';
    st.classList.remove('hidden');
    try {
      var b64 = await fileToB64(file);
      var out = await OCR.recognize({ base64: b64 });
      var p = parseLabelText(out.text || '');
      if (!p.ingredients && p.sugar == null && p.sodiumMg == null) throw new Error('Text nahi mila');
      g('paste-ingredients').value = p.ingredients;
      if (p.sugar != null) g('paste-sugar').value = p.sugar;
      var size = p.pack > 0 ? p.pack : 100;
      var raw = {
        barcode: 'Photo OCR', name: 'Scanned Packet', brand: 'Offline OCR (ML Kit)', source: 'Photo Scan',
        unit: p.unit, sugarMissing: p.sugar == null, sugarPer100: p.sugar || 0,
        sodiumMg100: p.sodiumMg || 0, satFat100: p.satFat || 0, calories100: p.kcal || 0,
        servingSize: size, servingLabel: p.pack > 0 ? '1 Pack (' + size + p.unit + ')' : 'Standard 100',
        ingredientsText: p.ingredients || '',
        claimVsReality: 'Phone par hi ML Kit OCR se padha gaya; rules local engine ne check kiye.',
        extraFlags: []
      };
      st.classList.add('hidden');
      input.value = '';
      openTruthSheet(evaluateProduct(raw));
    } catch (err) {
      var key = ''; try { key = localStorage.getItem('saaf_gemini_key') || ''; } catch (x) {}
      if (key) {
        st.textContent = 'Offline OCR fail, Gemini try ho raha hai…';
        var ev = new Event('change'); ev._gem = true; input.dispatchEvent(ev);
      } else {
        st.textContent = 'Photo se text nahi padh paya (' + ((err && err.message) || 'error') + '). Dobara saaf photo lo ya text paste karo.';
        input.value = '';
      }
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

  /* ---------------------------------------------------------------- Android back button */
  try {
    APP.addListener('backButton', function () {
      var open = ['details-modal', 'api-modal', 'lang-modal'].map(g).find(function (m) { return !m.classList.contains('hidden'); });
      if (open) { open.classList.add('hidden'); return; }
      if (!g('truth-sheet').classList.contains('hidden')) { backToHome(); return; }
      if (state.activeTab !== 'scan') { switchTab('scan'); return; }
      APP.exitApp();
    });
  } catch (e) {}
})();
