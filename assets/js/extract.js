/*
 * extract.js — استخراج حقول الفاتورة من النص المقروء (عربي + إنجليزي)
 * المخرجات: اسم المورد، الرقم الضريبي، رقم الفاتورة، التاريخ،
 *           المبلغ قبل الضريبة، قيمة الضريبة، الإجمالي — مع درجة ثقة لكل حقل.
 */
(function (root) {
  'use strict';

  /* ---------- تطبيع النص ---------- */

  const DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

  // للعرض: أرقام لاتينية، بدون تطويل أو تشكيل، فواصل موحدة
  function clean(s) {
    return s
      .replace(/[٠-٩۰-۹]/g, (c) => DIGITS[c])
      .replace(/٫/g, '.').replace(/٬/g, ',').replace(/،/g, ',')
      .replace(/[\u0640\u064B-\u0652\u0670\u200B-\u200F\u202A-\u202E]/g, '')
      .replace(/[ \t]+/g, ' ')
      .trim();
  }

  // للمطابقة: نفس الطول تماماً مثل clean (استبدال حرف بحرف)
  function fold(s) {
    return s.replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase();
  }

  /* ---------- الأرقام والمبالغ ---------- */

  const NUM_RE = /(?<![\d.,%])(\d{1,3}(?:,\d{3})+(?:\.\d{1,3})?|\d{1,3}(?:\.\d{3})+,\d{1,2}|\d+[.,]\d{1,3}|\d+)(?![\d])(\s*%)?/g;

  function parseAmount(tok) {
    let t = tok;
    const hasC = t.indexOf(',') >= 0, hasD = t.indexOf('.') >= 0;
    if (hasC && hasD) {
      if (t.lastIndexOf(',') > t.lastIndexOf('.')) t = t.replace(/\./g, '').replace(',', '.');
      else t = t.replace(/,/g, '');
    } else if (hasC) {
      t = /,\d{3}$/.test(t) && !/^\d+,\d{3}$/.test(t) ? t.replace(/,/g, '') : /,\d{1,2}$/.test(t) ? t.replace(',', '.') : t.replace(/,/g, '');
    }
    const v = parseFloat(t);
    return isFinite(v) ? v : null;
  }

  // المبالغ في سطر: نستبعد النسب المئوية والتواريخ والأرقام الطويلة (ضريبية/هواتف)
  function amountsIn(line) {
    const noDates = line.replace(DATE_ANY_RE, ' ');
    const out = [];
    let m; NUM_RE.lastIndex = 0;
    while ((m = NUM_RE.exec(noDates))) {
      if (m[2]) continue; // نسبة مئوية
      const raw = m[1];
      const digits = raw.replace(/\D/g, '');
      const hasDec = /[.,]\d{1,2}$/.test(raw) && !/^\d{1,3}(,\d{3})+$/.test(raw);
      if (!hasDec && digits.length > 7) continue;
      const v = parseAmount(raw);
      if (v === null) continue;
      out.push({ value: v, hasDec, raw });
    }
    return out;
  }

  function pickAmount(list) {
    if (!list.length) return null;
    const dec = list.filter((a) => a.hasDec);
    const pool = dec.length ? dec : list.filter((a) => a.value >= 1);
    if (!pool.length) return null;
    return pool.reduce((a, b) => (b.value > a.value ? b : a));
  }

  /* ---------- التواريخ ---------- */

  const MONTHS = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
    jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
    dec: 12, december: 12,
    'يناير': 1, 'فبراير': 2, 'مارس': 3, 'ابريل': 4, 'مايو': 5, 'يونيو': 6, 'يوليو': 7, 'اغسطس': 8,
    'سبتمبر': 9, 'اكتوبر': 10, 'نوفمبر': 11, 'ديسمبر': 12,
    'كانون الثاني': 1, 'شباط': 2, 'اذار': 3, 'نيسان': 4, 'ايار': 5, 'حزيران': 6, 'تموز': 7, 'اب': 8,
    'ايلول': 9, 'تشرين الاول': 10, 'تشرين الثاني': 11, 'كانون الاول': 12
  };
  const MONTH_NAMES = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
  const DATE_ANY_RE = new RegExp(
    '\\b\\d{4}\\s*[-/.]\\s*\\d{1,2}\\s*[-/.]\\s*\\d{1,2}\\b|\\b\\d{1,2}\\s*[-/.]\\s*\\d{1,2}\\s*[-/.]\\s*\\d{2,4}\\b|' +
    '\\b\\d{1,2}\\s+(?:' + MONTH_NAMES + ')\\.?,?\\s+\\d{4}\\b|(?:' + MONTH_NAMES + ')\\.?\\s+\\d{1,2},?\\s+\\d{4}', 'gi');

  const pad = (n) => (n < 10 ? '0' : '') + n;

  function parseDate(s) {
    let m;
    s = s.replace(/\s+/g, ' ');
    if ((m = /(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})/.exec(s))) return mkDate(+m[1], +m[2], +m[3]);
    if ((m = /(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{2,4})/.exec(s))) {
      let a = +m[1], b = +m[2], y = +m[3];
      if (y < 100) y += 2000;
      if (b > 12 && a <= 12) { const t = a; a = b; b = t; } // صيغة أمريكية شهر/يوم
      return mkDate(y, b, a);
    }
    const f = fold(s);
    if ((m = new RegExp('(\\d{1,2})\\s+(' + MONTH_NAMES + ')\\.?,?\\s+(\\d{4})', 'i').exec(f))) return mkDate(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
    if ((m = new RegExp('(' + MONTH_NAMES + ')\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})', 'i').exec(f))) return mkDate(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
    return null;
  }

  function mkDate(y, mo, d) {
    if (!mo || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const hijri = y >= 1350 && y <= 1500;
    if (!hijri && (y < 1990 || y > 2100)) return null;
    return { iso: y + '-' + pad(mo) + '-' + pad(d), hijri };
  }

  /* ---------- أنماط العناوين ---------- */

  const RX = {
    vatLabel: /(الرقم الضريبي|رقم ضريبي|الرقم الضريبيه|رقم التسجيل الضريبي|رقم تسجيل ضريبه|الرقم الضريبي للمورد|ضريبه القيمه المضافه رقم|vat\s*(?:reg(?:istration)?\.?\s*)?(?:no|number|#|id)|tax\s*(?:id|no|number|registration)|trn|tin\b)/i,
    buyerLabel: /(العميل|المشتري|الزبون|customer|buyer|client|bill\s*to|sold\s*to)/i,
    invLabel: /(رقم الفاتوره|فاتوره رقم|رقم فاتوره|رقم المستند|invoice\s*(?:no|number|num|#|id)|inv\.?\s*(?:no|#)|bill\s*(?:no|#)|receipt\s*(?:no|#)|رقم الايصال)/i,
    dateLabel: /(تاريخ الفاتوره|تاريخ الاصدار|تاريخ الإصدار|تاريخ الاصدار|تاريخ|invoice\s*date|issue\s*date|date\s*of\s*issue|date)/i,
    dueLabel: /(استحقاق|due|التوريد|supply|delivery|expiry|انتهاء)/i,
    supplierLabel: /(اسم المورد|المورد|اسم البائع|البائع|اسم الشركه|اسم المنشاه|supplier(?:\s*name)?|vendor(?:\s*name)?|seller(?:\s*name)?|sold\s*by|company\s*name)\s*[:：\-]?/i,
    subtotal: /((?:المجموع|الاجمالي|الإجمالي|المبلغ) قبل|قبل الضريبه|غير شامل|بدون ضريبه|المبلغ الخاضع|الخاضع للضريبه|الصافي|المجموع الفرعي|sub\s*-?\s*total|before\s*(?:vat|tax)|excl(?:uding|\.)?\s*(?:vat|tax)?|taxable\s*amount|net\s*amount|total\s*\(?excl)/i,
    totalIncl: /(شامل الضريبه|شامله الضريبه|مع الضريبه|incl(?:uding|\.)?\s*(?:vat|tax)|with\s*(?:vat|tax)|grand\s*total|amount\s*due|total\s*due|balance\s*due|المبلغ المستحق|الاجمالي المستحق|صافي المستحق|المجموع الكلي|الاجمالي الكلي|الاجمالي النهائي)/i,
    vatAmt: /(القيمه المضافه|ضريبه القيمه المضافه|قيمه الضريبه|مبلغ الضريبه|اجمالي الضريبه|الضريبه|vat\b|tax\b|total\s*vat|vat\s*amount|tax\s*amount)/i,
    totalAny: /(الاجمالي|الإجمالي|المجموع|الصافي المستحق|total|amount)/i,
    notTotal: /(خصم|discount|مدفوع|paid|المتبقي|الباقي|change|qty|كميه|quantity|unit\s*price|سعر الوحده|items?\b)/i,
    invTitle: /(tax\s*invoice|فاتوره [ضص]ريبيه|فاتوره مبسطه|simplified)/i,
    titleWords: /(فاتوره|invoice|ضريبيه|مبسطه|simplified|tax|receipt|ايصال|إيصال|صفحه|page|نسخه|copy|original|اصل)/i,
    contactWords: /(هاتف|جوال|تلفون|فاكس|tel|phone|mobile|fax|email|e-mail|@|www\.|http|ص\.?\s*ب|p\.?\s*o\.?\s*box|سجل تجاري|c\.?r\.?\b|الرقم|vat|عنوان|address|المملكه|kingdom|شارع|street|حي\b|district|الرياض|جده|الدمام|riyadh|jeddah|dammam)/i,
    companyWords: /(شركه|مؤسسه|مصنع|مجموعه|متجر|مطعم|مكتب|صيدليه|محل|للتجاره|التجاريه|المحدوده|co\.|company|ltd|llc|est\.?|trading|group|corp|inc\b|factory|store|restaurant)/i
  };

  // أخطاء القراءة الشائعة: ض↔ص، ت↔ن، خ↔ح، ف↔غ — نجعل الأنماط تتسامح معها
  Object.keys(RX).forEach((k) => {
    const src = RX[k].source
      .replace(/ضريب/g, '[ضص]ريب')
      .replace(/فاتوره/g, '[فغق]ا[تنث]وره')
      .replace(/تاريخ/g, '[تن]ار[يب][خحج]')
      .replace(/الاجمالي/g, 'الا[جح]مالي')
      .replace(/شامل/g, '[شس]امل');
    RX[k] = new RegExp(src, RX[k].flags);
  });

  /* ---------- الاستخراج ---------- */

  function extract(text) {
    const rawLines = String(text || '').split(/\r?\n/).map(clean).filter((l) => l.length);
    const lines = rawLines.map(fold);
    const res = {};

    /* الرقم الضريبي */
    const vats = [];
    lines.forEach((l, i) => {
      const joined = l.replace(/(\d)[\s-](?=\d)/g, '$1');
      const re = /(?<!\d)(\d{15})(?!\d)/g; let m;
      while ((m = re.exec(joined))) {
        const v = m[1];
        const ctx = l + ' ' + (lines[i - 1] || '');
        let score = 0;
        if (/^3\d{13}3$/.test(v)) score += 3; // صيغة الرقم الضريبي السعودي
        if (RX.vatLabel.test(l)) score += 3; else if (RX.vatLabel.test(lines[i - 1] || '')) score += 2;
        if (RX.buyerLabel.test(ctx)) score -= 2;
        vats.push({ v, score, i });
      }
    });
    if (vats.length) {
      vats.sort((a, b) => b.score - a.score || a.i - b.i);
      const b = vats[0];
      res.vatNumber = { value: b.v, confidence: b.score >= 5 ? 'high' : b.score >= 3 ? 'medium' : 'low', line: b.i };
    } else {
      // أرقام ضريبية بطول آخر بجوار عنوانها
      for (let i = 0; i < lines.length; i++) {
        if (!RX.vatLabel.test(lines[i])) continue;
        const joined = (lines[i] + ' ' + (lines[i + 1] || '')).replace(/(\d)[\s-](?=\d)/g, '$1');
        const m = /(?<!\d)(\d{9,14})(?!\d)/.exec(joined);
        if (m) { res.vatNumber = { value: m[1], confidence: 'low', line: i }; break; }
      }
    }

    /* رقم الفاتورة */
    const vatVal = res.vatNumber && res.vatNumber.value;
    const invToken = (s, label) => {
      const rest = s.replace(label, ' ').replace(DATE_ANY_RE, ' ');
      const toks = rest.split(/[\s:：|]+/).map((t) => t.replace(/^[#№.\-]+|[.,;\-]+$/g, '')).filter(Boolean);
      for (const t of toks) {
        if (!/\d/.test(t) || !/^[a-z0-9][a-z0-9\-\/_.]{0,30}$/i.test(t)) continue;
        if (t.replace(/\D/g, '') === vatVal) continue;
        if (/%$/.test(t)) continue;
        return t.toUpperCase();
      }
      return null;
    };
    for (let i = 0; i < lines.length && !res.invoiceNumber; i++) {
      const m = RX.invLabel.exec(lines[i]); if (!m) continue;
      const v = invToken(lines[i], m[0]) || (lines[i + 1] && !RX.invLabel.test(lines[i + 1]) ? invToken(lines[i + 1], '') : null);
      if (v) res.invoiceNumber = { value: v, confidence: 'high', line: i };
    }
    if (!res.invoiceNumber) {
      for (let i = 0; i < lines.length; i++) {
        const m = /\b((?:inv|in|si|tax|bill)[-\/#]?\s?\d[\w\-\/]{2,20})\b/i.exec(lines[i]);
        if (m) { res.invoiceNumber = { value: m[1].replace(/\s/g, '').toUpperCase(), confidence: 'low', line: i }; break; }
      }
    }

    /* التاريخ */
    const dates = [];
    lines.forEach((l, i) => {
      DATE_ANY_RE.lastIndex = 0; let m;
      while ((m = DATE_ANY_RE.exec(l))) {
        const p = parseDate(m[0]); if (!p) continue;
        let score = 0;
        const prev = lines[i - 1] || '';
        if (RX.dateLabel.test(l)) score += 3; else if (RX.dateLabel.test(prev)) score += 2;
        if (RX.dueLabel.test(l)) score -= 4;
        if (p.hijri) score -= 1;
        dates.push({ p, score, i });
      }
    });
    if (dates.length) {
      dates.sort((a, b) => b.score - a.score || a.i - b.i);
      const d = dates[0];
      res.date = { value: d.p.iso, hijri: d.p.hijri, confidence: d.score >= 3 ? 'high' : d.score >= 0 ? 'medium' : 'low', line: d.i };
    }

    /* المبالغ */
    const found = { subtotal: [], vatAmount: [], totalIncl: [], total: [] };
    lines.forEach((l, i) => {
      let kind = null;
      if (RX.invTitle.test(l) && !amountsIn(l).some((x) => x.hasDec)) return;
      if (RX.subtotal.test(l) && !RX.totalIncl.test(l.replace(/غير شامل/g, ''))) kind = 'subtotal';
      else if (RX.totalIncl.test(l)) kind = 'totalIncl';
      else if (RX.vatAmt.test(l) && !RX.vatLabel.test(l) && !RX.totalAny.test(l.replace(/اجمالي الضريبه|total\s*vat/g, ''))) kind = 'vatAmount';
      else if (RX.totalAny.test(l) && !RX.notTotal.test(l)) kind = 'total';
      if (!kind) return;
      let a = pickAmount(amountsIn(l));
      if (!a && lines[i + 1] && !/[a-z\u0621-\u064a]{3,}/i.test(lines[i + 1].replace(/sar|sr|ر\.?س|ريال|aed|usd|egp/gi, ''))) {
        const nx = amountsIn(lines[i + 1]).filter((x) => x.hasDec);
        a = pickAmount(nx);
      }
      if (a) found[kind].push({ value: a.value, i });
    });

    const best = (arr, mode) => (arr.length ? arr.reduce((a, b) => (mode === 'max' ? (b.value > a.value ? b : a) : (b.i > a.i ? b : a))) : null);
    let sub = best(found.subtotal, 'last');
    let vat = best(found.vatAmount, 'max');
    let tot = best(found.totalIncl, 'max') || best(found.total, 'max');
    const totLabeledIncl = !!best(found.totalIncl, 'max');

    if (tot) res.total = { value: tot.value, confidence: totLabeledIncl ? 'high' : 'medium', line: tot.i };
    if (sub) res.subtotal = { value: sub.value, confidence: 'high', line: sub.i };
    if (vat) res.vatAmount = { value: vat.value, confidence: 'medium', line: vat.i };

    // تصحيح: إذا الإجمالي العام أصغر من المبلغ قبل الضريبة فهو غالباً مجموع فرعي
    if (res.total && res.subtotal && res.total.value < res.subtotal.value) {
      const all = found.total.concat(found.totalIncl).filter((x) => x.value >= res.subtotal.value);
      if (all.length) res.total = { value: best(all, 'max').value, confidence: 'medium', line: best(all, 'max').i };
    }

    // لا يوجد إجمالي معنون: أكبر مبلغ عشري في الفاتورة
    if (!res.total) {
      const all = []; lines.forEach((l, i) => amountsIn(l).forEach((a) => a.hasDec && all.push({ value: a.value, i })));
      if (all.length) { const b = best(all, 'max'); res.total = { value: b.value, confidence: 'low', line: b.i }; }
    }

    /* التحقق الحسابي: المبلغ قبل الضريبة + الضريبة = الإجمالي */
    const near = (a, b) => Math.abs(a - b) <= Math.max(0.05, b * 0.002);
    const check = { status: 'unknown', note: '' };
    const S = res.subtotal && res.subtotal.value, V = res.vatAmount && res.vatAmount.value, T = res.total && res.total.value;
    if (S != null && V != null && T != null) {
      if (near(S + V, T)) {
        check.status = 'ok'; check.note = 'المبلغ قبل الضريبة + الضريبة = الإجمالي';
        res.subtotal.confidence = res.vatAmount.confidence = res.total.confidence = 'high';
      } else { check.status = 'mismatch'; check.note = 'المبلغ قبل الضريبة + الضريبة لا يساوي الإجمالي، راجع المبالغ'; }
    } else if (S != null && T != null && T >= S) {
      res.vatAmount = { value: round2(T - S), confidence: 'medium', derived: true };
      check.status = 'derived'; check.note = 'قيمة الضريبة محسوبة من الفرق';
    } else if (V != null && T != null && T > V) {
      res.subtotal = { value: round2(T - V), confidence: 'medium', derived: true };
      check.status = 'derived'; check.note = 'المبلغ قبل الضريبة محسوب من الفرق';
    } else if (S != null && V != null) {
      res.total = { value: round2(S + V), confidence: 'medium', derived: true };
      check.status = 'derived'; check.note = 'الإجمالي محسوب من المجموع';
    }
    if (res.subtotal && res.vatAmount && res.subtotal.value > 0) {
      check.rate = Math.round((res.vatAmount.value / res.subtotal.value) * 1000) / 10;
    }
    res.check = check;

    /* اسم المورد */
    for (let i = 0; i < Math.min(lines.length, 25) && !res.supplier; i++) {
      const m = RX.supplierLabel.exec(lines[i]);
      if (!m || RX.buyerLabel.test(lines[i].slice(0, m.index)) || RX.vatLabel.test(lines[i]) || RX.invLabel.test(lines[i])) continue;
      const after = rawLines[i].slice(m.index + m[0].length).replace(/^[\s:：\-|]+/, '').trim();
      const before = rawLines[i].slice(0, m.index).replace(/[\s:：\-|]+$/, '').trim();
      let v = letters(after) >= 3 ? after : letters(before) >= 3 && !RX.vatLabel.test(fold(before)) ? before : '';
      if (!v && rawLines[i + 1] && letters(rawLines[i + 1]) >= 3) v = rawLines[i + 1];
      if (v) res.supplier = { value: tidyName(v), confidence: 'high', line: i };
    }
    if (!res.supplier) {
      let bestL = null;
      for (let i = 0; i < Math.min(lines.length, 8); i++) {
        const l = lines[i];
        if (letters(rawLines[i]) < 3) continue;
        let score = 6 - i;
        if (RX.companyWords.test(l)) score += 6;
        if (RX.titleWords.test(l) && !RX.companyWords.test(l)) score -= 8;
        if (RX.contactWords.test(l)) score -= 6;
        if ((l.match(/\d/g) || []).length > l.length * 0.3) score -= 5;
        if (!bestL || score > bestL.score) bestL = { score, i };
      }
      if (bestL && bestL.score > -2) {
        res.supplier = { value: tidyName(rawLines[bestL.i]), confidence: bestL.score >= 8 ? 'medium' : 'low', line: bestL.i };
      }
    }

    res.lines = rawLines;
    return res;
  }

  function letters(s) { return (String(s).match(/[A-Za-z\u0621-\u064A]/g) || []).length; }
  function tidyName(s) { return s.replace(/[|_*~=<>{}\[\]]+/g, ' ').replace(/\s{2,}/g, ' ').replace(/^[\s:\-.,|]+|[\s:\-,|]+$/g, '').slice(0, 90); }
  function round2(v) { return Math.round(v * 100) / 100; }

  const FIELDS = [
    { key: 'supplier', label: 'اسم المورد', type: 'text' },
    { key: 'vatNumber', label: 'الرقم الضريبي', type: 'text' },
    { key: 'invoiceNumber', label: 'رقم الفاتورة', type: 'text' },
    { key: 'date', label: 'التاريخ', type: 'text' },
    { key: 'subtotal', label: 'المبلغ قبل الضريبة', type: 'amount' },
    { key: 'vatAmount', label: 'قيمة الضريبة', type: 'amount' },
    { key: 'total', label: 'الإجمالي', type: 'amount' }
  ];

  const api = { extract, clean, fold, parseAmount, parseDate, amountsIn, FIELDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.InvoiceExtract = api;
})(typeof self !== 'undefined' ? self : this);
