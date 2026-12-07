/*
 * app.js — يربط المراحل: الاستلام ← فحص الجودة ← التحسين ← القراءة الضوئية ← الاستخراج
 */
{
  'use strict';

  const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  const PDF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  const PDF_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const STEPS = ['load', 'quality', 'enhance', 'ocr', 'extract'];
  const VERDICT = { clear: 'واضحة', fair: 'متوسطة', poor: 'رديئة' };
  const CONF = { high: 'مؤكد', medium: 'متوسط', low: 'غير مؤكد', none: 'لم يُعثر عليه', edit: 'معدّل يدوياً' };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tick = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  const fmtAmt = (v) => (v == null || v === '' || isNaN(v) ? '' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

  const items = [];
  let current = null, queue = Promise.resolve(), seq = 0;
  let worker = null, workerLang = null, ocrHook = null;
  const scripts = {};

  /* ---------- أدوات الواجهة ---------- */

  function status(msg, err) { const s = $('status'); s.textContent = msg; s.classList.toggle('err', !!err); }
  function progress(p) { $('bar').style.width = Math.round(Math.max(0, Math.min(1, p)) * 100) + '%'; }
  function stepper(active, skipped) {
    const ai = STEPS.indexOf(active);
    document.querySelectorAll('#steps li').forEach((li) => {
      const i = STEPS.indexOf(li.dataset.s);
      li.classList.toggle('on', i === ai);
      li.classList.toggle('done', i < ai || active === 'finished');
      li.classList.toggle('skip', !!(skipped && skipped.indexOf(li.dataset.s) >= 0));
    });
  }

  function loadScript(src) {
    if (!scripts[src]) {
      scripts[src] = new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = src; s.onload = res;
        s.onerror = () => { delete scripts[src]; rej(new Error('تعذر تحميل مكتبة خارجية. تحقق من الاتصال بالإنترنت.')); };
        document.head.appendChild(s);
      });
    }
    return scripts[src];
  }

  /* ---------- الاستلام ---------- */

  async function fileToCanvas(file) {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (isPdf) {
      await loadScript(PDF_URL);
      const lib = window.pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = PDF_WORKER;
      const pdf = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
      const page = await pdf.getPage(1);
      const v1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: Math.min(4, 2200 / v1.width) });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: x, viewport: vp }).promise;
      return { canvas: c, pages: pdf.numPages };
    }
    if (/hei[cf]$/i.test(file.name) || /heic|heif/i.test(file.type)) throw new Error('صيغة HEIC غير مدعومة في المتصفح. حوّل الصورة إلى JPG أولاً.');
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (e) {
      src = await new Promise((res, rej) => {
        const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('تعذر فتح الصورة.'));
        im.src = URL.createObjectURL(file);
      });
    }
    const w0 = src.width, h0 = src.height, f = w0 > 3000 ? 2600 / w0 : 1;
    const c = document.createElement('canvas');
    c.width = Math.round(w0 * f); c.height = Math.round(h0 * f);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height);
    return { canvas: c, pages: 1 };
  }

  function grayToCanvas(g) {
    const c = document.createElement('canvas'); c.width = g.w; c.height = g.h;
    c.getContext('2d').putImageData(new ImageData(Imaging.toRGBA(g), g.w, g.h), 0, 0);
    return c;
  }

  function canvasGray(c) {
    return Imaging.fromImageData(c.getContext('2d').getImageData(0, 0, c.width, c.height));
  }

  /* ---------- القراءة الضوئية ---------- */

  async function getWorker(lang) {
    await loadScript(TESS_URL);
    if (worker && workerLang === lang) return worker;
    if (worker) { try { await worker.terminate(); } catch (e) { /* تجاهل */ } worker = null; }
    worker = await Tesseract.createWorker(lang, 1, { logger: (m) => ocrHook && ocrHook(m) });
    await worker.setParameters({ preserve_interword_spaces: '1' });
    workerLang = lang;
    return worker;
  }

  async function ocr(canvas, lang) {
    const w = await getWorker(lang);
    const { data } = await w.recognize(canvas);
    return { text: data.text || '', conf: Math.round(data.confidence || 0) };
  }

  /* ---------- المعالجة الكاملة لفاتورة ---------- */

  async function processItem(item) {
    const mode = $('mode').value, lang = $('lang').value;
    item.status = 'busy'; renderRows(); select(item);
    $('scan').hidden = false;
    try {
      stepper('load'); progress(0.03); status('جاري فتح «' + item.name + '»...');
      if (!item.original) {
        const r = await fileToCanvas(item.file);
        item.original = r.canvas; item.pages = r.pages;
      }
      showCanvas('cvBefore', item.original); showCanvas('cvAfter', item.original); tab('after');

      // فحص الجودة
      stepper('quality'); progress(0.1); status('جاري فحص جودة الفاتورة...'); await tick();
      const gray = canvasGray(item.original);
      item.before = Imaging.assess(gray, item.original.width);
      item.after = null; item.steps = []; item.enhanced = null;
      renderQuality(item);

      // التحسين عند الحاجة
      const doEnhance = mode === 'always' || (mode === 'auto' && item.before.needsEnhancement);
      if (doEnhance) {
        stepper('enhance'); progress(0.2);
        const what = item.before.checks.filter((c) => !c.ok).map((c) => c.issue).join('، ');
        status((what ? 'المشاكل: ' + what + '. ' : '') + 'جاري التحسين...'); await tick();
        const r = Imaging.enhance(gray, item.before, { force: mode === 'always' });
        item.steps = r.steps;
        item.enhanced = grayToCanvas(r.image);
        item.after = Imaging.assess(r.image, r.image.w);
        showCanvas('cvAfter', item.enhanced);
        renderQuality(item);
      }

      // القراءة
      const skipped = doEnhance ? [] : ['enhance'];
      stepper('ocr', skipped); progress(0.3);
      const pass = (label, base, span) => (m) => {
        if (m.status === 'recognizing text') { progress(base + m.progress * span); status(label + ' ' + Math.round(m.progress * 100) + '%'); }
        else if (/load|init/i.test(m.status)) status('تجهيز محرك القراءة وتحميل بيانات اللغة (أول مرة فقط)...');
      };
      ocrHook = pass('جاري قراءة النص...', 0.3, item.enhanced ? 0.5 : 0.55);
      let best = await ocr(item.enhanced || item.original, lang);
      best.source = item.enhanced ? 'enhanced' : 'original';

      // شبكة أمان: إذا كانت القراءة ضعيفة نجرب النسخة الأخرى ونأخذ الأفضل
      if (best.conf < 60) {
        let alt = null, altCanvas = null;
        if (item.enhanced) altCanvas = item.original;
        else if (mode !== 'never') {
          const r = Imaging.enhance(gray, item.before, { force: true });
          altCanvas = grayToCanvas(r.image);
          alt = { steps: r.steps, img: r.image };
        }
        if (altCanvas) {
          ocrHook = pass('القراءة ضعيفة، جاري تجربة نسخة بديلة...', 0.8, 0.12);
          const r2 = await ocr(altCanvas, lang);
          if (r2.conf > best.conf + 3) {
            if (alt) {
              item.enhanced = altCanvas; item.steps = alt.steps; item.after = Imaging.assess(alt.img, alt.img.w);
              showCanvas('cvAfter', altCanvas); r2.source = 'enhanced'; stepper('ocr', []);
            } else r2.source = 'original';
            best = r2;
          }
        }
      }
      ocrHook = null;
      item.ocr = best;

      // الاستخراج
      stepper('extract', item.enhanced ? [] : ['enhance']); progress(0.95); await tick();
      item.fields = InvoiceExtract.extract(best.text);
      item.edits = {};
      item.status = 'done';
      stepper('finished', item.enhanced ? [] : ['enhance']); progress(1);
      const found = InvoiceExtract.FIELDS.filter((f) => item.fields[f.key]).length;
      status('تمت معالجة «' + item.name + '»: استُخرج ' + found + ' من ' + InvoiceExtract.FIELDS.length + ' حقول.' + (item.pages > 1 ? ' (قُرئت الصفحة الأولى من ' + item.pages + ')' : ''));
    } catch (e) {
      console.error(e);
      item.status = 'error'; item.error = e.message || String(e);
      status('تعذرت معالجة «' + item.name + '»: ' + item.error, true);
    } finally {
      $('scan').hidden = true; ocrHook = null;
      if (current === item) renderItem(item);
      renderRows();
    }
  }

  function enqueue(item) {
    items.push(item);
    $('results').hidden = false;
    renderRows();
    queue = queue.then(() => processItem(item));
  }

  function handleFiles(list) {
    const files = Array.from(list || []).filter((f) => /^image\//.test(f.type) || /\.(pdf|png|jpe?g|webp|bmp|gif|tiff?)$/i.test(f.name) || f.type === 'application/pdf');
    if (!files.length) { status('لم يتم التعرف على الملف. ارفع صورة أو PDF.', true); return; }
    files.forEach((f) => enqueue({ id: ++seq, name: f.name, file: f, status: 'wait', edits: {} }));
  }

  /* ---------- العرض ---------- */

  function showCanvas(id, src) {
    const c = $(id), f = Math.min(1, 1400 / src.width);
    c.width = Math.round(src.width * f); c.height = Math.round(src.height * f);
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height);
  }

  function tab(which) {
    const after = which === 'after';
    $('tabAfter').setAttribute('aria-selected', after); $('tabBefore').setAttribute('aria-selected', !after);
    $('cvAfter').hidden = !after; $('cvBefore').hidden = after;
    const it = current;
    $('cap').textContent = !it ? '' : after
      ? (it.enhanced ? 'النسخة المحسّنة التي قُرئت منها البيانات' + (it.ocr && it.ocr.source === 'original' ? ' (لكن القراءة من الأصلية كانت أدق)' : '') : 'لم تحتج الفاتورة إلى تحسين، تُعرض كما هي')
      : 'الفاتورة كما رُفعت' + (it.original ? ' — ' + it.original.width + '×' + it.original.height + 'px' : '');
  }

  function select(item) {
    current = item;
    $('panel').hidden = false;
    renderItem(item);
    renderRows();
  }

  function renderItem(item) {
    if (item.original) {
      showCanvas('cvBefore', item.original);
      showCanvas('cvAfter', item.enhanced || item.original);
    }
    tab(item.enhanced ? 'after' : 'before');
    renderQuality(item);
    renderFields(item);
  }

  function renderQuality(item) {
    const b = item.before, a = item.after;
    if (!b) { $('scores').innerHTML = ''; $('verdict').textContent = ''; $('fixes').innerHTML = ''; return; }
    const fin = a || b;
    const v = $('verdict');
    v.className = 'verdict v-' + fin.verdict;
    v.textContent = a ? VERDICT[b.verdict] + ' ← ' + VERDICT[a.verdict] : VERDICT[b.verdict];

    let html = '<div class="overall"><strong>' + (a ? a.overall : b.overall) + '</strong><span>' +
      (a ? 'من 100 بعد التحسين (كانت ' + b.overall + ')' : 'من 100') + '</span></div>';
    html += b.checks.map((c) => {
      const ac = a && a.checks.find((x) => x.key === c.key);
      const bars = ac
        ? '<span class="b" style="--w:' + c.score + '%"></span><span class="a" style="--w:' + ac.score + '%"></span>'
        : '<span class="a" style="--w:' + c.score + '%"></span>';
      const val = ac ? c.score + ' → <b>' + ac.score + '</b>' : '<b>' + c.score + '</b>';
      return '<div class="sc" title="' + esc(c.label + ': ' + c.value) + '"><span class="nm' + (c.ok ? '' : ' bad') + '">' + esc(c.label) +
        '</span><div class="meter">' + bars + '</div><span class="val">' + val + '</span></div>';
    }).join('');
    $('scores').innerHTML = html;
    document.querySelector('.legend').hidden = !a;

    const issues = b.checks.filter((c) => !c.ok).map((c) => c.issue);
    let fx = issues.length ? '<li class="issue">المشاكل المكتشفة: ' + esc(issues.join('، ')) + '</li>' : '';
    if (item.steps && item.steps.length) fx += item.steps.map((s) => '<li>' + esc(s.text) + '</li>').join('');
    else if (item.status !== 'busy' || item.ocr) {
      fx += '<li class="none">' + ($('mode').value === 'never' && issues.length ? 'التحسين معطّل من الإعدادات' : issues.length ? '' : 'الفاتورة واضحة ولم تحتج إلى تحسين، قُرئت مباشرة') + '</li>';
    }
    $('fixes').innerHTML = fx.replace('<li class="none"></li>', '');
  }

  function val(item, key) {
    if (item.edits && key in item.edits) return item.edits[key];
    const f = item.fields && item.fields[key];
    return f ? f.value : '';
  }

  function renderFields(item) {
    const form = $('fields');
    const oc = $('ocrconf');
    if (!item.fields) {
      form.innerHTML = item.status === 'error' ? '<p class="status err">' + esc(item.error) + '</p>' : '<p class="status">ستظهر البيانات هنا بعد القراءة.</p>';
      $('check').textContent = ''; $('raw').textContent = ''; oc.textContent = ''; oc.hidden = true;
      return;
    }
    oc.hidden = false;
    oc.textContent = 'ثقة القراءة ' + item.ocr.conf + '%';
    form.innerHTML = InvoiceExtract.FIELDS.map((f) => {
      const fd = item.fields[f.key];
      const edited = item.edits && f.key in item.edits;
      let v = val(item, f.key);
      if (f.type === 'amount' && !edited) v = fmtAmt(v);
      const conf = edited ? 'edit' : fd ? fd.confidence : 'none';
      let badge = CONF[conf];
      if (!edited && fd && fd.derived) badge = 'محسوب';
      if (!edited && fd && fd.hijri) badge += ' · هجري';
      return '<div class="f' + (v === '' ? ' empty' : '') + '"><label for="f_' + f.key + '">' + esc(f.label) + '</label>' +
        '<input id="f_' + f.key + '" data-k="' + f.key + '"' + (f.type === 'amount' ? ' class="num" inputmode="decimal"' : '') +
        ' value="' + esc(v) + '" placeholder="—"><span class="cf cf-' + conf + '">' + esc(badge) + '</span></div>';
    }).join('');

    const ck = item.fields.check, el = $('check');
    el.className = 'check ' + ck.status;
    let t = ck.status === 'unknown' ? 'تعذر التحقق الحسابي من المبالغ، راجعها يدوياً.' : ck.note;
    if (ck.rate != null) t += ' · نسبة الضريبة ' + ck.rate + '%';
    el.textContent = t;
    $('raw').textContent = item.ocr.text.trim() || '(لم يُقرأ أي نص)';
  }

  function numOf(item, key) {
    const v = val(item, key);
    if (v === '' || v == null) return '';
    const n = typeof v === 'number' ? v : InvoiceExtract.parseAmount(String(v).replace(/[^\d.,]/g, ''));
    return n == null ? '' : n;
  }

  function renderRows() {
    $('rows').innerHTML = items.map((it) => {
      const sel = it === current ? ' class="sel"' : '';
      if (it.status === 'wait' || it.status === 'busy') {
        return '<tr data-id="' + it.id + '"' + sel + '><td>' + esc(it.name) + '</td><td colspan="8"><span class="busy">' + (it.status === 'busy' ? 'جاري المعالجة...' : 'في الانتظار') + '</span></td></tr>';
      }
      if (it.status === 'error') {
        return '<tr data-id="' + it.id + '"' + sel + '><td>' + esc(it.name) + '</td><td colspan="8"><span class="err">' + esc(it.error) + '</span></td></tr>';
      }
      const q = it.after ? it.before.overall + ' → ' + it.after.overall : it.before.overall;
      return '<tr data-id="' + it.id + '"' + sel + '><td>' + esc(it.name) + '</td><td><span class="q">' + q + '</span></td>' +
        '<td>' + esc(val(it, 'supplier')) + '</td><td>' + esc(val(it, 'vatNumber')) + '</td><td>' + esc(val(it, 'invoiceNumber')) + '</td>' +
        '<td>' + esc(val(it, 'date')) + '</td><td class="n">' + esc(fmtAmt(numOf(it, 'subtotal'))) + '</td>' +
        '<td class="n">' + esc(fmtAmt(numOf(it, 'vatAmount'))) + '</td><td class="n">' + esc(fmtAmt(numOf(it, 'total'))) + '</td></tr>';
    }).join('');
  }

  /* ---------- التصدير ---------- */

  function records() {
    return items.filter((it) => it.status === 'done').map((it) => ({
      file: it.name,
      supplier: val(it, 'supplier'),
      vatNumber: val(it, 'vatNumber'),
      invoiceNumber: val(it, 'invoiceNumber'),
      date: val(it, 'date'),
      subtotal: numOf(it, 'subtotal'),
      vatAmount: numOf(it, 'vatAmount'),
      total: numOf(it, 'total'),
      qualityBefore: it.before.overall,
      qualityAfter: it.after ? it.after.overall : it.before.overall,
      enhanced: !!it.enhanced,
      ocrConfidence: it.ocr.conf
    }));
  }
  const HEAD = ['الملف', 'اسم المورد', 'الرقم الضريبي', 'رقم الفاتورة', 'التاريخ', 'المبلغ قبل الضريبة', 'قيمة الضريبة', 'الإجمالي', 'الجودة قبل', 'الجودة بعد', 'تم التحسين', 'ثقة القراءة'];
  const rowOf = (r) => [r.file, r.supplier, r.vatNumber, r.invoiceNumber, r.date, r.subtotal, r.vatAmount, r.total, r.qualityBefore, r.qualityAfter, r.enhanced ? 'نعم' : 'لا', r.ocrConfidence];

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  function stamp() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

  function needData() { const r = records(); if (!r.length) status('لا توجد فواتير مكتملة للتصدير بعد.', true); return r; }

  /* ---------- الأحداث ---------- */

  const drop = $('drop'), input = $('file');
  input.addEventListener('change', () => { handleFiles(input.files); input.value = ''; });
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => handleFiles(e.dataTransfer.files));
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => { if (!drop.contains(e.target)) { e.preventDefault(); handleFiles(e.dataTransfer.files); } });
  window.addEventListener('paste', (e) => { const f = Array.from(e.clipboardData ? e.clipboardData.files : []); if (f.length) handleFiles(f); });

  $('demo').addEventListener('click', async () => {
    try { await document.fonts.load('700 40px "IBM Plex Sans Arabic"'); } catch (e) { /* خط بديل */ }
    const c = SampleInvoice.degraded();
    enqueue({ id: ++seq, name: 'فاتورة-تجريبية-رديئة.png', original: c, pages: 1, status: 'wait', edits: {}, sample: true });
  });

  $('tabBefore').addEventListener('click', () => tab('before'));
  $('tabAfter').addEventListener('click', () => tab('after'));

  $('fields').addEventListener('input', (e) => {
    const k = e.target.dataset.k; if (!k || !current) return;
    current.edits[k] = e.target.value;
    const b = e.target.parentElement.querySelector('.cf');
    b.className = 'cf cf-edit'; b.textContent = CONF.edit;
    e.target.parentElement.classList.toggle('empty', e.target.value === '');
    renderRows();
  });
  $('fields').addEventListener('submit', (e) => e.preventDefault());

  $('rows').addEventListener('click', (e) => {
    const tr = e.target.closest('tr'); if (!tr) return;
    const it = items.find((x) => x.id === +tr.dataset.id);
    if (it && it.status !== 'wait') select(it);
  });

  $('csv').addEventListener('click', () => {
    const r = needData(); if (!r.length) return;
    const q = (v) => '"' + String(v).replace(/"/g, '""') + '"';
    const csv = [HEAD].concat(r.map(rowOf)).map((row) => row.map(q).join(',')).join('\r\n');
    download('invoices-' + stamp() + '.csv', '﻿' + csv, 'text/csv;charset=utf-8');
  });
  $('json').addEventListener('click', () => {
    const r = needData(); if (!r.length) return;
    download('invoices-' + stamp() + '.json', JSON.stringify(r, null, 2), 'application/json');
  });
  $('copy').addEventListener('click', async () => {
    const r = needData(); if (!r.length) return;
    const tsv = [HEAD].concat(r.map(rowOf)).map((row) => row.join('\t')).join('\n');
    try { await navigator.clipboard.writeText(tsv); status('نُسخت البيانات، الصقها في Excel أو Google Sheets.'); }
    catch (e) { status('تعذر النسخ إلى الحافظة في هذا المتصفح.', true); }
  });
  $('clear').addEventListener('click', () => {
    if (items.some((i) => i.status === 'busy' || i.status === 'wait')) { status('انتظر حتى تنتهي المعالجة الجارية.', true); return; }
    items.length = 0; current = null;
    $('panel').hidden = true; $('results').hidden = true;
    stepper(null); progress(0); status('ارفع فاتورة للبدء.');
  });
}
