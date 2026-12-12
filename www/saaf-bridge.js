/* SAAF bridge (saaf-bridge.js) — runs inside the Capacitor Android app.
   In a normal browser this file does nothing and the original web behaviour stays. */
(function () {
  'use strict';

  function boot() {
    var C = window.Capacitor;
    if (!(C && C.isNativePlatform && C.isNativePlatform())) return false;
    if (window.__saafBridge === 'ok') return true;

    function plugin(name) {
      try {
        if (C.Plugins && C.Plugins[name]) return C.Plugins[name];
        return C.registerPlugin(name);
      } catch (e) {
        return C.Plugins ? C.Plugins[name] : null;
      }
    }

    var g = function (id) { return document.getElementById(id); };
    var BS = plugin('BarcodeScanner');
    var APP = plugin('App');
    var HTTP = plugin('CapacitorHttp');
    var CAM = plugin('Camera');
    var TR = plugin('TextRecognition');
    var SH = plugin('Share');
    var FS = plugin('Filesystem');

    /* ---------------------------------------------------------------- 1. Native barcode scan */
    function showMsg(t, withPhoto) {
      if (!g('cam-msg')) return;
      g('cam-msg').textContent = t;
      g('cam-msg-box').classList.remove('hidden');
      g('btn-fallback-photo').classList.toggle('hidden', !withPhoto);
    }

    var scanning = false;
    async function nativeScan() {
      if (scanning || !BS) return;
      scanning = true;
      if (g('cam-msg-box')) g('cam-msg-box').classList.add('hidden');
      try {
        try {
          var av = await BS.isGoogleBarcodeScannerModuleAvailable();
          if (!av.available) {
            showMsg('Scanner module download ho raha hai. Thodi der baad dobara dabao.', false);
            await BS.installGoogleBarcodeScannerModule();
            return;
          }
        } catch (e) {}
        var r = await BS.scan({ formats: ['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E'] });
        var code = r && r.barcodes && r.barcodes[0] && r.barcodes[0].rawValue;
        if (!code) return;
        if (navigator.vibrate) navigator.vibrate(40);
        if (g('scan-hint')) g('scan-hint').classList.add('hidden');
        if (g('scan-busy')) g('scan-busy').classList.remove('hidden');
        var res = await fetchOpenFoodFacts(code);
        if (g('scan-busy')) g('scan-busy').classList.add('hidden');
        if (res && !res.error) openTruthSheet(res);
        else openTruthSheet(evaluateProduct({
          barcode: String(code), name: 'Product ' + code, brand: 'Barcode • ' + code,
          source: 'Barcode Scan', sugarMissing: true, sugarPer100: 0, sodiumMg100: 0,
          satFat100: 0, calories100: 0, servingSize: 100, servingLabel: 'Standard 100',
          ingredientsText: '', unit: '', extraFlags: []
        }));
      } catch (e) {
        var m = String((e && e.message) || e);
        if (!/cancel/i.test(m)) showMsg('Scanner nahi khul paya. Naam/Code ya Photo tab use karo.', true);
      } finally {
        scanning = false;
        if (g('scan-busy')) g('scan-busy').classList.add('hidden');
      }
    }

    /* ---------------------------------------------------------------- 2. Offline label OCR (ML Kit, row-aligned) */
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

    async function takePhotoSafe() {
      if (!CAM) throw new Error('Camera plugin missing');
      try { await CAM.requestPermissions({ permissions: ['camera', 'photos'] }); } catch (e) {}
      try {
        return await CAM.getPhoto({
          quality: 90,
          resultType: 'uri',
          source: 'PROMPT',
          promptLabelHeader: 'Packet ki photo',
          promptLabelPhoto: 'Gallery se chuno',
          promptLabelPicture: 'Camera se lo',
          correctOrientation: true,
          saveToGallery: false
        });
      } catch (e1) {
        var msg1 = String((e1 && e1.message) || e1);
        if (/cancel/i.test(msg1)) throw e1;
        return await CAM.getPhoto({
          quality: 90,
          resultType: 'uri',
          source: 'CAMERA',
          correctOrientation: true,
          saveToGallery: false
        });
      }
    }

    async function takePhoto() {
      var st = g('photo-status');
      try {
        var ph = await takePhotoSafe();
        var imgPath = ph && (ph.path || ph.webPath);
        if (!imgPath) throw new Error('no path');
        if (st) { st.textContent = 'Packet padh raha hoon (offline)…'; st.classList.remove('hidden'); }
        if (!TR) throw new Error('TextRecognition plugin missing');
        var res = await TR.processImage({ path: imgPath });
        var text = rowAlign(res);
        if (g('paste-ingredients')) g('paste-ingredients').value = text;
        var raw = analyzeLabelText(text, {
          barcode: 'Photo OCR', name: 'Scanned Packet', brand: 'Offline OCR (ML Kit)', source: 'Photo Scan',
          claim: 'Phone par hi ML Kit OCR se padha gaya; rules local engine ne check kiye.'
        });
        if (!raw.ingredientsText && raw.sugarMissing && !raw.sodiumMg100 && !raw.calories100 && !raw.satFat100) {
          if (st) { st.textContent = 'Photo se text nahi padh paya. Dobara saaf photo lo ya text paste karo.'; st.classList.remove('hidden'); }
          return;
        }
        if (st) st.classList.add('hidden');
        openTruthSheet(evaluateProduct(raw));
      } catch (err) {
        var m = String((err && err.message) || err);
        if (/cancel/i.test(m)) { if (st) st.classList.add('hidden'); return; }
        if (st) {
          st.textContent = /permission|denied/i.test(m)
            ? 'Camera permission allow karo ya neeche text paste karo.'
            : 'Photo se text nahi padh paya. Dobara saaf photo lo ya text paste karo.';
          st.classList.remove('hidden');
        }
      }
    }

    /* ---------------------------------------------------------------- 3. 4-Layer Free Smart Data Fallbacks */
    var UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
    async function http(url, ms) {
      if (!HTTP) throw new Error('HTTP missing');
      var r = await HTTP.get({ url: url, headers: { 'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9' }, connectTimeout: ms, readTimeout: ms, responseType: 'text' });
      if (r.status >= 400) throw new Error('HTTP ' + r.status);
      return typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
    }
    async function httpJson(url, ms) { return JSON.parse(await http(url, ms)); }

    async function offNameLookup(name, excludeCode) {
      var cleanName = String(name || '').replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!cleanName || /^Product \d+/i.test(cleanName)) return null;
      try {
        var url = 'https://world.openfoodfacts.org/cgi/search.pl?search_terms=' + encodeURIComponent(cleanName) + '&search_simple=1&action=process&json=1&page_size=6&fields=code,product_name,brands,nutriments,ingredients_text,ingredients_text_en,product_quantity,quantity';
        var data = await httpJson(url, 6500);
        var prods = (data && data.products) || [];
        for (var i = 0; i < prods.length; i++) {
          var pr = prods[i];
          if (!pr || pr.code === excludeCode) continue;
          var ing = pr.ingredients_text_en || pr.ingredients_text || '';
          var nu = pr.nutriments || {};
          var sug = nu.sugars_100g != null ? Number(nu.sugars_100g) : (nu.sugars_100ml != null ? Number(nu.sugars_100ml) : null);
          if (ing.length > 10 || sug != null) {
            return {
              ingredients: ing, sugar: sug,
              sodiumMg: nu.sodium_100g != null ? Math.round(Number(nu.sodium_100g) * 1000) : null,
              satFat: nu['saturated-fat_100g'] != null ? Number(nu['saturated-fat_100g']) : null,
              kcal: nu['energy-kcal_100g'] != null ? Number(nu['energy-kcal_100g']) : null,
              pack: 0, unit: '', sourceLabel: 'Similar pack se (Open Food Facts)'
            };
          }
        }
      } catch (e) {}
      return null;
    }

    async function ocrRemoteImage(imgUrl) {
      if (!imgUrl || !HTTP || !FS || !TR) return '';
      try {
        var resp = await HTTP.get({ url: imgUrl, connectTimeout: 8000, readTimeout: 8000, responseType: 'blob' });
        var b64 = typeof resp.data === 'string' ? resp.data : '';
        if (!b64 || b64.length < 100) return '';
        if (b64.indexOf('base64,') >= 0) b64 = b64.split('base64,')[1];
        var f = await FS.writeFile({ path: 'off-ocr-tmp.jpg', data: b64, directory: 'CACHE' });
        var path = f && f.uri;
        if (!path) {
          var u = await FS.getUri({ path: 'off-ocr-tmp.jpg', directory: 'CACHE' });
          path = u && u.uri;
        }
        if (!path) return '';
        return rowAlign(await TR.processImage({ path: path }));
      } catch (e) { return ''; }
    }

    async function offImageOcr(base) {
      var urls = [base.ingImageUrl, base.nutriImageUrl].filter(Boolean);
      if (!urls.length) return null;
      var combined = '';
      for (var i = 0; i < urls.length; i++) {
        var txt = await ocrRemoteImage(urls[i]);
        if (txt) combined += '\n' + txt;
      }
      if (!combined.trim()) return null;
      var p = parseLabelText(combined, {});
      if (!p.ingredients && p.sugar == null && p.sodiumMg == null && p.satFat == null && p.kcal == null) return null;
      p.sourceLabel = 'OFF back-photo OCR se';
      return p;
    }

    var PREF = ['bigbasket', 'jiomart', 'blinkit', 'zepto', 'amazon.in', 'openfoodfacts', 'swiggy', 'flipkart', 'nestle', 'britannia', 'parle', 'itcportal', 'dabur', 'mondelez', 'pepsico'];
    var SKIP = /youtube|facebook|instagram|twitter|pinterest|\.pdf(\?|$)/i;
    function ddgParse(html) {
      var d = new DOMParser().parseFromString(html, 'text/html'), links = [], snippets = [];
      d.querySelectorAll('.result').forEach(function (resEl) {
        var a = resEl.querySelector('a.result__a');
        var sn = resEl.querySelector('.result__snippet');
        if (sn && sn.textContent) snippets.push(sn.textContent.trim());
        if (!a) return;
        var h = a.getAttribute('href') || '', m = h.match(/uddg=([^&]+)/);
        if (m) h = decodeURIComponent(m[1]);
        if (/^\/\//.test(h)) h = 'https:' + h;
        if (/^https?:/.test(h) && !SKIP.test(h)) links.push({ url: h, title: a.textContent.trim() });
      });
      var score = function (u) { for (var i = 0; i < PREF.length; i++) if (u.indexOf(PREF[i]) >= 0) return i; return 99; };
      links.sort(function (a, b) { return score(a.url) - score(b.url); });
      return { links: links, snippets: snippets.join('\n') };
    }
    function extractStructuredText(html) {
      var parts = [];
      var ldRx = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi, m;
      while ((m = ldRx.exec(html))) parts.push(m[1]);
      var ogRx = /<meta[^>]+(?:property|name)=["'](?:og:description|description)["'][^>]+content=["']([^"']+)["']/gi;
      while ((m = ogRx.exec(html))) parts.push(m[1]);
      return parts.join('\n');
    }
    function cleanTitle(t) { return String(t || '').split(/\s[-|–:]\s/)[0].trim().slice(0, 60); }
    function triedGet() { try { return JSON.parse(localStorage.getItem('saaf_web_tried') || '{}'); } catch (e) { return {}; } }

    async function webLookup(barcode, name) {
      var tried = triedGet();
      if (tried[barcode] && Date.now() - tried[barcode] < 2 * 3600 * 1000) return null;
      tried[barcode] = Date.now();
      try { localStorage.setItem('saaf_web_tried', JSON.stringify(tried)); } catch (e) {}
      var q = [name, barcode, 'ingredients nutrition India'].filter(Boolean).join(' ');
      var html = await http('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), 9000);
      var parsedDdg = ddgParse(html);
      var links = parsedDdg.links.slice(0, 5);
      var toks = String(name || '').toLowerCase().split(/\s+/).filter(function (w) { return w.length > 2; }).slice(0, 2);
      var best = null;
      if (parsedDdg.snippets) {
        var sp = parseLabelText(parsedDdg.snippets, { web: true });
        if (sp.ingredients || sp.sugar != null) {
          sp.title = links[0] ? cleanTitle(links[0].title) : name;
          sp.sourceLabel = 'Web snippet se (verify karo)';
          best = sp;
        }
      }
      for (var i = 0; i < links.length; i++) {
        try {
          var page = await http(links[i].url, 8000);
          var low = page.toLowerCase();
          var relevant = low.indexOf(barcode) >= 0 || (toks.length > 0 && toks.every(function (t) { return low.indexOf(t) >= 0; }));
          if (!relevant) continue;
          var structured = extractStructuredText(page);
          var p = parseLabelText((structured ? structured + '\n' : '') + page.slice(0, 700000), { web: true });
          p.title = cleanTitle(links[i].title);
          p.sourceLabel = 'Web search se (verify karo)';
          if (p.ingredients) { best = p; break; }
          if (!best && p.sugar != null) best = p;
        } catch (e) {}
      }
      return best;
    }

    async function usdaLookup(name) {
      var cleanName = String(name || '').replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!cleanName || /^Product \d+/i.test(cleanName)) return null;
      try {
        var url = 'https://api.nal.usda.gov/fdc/v1/foods/search?api_key=DEMO_KEY&query=' + encodeURIComponent(cleanName) + '&dataType=Branded&pageSize=3';
        var data = await httpJson(url, 7000);
        var foods = (data && data.foods) || [];
        for (var i = 0; i < foods.length; i++) {
          var fd = foods[i];
          var ing = fd.ingredients || '';
          var ns = fd.foodNutrients || [];
          var getN = function (rx) {
            var hit = ns.find(function (n) { return rx.test(String(n.nutrientName || '')); });
            return hit && hit.value != null ? Number(hit.value) : null;
          };
          var sug = getN(/sugars,\s*total/i), sod = getN(/^sodium/i), sat = getN(/fatty acids,\s*total saturated/i), kcal = getN(/^energy/i);
          if (ing || sug != null) {
            return { ingredients: ing, sugar: sug, sodiumMg: sod, satFat: sat, kcal: kcal, pack: 0, unit: '', title: fd.description || cleanName, sourceLabel: 'USDA FoodData se (verify karo)' };
          }
        }
      } catch (e) {}
      return null;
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
      raw.source = f.sourceLabel || 'Web search se (verify karo)';
      raw.claimVsReality = 'Open Food Facts mein poora data nahi tha; ' + raw.source + ' mila. Pack ke label se match karke dekho.';
      var ev = evaluateProduct(raw);
      saveToOfflineCache(ev);
      return ev;
    }

    async function enrich(base) {
      var prodName = base.name && !/^Product \d+/.test(base.name) ? base.name : '';
      var merged = base, changed = false;
      if ((merged.ingMissing || merged.sugarMissing) && (merged.ingImageUrl || merged.nutriImageUrl)) {
        var fImg = await offImageOcr(merged);
        if (fImg) { merged = mergeWeb(merged, fImg); changed = true; }
      }
      if ((merged.ingMissing || merged.sugarMissing) && prodName) {
        var fName = await offNameLookup(prodName, merged.barcode);
        if (fName) { merged = mergeWeb(merged, fName); changed = true; }
      }
      if (merged.ingMissing || merged.sugarMissing) {
        var fWeb = await webLookup(merged.barcode, prodName);
        if (fWeb) {
          if (!prodName && fWeb.title) merged = Object.assign({}, merged, { name: fWeb.title });
          merged = mergeWeb(merged, fWeb);
          changed = true;
        }
      }
      if ((merged.ingMissing || merged.sugarMissing) && (prodName || (merged.name && !/^Product \d+/.test(merged.name)))) {
        var fUsda = await usdaLookup(prodName || merged.name);
        if (fUsda) { merged = mergeWeb(merged, fUsda); changed = true; }
      }
      return changed ? merged : null;
    }

    /* ---------------------------------------------------------------- 4. Native share (image + text) */
    function blobToB64(blob) {
      return new Promise(function (res, rej) {
        var r = new FileReader();
        r.onload = function () { res(String(r.result).split(',')[1]); };
        r.onerror = rej;
        r.readAsDataURL(blob);
      });
    }

    async function shareImage(blob, text) {
      var uri = '';
      try {
        if (FS) {
          var b64 = await blobToB64(blob);
          var f = await FS.writeFile({ path: 'saaf-share.png', data: b64, directory: 'CACHE' });
          uri = f && f.uri;
          if (!uri) {
            var u = await FS.getUri({ path: 'saaf-share.png', directory: 'CACHE' });
            uri = u && u.uri;
          }
        }
      } catch (e) {}
      if (SH && uri) {
        try { await SH.share({ title: 'SAAF', text: text, files: [uri], dialogTitle: 'SAAF share karo' }); return; } catch (e1) {
          if (/cancel/i.test(String((e1 && e1.message) || e1))) return;
        }
        try { await SH.share({ title: 'SAAF', text: text, url: uri, dialogTitle: 'SAAF share karo' }); return; } catch (e2) {
          if (/cancel/i.test(String((e2 && e2.message) || e2))) return;
        }
      }
      if (SH) {
        try { await SH.share({ title: 'SAAF', text: text, dialogTitle: 'SAAF share karo' }); return; } catch (e3) {
          if (/cancel/i.test(String((e3 && e3.message) || e3))) return;
          alert('Share nahi ho paya: ' + String((e3 && e3.message) || e3));
        }
      }
    }

    /* ---------------------------------------------------------------- 5. Expose & wire hooks */
    window.SAAF_NATIVE = {
      nativeScan: nativeScan,
      takePhoto: takePhoto,
      shareImage: shareImage
    };
    window.__saafBridge = 'ok';

    if (g('btn-start-cam')) {
      g('btn-start-cam').addEventListener('click', function (e) { e.stopImmediatePropagation(); nativeScan(); }, true);
    }
    if (g('btn-fallback-photo')) {
      g('btn-fallback-photo').addEventListener('click', function (e) {
        e.stopImmediatePropagation();
        switchTab('paste');
        setTimeout(takePhoto, 60);
      }, true);
    }

    if (typeof window.fetchOpenFoodFacts === 'function') {
      var origFetch = window.fetchOpenFoodFacts;
      window.fetchOpenFoodFacts = async function (code) {
        var r = await origFetch(code);
        if (r !== null) return r;
        try {
          var cc = String(code).replace(/\D/g, '');
          var base = evaluateProduct({
            barcode: cc, name: 'Product ' + cc, brand: 'Barcode • ' + cc, source: 'Web search', sugarMissing: true,
            sugarPer100: 0, sodiumMg100: 0, satFat100: 0, calories100: 0, servingSize: 100, servingLabel: 'Standard 100',
            ingredientsText: '', unit: '', extraFlags: []
          });
          var w = await enrich(base);
          if (w) return w;
        } catch (e) {}
        return r;
      };
    }

    if (typeof window.openTruthSheet === 'function') {
      var origOpen = window.openTruthSheet;
      window.openTruthSheet = function (p) {
        origOpen(p);
        if (p && (p.ingMissing || p.sugarMissing) && /^\d{6,14}$/.test(String(p.barcode || ''))) bgEnrich(p);
      };
      async function bgEnrich(p) {
        var tag = g('verdict-source'), keep = tag ? tag.textContent : '';
        if (tag) tag.textContent = 'Web se ingredients dhundh raha hoon…';
        try {
          var w = await enrich(p);
          var cur = state.currentProduct;
          if (w && cur && cur.barcode === p.barcode && cur.name === p.name && g('truth-sheet') && !g('truth-sheet').classList.contains('hidden')) {
            state.currentProduct = w; renderTruthCard(); recordHistory(w);
          } else if (tag) tag.textContent = keep;
        } catch (e) { if (tag) tag.textContent = keep; }
      }
    }

    try {
      if (APP) {
        APP.addListener('backButton', function () {
          var open = ['details-modal', 'lang-modal'].map(g).find(function (m) { return m && !m.classList.contains('hidden'); });
          if (open) { open.classList.add('hidden'); return; }
          if (g('truth-sheet') && !g('truth-sheet').classList.contains('hidden')) { backToHome(); return; }
          if (state.activeTab !== 'scan') { switchTab('scan'); return; }
          APP.exitApp();
        });
      }
    } catch (e) {}

    return true;
  }

  if (!boot()) {
    window.addEventListener('DOMContentLoaded', boot);
    window.addEventListener('load', boot);
  }
})();
