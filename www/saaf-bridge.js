var TL = function (s) { try { return typeof L === 'function' ? L(s) : s; } catch (e) { return s; } };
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
    async function handleScannedCode(code) {
      if (!code) return;
      if (navigator.vibrate) navigator.vibrate(40);
      if (typeof window.stopCamera === 'function') await window.stopCamera();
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
    }

    async function startInAppLiveCam() {
      if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && 'BarcodeDetector' in window)) return false;
      var stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      state.cameraStream = stream;
      state.scanning = true;
      var video = g('scanner-video');
      video.srcObject = stream;
      await video.play();
      if (g('camera-idle')) g('camera-idle').classList.add('hidden');
      video.classList.remove('hidden');
      if (g('camera-overlay')) g('camera-overlay').classList.remove('hidden');
      if (g('scan-hint')) g('scan-hint').classList.remove('hidden');
      var detector = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
      var loop = async function () {
        if (!state.scanning) return;
        try {
          var barcodes = await detector.detect(video);
          if (barcodes && barcodes.length > 0 && barcodes[0].rawValue) {
            await handleScannedCode(barcodes[0].rawValue);
            return;
          }
        } catch (e) {}
        if (state.scanning) requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
      return true;
    }

    async function nativeScan() {
      if (scanning) return;
      if (state.scanning && typeof window.stopCamera === 'function') { await window.stopCamera(); return; }
      scanning = true;
      if (g('cam-msg-box')) g('cam-msg-box').classList.add('hidden');
      try {
        if (CAM) { try { await CAM.requestPermissions({ permissions: ['camera'] }); } catch (e) {} }
        try {
          var started = await startInAppLiveCam();
          if (started) return;
        } catch (eCam) {}
        if (!BS) { showMsg('Camera nahi khul paya. Naam/Code ya Photo tab use karo.', true); return; }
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
        if (code) await handleScannedCode(code);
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
          promptLabelHeader: TL('Packet ki photo'),
          promptLabelPhoto: TL('Gallery se chuno'),
          promptLabelPicture: TL('Camera se lo'),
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

    async function takePhoto(append) {
      var st = g('photo-status');
      try {
        var ph = await takePhotoSafe();
        var imgPath = ph && (ph.path || ph.webPath);
        if (!imgPath) throw new Error('no path');
        if (st) { st.textContent = 'Packet padh raha hoon (offline)…'; st.classList.remove('hidden'); }
        if (!TR) throw new Error('TextRecognition plugin missing');
        var res = await TR.processImage({ path: imgPath });
        var newText = rowAlign(res);
        var pasteEl = g('paste-ingredients');
        var prevText = (append && pasteEl && pasteEl.value) ? pasteEl.value.trim() : '';
        var text = prevText ? (prevText + '\n' + newText) : newText;
        if (pasteEl) pasteEl.value = text;
        if (g('btn-photo-add')) g('btn-photo-add').classList.toggle('hidden', !text.trim());
        var raw = analyzeLabelText(text, {
          barcode: 'Photo OCR', name: 'Scanned Packet', brand: 'Offline OCR (ML Kit)', source: 'Photo Scan',
          claim: 'Phone par hi ML Kit OCR se padha gaya; rules local engine ne check kiye.'
        });
        if (!raw.ingredientsText && raw.sugarMissing && !raw.sodiumMg100 && !raw.calories100 && !raw.satFat100) {
          var isWrongSide = /\b(fssai|lic\.?\s*no|manufactured\s+by|mktd\.?\s*by|marketed\s+by|batch\s+no|mrp|customer\s+care|consumer\s+care|regd\.?\s*office|best\s+before|net\s*wt)\b/i.test(newText);
          if (st) {
            st.textContent = isWrongSide
              ? 'Ye side sirf address/FSSAI/barcode hai. Pack ke us hisse ki photo lo jahan "Ingredients" ya "Nutrition Information" likha ho.'
              : 'Photo se text nahi padh paya. Dobara saaf photo lo ya text paste karo.';
            st.classList.remove('hidden');
          }
          if (!append && pasteEl) { pasteEl.value = ''; if (g('btn-photo-add')) g('btn-photo-add').classList.add('hidden'); }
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
        var qs = encodeURIComponent(cleanName) + '&search_simple=1&action=process&json=1&page_size=6&fields=code,product_name,brands,nutriments,ingredients_text,ingredients_text_en,product_quantity,quantity';
        var resps = await Promise.allSettled([
          httpJson('https://in.openfoodfacts.org/cgi/search.pl?search_terms=' + qs, 3500),
          httpJson('https://world.openfoodfacts.org/cgi/search.pl?search_terms=' + qs, 3500)
        ]);
        var prods = [];
        for (var rIdx = 0; rIdx < resps.length; rIdx++) {
          if (resps[rIdx].status === 'fulfilled' && resps[rIdx].value && resps[rIdx].value.products) {
            prods = prods.concat(resps[rIdx].value.products);
          }
        }
        var bestIng = '', bestNut = null;
        for (var i = 0; i < prods.length; i++) {
          var pr = prods[i];
          if (!pr || pr.code === excludeCode) continue;
          var rawIng = pr.ingredients_text_en || pr.ingredients_text || '';
          var ing = typeof cleanIngredientsText === 'function' ? cleanIngredientsText(rawIng) : rawIng.trim();
          var nu = pr.nutriments || {};
          var s1 = nu.sugars_100g !== '' && nu.sugars_100g != null ? Number(nu.sugars_100g) : null;
          var s2 = nu.sugars_100ml !== '' && nu.sugars_100ml != null ? Number(nu.sugars_100ml) : null;
          var sug = Number.isFinite(s1) && s1 >= 0 && s1 <= 100 ? s1 : (Number.isFinite(s2) && s2 >= 0 && s2 <= 100 ? s2 : null);
          if (ing.length > 10 && sug != null) {
            return {
              ingredients: ing, sugar: sug,
              sodiumMg: nu.sodium_100g != null ? Math.round(Number(nu.sodium_100g) * 1000) : null,
              satFat: nu['saturated-fat_100g'] != null ? Number(nu['saturated-fat_100g']) : null,
              kcal: nu['energy-kcal_100g'] != null ? Number(nu['energy-kcal_100g']) : null,
              pack: 0, unit: '', sourceLabel: 'Similar pack se (Open Food Facts)'
            };
          }
          if (!bestIng && ing.length > 10) bestIng = ing;
          if (!bestNut && sug != null) {
            bestNut = {
              sugar: sug,
              sodiumMg: nu.sodium_100g != null ? Math.round(Number(nu.sodium_100g) * 1000) : null,
              satFat: nu['saturated-fat_100g'] != null ? Number(nu['saturated-fat_100g']) : null,
              kcal: nu['energy-kcal_100g'] != null ? Number(nu['energy-kcal_100g']) : null
            };
          }
        }
        if (bestIng || bestNut) {
          return {
            ingredients: bestIng,
            sugar: bestNut ? bestNut.sugar : null,
            sodiumMg: bestNut ? bestNut.sodiumMg : null,
            satFat: bestNut ? bestNut.satFat : null,
            kcal: bestNut ? bestNut.kcal : null,
            pack: 0, unit: '', sourceLabel: 'Similar pack se (Open Food Facts)'
          };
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

    var PREF = ['bigbasket', 'jiomart', 'blinkit', 'zepto', '1mg', 'pharmeasy', 'netmeds', 'healthkart', 'amazon.in', 'openfoodfacts', 'swiggy', 'flipkart', 'tatacliq', 'nykaa', 'nestle', 'britannia', 'parle', 'itcportal', 'dabur', 'mondelez', 'pepsico'];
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
      var html = await http('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), 4500);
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
      var topLinks = links.slice(0, 2);
      var pages = await Promise.allSettled(topLinks.map(function (lk) {
        return http(lk.url, 4000).then(function (page) { return { lk: lk, page: page }; });
      }));
      for (var i = 0; i < pages.length; i++) {
        if (pages[i].status !== 'fulfilled') continue;
        var page = pages[i].value.page, lk = pages[i].value.lk;
        var low = page.toLowerCase();
        var relevant = low.indexOf(barcode) >= 0 || (toks.length > 0 && toks.every(function (t) { return low.indexOf(t) >= 0; }));
        if (!relevant) continue;
        var structured = extractStructuredText(page);
        var cleanPage = page.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
        var p = parseLabelText((structured ? structured + '\n' : '') + cleanPage.slice(0, 350000), { web: true });
        p.title = cleanTitle(lk.title);
        p.sourceLabel = 'Web search se (verify karo)';
        if (p.ingredients) { best = p; break; }
        if (!best && p.sugar != null) best = p;
      }
      return best;
    }

    async function usdaLookup(name) {
      var cleanName = String(name || '').replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!cleanName || /^Product \d+/i.test(cleanName)) return null;
      try {
        var url = 'https://api.nal.usda.gov/fdc/v1/foods/search?api_key=DEMO_KEY&query=' + encodeURIComponent(cleanName) + '&dataType=Branded,Foundation,SR%20Legacy&pageSize=5';
        var data = await httpJson(url, 3500);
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
      var used = false;
      var cleanIng = typeof cleanIngredientsText === 'function' ? cleanIngredientsText(f.ingredients) : String(f.ingredients || '').trim();
      if (cleanIng && (!raw.ingredientsText || raw.ingMissing)) { raw.ingredientsText = cleanIng; raw.ingMissing = false; used = true; }
      if (raw.sugarMissing && f.sugar != null && Number.isFinite(Number(f.sugar)) && Number(f.sugar) >= 0 && Number(f.sugar) <= 100) { raw.sugarPer100 = Number(f.sugar); raw.sugarMissing = false; used = true; }
      if (!base.sodium100 && f.sodiumMg != null && Number.isFinite(Number(f.sodiumMg)) && Number(f.sodiumMg) >= 0 && Number(f.sodiumMg) <= 40000) { raw.sodiumMg100 = Number(f.sodiumMg); used = true; }
      if (!base.satFat100 && f.satFat != null && Number.isFinite(Number(f.satFat)) && Number(f.satFat) >= 0 && Number(f.satFat) <= 100) { raw.satFat100 = Number(f.satFat); used = true; }
      if (!base.calories100 && f.kcal != null && Number.isFinite(Number(f.kcal)) && Number(f.kcal) >= 0 && Number(f.kcal) <= 1000) { raw.calories100 = Number(f.kcal); used = true; }
      if (String(base.servingLabel).indexOf('Standard') === 0 && f.pack > 0) {
        raw.servingSize = f.pack; raw.unit = f.unit; raw.servingLabel = '1 Pack (' + f.pack + f.unit + ')';
        used = true;
      } else if (raw.isDailyPack && !raw.fullPackSize && f.pack >= 100) {
        raw.fullPackSize = f.pack;
        used = true;
      }
      if (!used) return base;
      raw.source = f.sourceLabel || 'Web search se (verify karo)';
      raw.claimVsReality = 'Open Food Facts mein poora data nahi tha; ' + raw.source + ' mila. Pack ke label se match karke dekho.';
      var ev = evaluateProduct(raw);
      saveToOfflineCache(ev);
      return ev;
    }

    async function enrich(base) {
      var prodName = base.name && !/^Product \d+/.test(base.name) ? base.name : '';
      var merged = base, changed = false;
      var tasks = [];
      if ((merged.ingMissing || merged.sugarMissing) && (merged.ingImageUrl || merged.nutriImageUrl)) {
        tasks.push(offImageOcr(merged));
      } else tasks.push(Promise.resolve(null));
      if ((merged.ingMissing || merged.sugarMissing) && prodName) {
        tasks.push(offNameLookup(prodName, merged.barcode));
      } else tasks.push(Promise.resolve(null));
      if (merged.ingMissing || merged.sugarMissing) {
        tasks.push(webLookup(merged.barcode, prodName));
      } else tasks.push(Promise.resolve(null));
      if ((merged.ingMissing || merged.sugarMissing) && prodName) {
        tasks.push(usdaLookup(prodName));
      } else tasks.push(Promise.resolve(null));
      var resList = await Promise.allSettled(tasks);
      for (var i = 0; i < resList.length; i++) {
        var r = resList[i].status === 'fulfilled' ? resList[i].value : null;
        if (!r) continue;
        if (!prodName && r.title) { prodName = r.title; merged = Object.assign({}, merged, { name: r.title }); }
        merged = mergeWeb(merged, r);
        changed = true;
      }
      if ((merged.ingMissing || merged.sugarMissing) && prodName) {
        var altName = String(prodName)
          .replace(/\b\d+(?:\.\d+)?\s*(?:g|gm|gms|kg|ml|l|ltr|litre|litres|pack|pcs|pc|units?)\b/gi, ' ')
          .replace(/\s+/g, ' ').trim();
        if (altName && altName.toLowerCase() !== prodName.toLowerCase()) {
          var fAlt = await offNameLookup(altName, merged.barcode);
          if (fAlt) { merged = mergeWeb(merged, fAlt); changed = true; }
        }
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
        try { await SH.share({ title: 'SAAF', text: text, files: [uri], dialogTitle: TL('SAAF share karo') }); return; } catch (e1) {
          if (/cancel/i.test(String((e1 && e1.message) || e1))) return;
        }
        try { await SH.share({ title: 'SAAF', text: text, url: uri, dialogTitle: TL('SAAF share karo') }); return; } catch (e2) {
          if (/cancel/i.test(String((e2 && e2.message) || e2))) return;
        }
      }
      if (SH) {
        try { await SH.share({ title: 'SAAF', text: text, dialogTitle: TL('SAAF share karo') }); return; } catch (e3) {
          if (/cancel/i.test(String((e3 && e3.message) || e3))) return;
          alert(TL('Share nahi ho paya: {0}').replace('{0}', String((e3 && e3.message) || e3)));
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

    // Non-blocking: openTruthSheet opens immediately and bgEnrich fills missing fields asynchronously.

    if (typeof window.openTruthSheet === 'function') {
      var origOpen = window.openTruthSheet;
      window.openTruthSheet = function (p) {
        origOpen(p);
        if (p && (p.ingMissing || p.sugarMissing) && /^\d{6,14}$/.test(String(p.barcode || ''))) bgEnrich(p);
      };
      async function bgEnrich(p) {
        var tag = g('verdict-source'), keep = tag ? tag.textContent : '';
        if (tag) tag.textContent = (typeof L === 'function' ? L('Web se dhundh raha hoon…') : 'Web searching…');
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
        var lastBackTs = 0;
        function showExitToast() {
          var t = g('saaf-exit-toast');
          if (!t) {
            t = document.createElement('div');
            t.id = 'saaf-exit-toast';
            t.style.cssText = 'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);background:rgba(24,33,28,.92);color:#fff;padding:10px 18px;border-radius:999px;font-size:13.5px;font-weight:600;z-index:9999;pointer-events:none;box-shadow:0 6px 20px rgba(0,0,0,.22);transition:opacity .2s';
            document.body.appendChild(t);
          }
          t.textContent = typeof L === 'function' ? L('Ek baar aur back dabao exit karne ke liye') : 'Press back again to exit';
          t.style.opacity = '1';
          clearTimeout(t._tm);
          t._tm = setTimeout(function () { t.style.opacity = '0'; }, 1800);
        }
        APP.addListener('backButton', function () {
          var open = ['upd-modal', 'info-modal', 'about-modal', 'details-modal', 'lang-modal', 'theme-modal'].map(g).find(function (m) { return m && !m.classList.contains('hidden'); });
          if (open) { open.classList.add('hidden'); return; }
          var camOv = g('camera-overlay');
          if (camOv && !camOv.classList.contains('hidden')) {
            var stopBtn = g('btn-stop-live-cam');
            if (stopBtn) stopBtn.click();
            else camOv.classList.add('hidden');
            return;
          }
          var ts = g('truth-sheet');
          if (ts && !ts.classList.contains('hidden')) {
            var fe = g('flag-explainer');
            if (fe && !fe.classList.contains('hidden')) { fe.classList.add('hidden'); return; }
            if (typeof backToHome === 'function') backToHome();
            return;
          }
          var sr = g('search-results');
          var inp = g('barcode-input');
          if (typeof state !== 'undefined' && state.activeTab === 'search' && ((sr && !sr.classList.contains('hidden') && sr.children.length > 0) || (inp && inp.value.trim()))) {
            if (typeof window.clearSearchUI === 'function') window.clearSearchUI();
            return;
          }
          if (typeof state !== 'undefined' && state.activeTab !== 'scan') {
            if (typeof switchTab === 'function') switchTab('scan');
            return;
          }
          var now = Date.now();
          if (now - lastBackTs < 2000) {
            APP.exitApp();
          } else {
            lastBackTs = now;
            showExitToast();
          }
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
