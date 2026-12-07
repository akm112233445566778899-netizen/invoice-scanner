/*
 * imaging.js — فحص جودة صورة الفاتورة وتحسينها
 * يعمل على صورة رمادية بسيطة: { w, h, d: Float32Array } بقيم 0..255
 * لا يعتمد على أي مكتبة خارجية، ويعمل في المتصفح و Node (للاختبارات).
 */
(function (root) {
  'use strict';

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerpScore = (v, bad, good) => Math.round(clamp((v - bad) / (good - bad), 0, 1) * 100);

  /* ---------- تحويلات أساسية ---------- */

  function fromImageData(img) {
    const { width: w, height: h, data } = img;
    const d = new Float32Array(w * h);
    for (let i = 0, j = 0; i < d.length; i++, j += 4) {
      const a = data[j + 3] / 255;
      d[i] = (0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]) * a + 255 * (1 - a);
    }
    return { w, h, d };
  }

  function toRGBA(g) {
    const out = new Uint8ClampedArray(g.w * g.h * 4);
    for (let i = 0, j = 0; i < g.d.length; i++, j += 4) {
      const v = g.d[i];
      out[j] = out[j + 1] = out[j + 2] = v;
      out[j + 3] = 255;
    }
    return out;
  }

  function clone(g) { return { w: g.w, h: g.h, d: new Float32Array(g.d) }; }

  // تصغير بمتوسط المساحة (2×2) — يمنع التشوه عند التصغير الكبير
  function halve(g) {
    const w = g.w >> 1, h = g.h >> 1, d = new Float32Array(w * h), s = g.d, W = g.w;
    for (let y = 0; y < h; y++) {
      const r0 = 2 * y * W, r1 = r0 + W;
      for (let x = 0; x < w; x++) {
        const x2 = 2 * x;
        d[y * w + x] = (s[r0 + x2] + s[r0 + x2 + 1] + s[r1 + x2] + s[r1 + x2 + 1]) * 0.25;
      }
    }
    return { w, h, d };
  }

  function resizeBilinear(g, nw, nh) {
    const d = new Float32Array(nw * nh), s = g.d, W = g.w, H = g.h;
    const sx = W / nw, sy = H / nh;
    for (let y = 0; y < nh; y++) {
      let fy = (y + 0.5) * sy - 0.5; if (fy < 0) fy = 0;
      const y0 = Math.min(H - 1, fy | 0), y1 = Math.min(H - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < nw; x++) {
        let fx = (x + 0.5) * sx - 0.5; if (fx < 0) fx = 0;
        const x0 = Math.min(W - 1, fx | 0), x1 = Math.min(W - 1, x0 + 1), tx = fx - x0;
        const a = s[y0 * W + x0] + (s[y0 * W + x1] - s[y0 * W + x0]) * tx;
        const b = s[y1 * W + x0] + (s[y1 * W + x1] - s[y1 * W + x0]) * tx;
        d[y * nw + x] = a + (b - a) * ty;
      }
    }
    return { w: nw, h: nh, d };
  }

  function resizeToWidth(g, tw) {
    let cur = g;
    while (cur.w >= tw * 2 && cur.h >= 4) cur = halve(cur);
    if (cur.w === tw) return cur === g ? clone(g) : cur;
    return resizeBilinear(cur, tw, Math.max(1, Math.round(cur.h * tw / cur.w)));
  }

  /* ---------- إحصاءات ---------- */

  function histogram(g) {
    const h = new Uint32Array(256);
    for (let i = 0; i < g.d.length; i++) h[clamp(g.d[i] | 0, 0, 255)]++;
    return h;
  }

  function percentile(hist, p) {
    let total = 0; for (let i = 0; i < 256; i++) total += hist[i];
    const target = total * p; let acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= target) return i; }
    return 255;
  }

  // عتبة Otsu + متوسط فئتي الحبر والورق
  function otsu(hist) {
    let total = 0, sum = 0;
    for (let i = 0; i < 256; i++) { total += hist[i]; sum += i * hist[i]; }
    let sumB = 0, wB = 0, best = 0, t = 127;
    for (let i = 0; i < 256; i++) {
      wB += hist[i]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sumB += i * hist[i];
      const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; t = i; }
    }
    let n0 = 0, s0 = 0, n1 = 0, s1 = 0;
    for (let i = 0; i < 256; i++) {
      if (i <= t) { n0 += hist[i]; s0 += i * hist[i]; } else { n1 += hist[i]; s1 += i * hist[i]; }
    }
    return { t, dark: n0 ? s0 / n0 : 0, light: n1 ? s1 / n1 : 255, inkRatio: n0 / (total || 1) };
  }

  /* ---------- مرشحات ---------- */

  // تمويه صندوقي قابل للفصل بمجاميع متحركة — O(n) مهما كان نصف القطر
  function boxBlur(g, r) {
    if (r < 1) return clone(g);
    const { w, h } = g, tmp = new Float32Array(w * h), out = new Float32Array(w * h), s = g.d;
    const k = 2 * r + 1;
    for (let y = 0; y < h; y++) {
      const o = y * w; let acc = 0;
      for (let i = -r; i <= r; i++) acc += s[o + clamp(i, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        tmp[o + x] = acc / k;
        acc += s[o + Math.min(w - 1, x + r + 1)] - s[o + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += tmp[clamp(i, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc / k;
        acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return { w, h, d: out };
  }

  // مرشح أقصى (تمدد الخلفية الفاتحة) — يمسح الحروف ليبقى لون الورق والظل
  function maxFilter(g, r) {
    const { w, h } = g, tmp = new Float32Array(w * h), out = new Float32Array(w * h), s = g.d;
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        let m = 0; const a = Math.max(0, x - r), b = Math.min(w - 1, x + r);
        for (let i = a; i <= b; i++) if (s[o + i] > m) m = s[o + i];
        tmp[o + x] = m;
      }
    }
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        let m = 0; const a = Math.max(0, y - r), b = Math.min(h - 1, y + r);
        for (let i = a; i <= b; i++) if (tmp[i * w + x] > m) m = tmp[i * w + x];
        out[y * w + x] = m;
      }
    }
    return { w, h, d: out };
  }

  // وسيط 3×3 لإزالة التشويش النقطي مع الحفاظ على الحواف
  function median3(g) {
    const { w, h } = g, s = g.d, out = new Float32Array(s);
    const v = new Float32Array(9);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        let k = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const o = (y + dy) * w + x;
          v[k++] = s[o - 1]; v[k++] = s[o]; v[k++] = s[o + 1];
        }
        // ترتيب بالإدراج لتسع قيم
        for (let i = 1; i < 9; i++) { const t = v[i]; let j = i - 1; while (j >= 0 && v[j] > t) { v[j + 1] = v[j]; j--; } v[j + 1] = t; }
        out[y * w + x] = v[4];
      }
    }
    return { w, h, d: out };
  }

  /* ---------- الميلان ---------- */

  // تقدير زاوية الميلان بأسلوب الإسقاط الأفقي: الزاوية التي تجعل أسطر النص أحدّ ما يمكن
  function estimateSkew(g, maxAngle) {
    maxAngle = maxAngle || 15;
    // نأخذ بكسلات الحبر فقط: أغمق من محيطها المحلي بفارق واضح (فلا تؤثر الظلال والخلفيات الكبيرة)
    const small = median3(g.w > 1000 ? resizeToWidth(g, 1000) : clone(g));
    const local = boxBlur(small, 12);
    const xs = [], ys = [];
    const { w, h, d } = small;
    const stride = Math.max(1, Math.round(Math.sqrt((w * h) / 400000)));
    for (let y = 0; y < h; y += stride) for (let x = 0; x < w; x += stride) {
      const i = y * w + x;
      if (d[i] < local.d[i] - 22) { xs.push(x - w / 2); ys.push(y - h / 2); }
    }
    if (xs.length < 50) return { angle: 0, confidence: 0 };
    const diag = Math.ceil(Math.hypot(w, h)) + 4, bins = new Float64Array(diag);
    const score = (deg) => {
      const a = deg * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
      bins.fill(0);
      for (let i = 0; i < xs.length; i++) {
        const yy = (ys[i] * c - xs[i] * sn + diag / 2) | 0;
        if (yy >= 0 && yy < diag) bins[yy]++;
      }
      let s = 0; for (let i = 0; i < diag; i++) s += bins[i] * bins[i];
      return s;
    };
    let best = 0, bestS = -1, sum = 0, n = 0;
    for (let a = -maxAngle; a <= maxAngle + 1e-9; a += 0.5) {
      const s = score(a); sum += s; n++;
      if (s > bestS) { bestS = s; best = a; }
    }
    const mean = sum / n;
    let fine = best;
    for (let a = best - 0.5; a <= best + 0.5 + 1e-9; a += 0.05) {
      const s = score(a); if (s > bestS) { bestS = s; fine = a; }
    }
    return { angle: Math.round(fine * 100) / 100, confidence: clamp((bestS / mean - 1) / 0.5, 0, 1) };
  }

  // تدوير لتصحيح الميلان مع توسيع اللوحة كي لا تُقص الزوايا، والفراغ يُملأ بالأبيض
  function rotateCorrect(g, deg) {
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const W = g.w, H = g.h;
    const nw = Math.ceil(Math.abs(W * c) + Math.abs(H * s)), nh = Math.ceil(Math.abs(W * s) + Math.abs(H * c));
    const d = new Float32Array(nw * nh), src = g.d;
    const cx = W / 2, cy = H / 2, ox = nw / 2, oy = nh / 2;
    for (let y = 0; y < nh; y++) {
      const yo = y - oy;
      for (let x = 0; x < nw; x++) {
        const xo = x - ox;
        const xs = xo * c - yo * s + cx, ys = xo * s + yo * c + cy;
        const x0 = Math.floor(xs), y0 = Math.floor(ys);
        if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) { d[y * nw + x] = 255; continue; }
        const tx = xs - x0, ty = ys - y0, i = y0 * W + x0;
        const top = src[i] + (src[i + 1] - src[i]) * tx;
        const bot = src[i + W] + (src[i + W + 1] - src[i + W]) * tx;
        d[y * nw + x] = top + (bot - top) * ty;
      }
    }
    return { w: nw, h: nh, d };
  }

  /* ---------- قياسات الجودة ---------- */

  // مقدّر Immerkær بالوسيط: الورق هو الأغلب فلا تؤثر حواف الحروف
  function noiseSigma(g) {
    const { w, h, d } = g, nh = new Uint32Array(1024); let n = 0;
    for (let y = 1; y < h - 1; y += 2) for (let x = 1; x < w - 1; x += 2) {
      const i = y * w + x;
      const v = d[i - w - 1] - 2 * d[i - w] + d[i - w + 1] - 2 * d[i - 1] + 4 * d[i] - 2 * d[i + 1] + d[i + w - 1] - 2 * d[i + w] + d[i + w + 1];
      nh[Math.min(1023, Math.abs(v) | 0)]++; n++;
    }
    let acc = 0;
    for (let i = 0; i < 1024; i++) { acc += nh[i]; if (acc >= n / 2) return (i + 0.5) / (0.6745 * 6); }
    return 0;
  }

  function measure(gFull, originalWidth) {
    const g = resizeToWidth(gFull, 1200);
    const hist = histogram(g);
    const o = otsu(hist);
    const contrast = o.light - o.dark;
    const { w, h, d } = g;

    // التشويش: يُقاس بالدقة الأصلية لأن التصغير يخفيه
    const noise = noiseSigma(gFull.w > 2600 ? resizeToWidth(gFull, 2400) : gFull);
    const noiseHere = noiseSigma(g);

    // الحدة: مقياس Crété-Roffet — نقارن تغيّر الحواف قبل وبعد تمويه معروف (بعد إزالة التشويش)
    // مع التشويش العالي ننعّم أكثر قبل القياس حتى لا تُحسب الحبيبات حوافاً حادة
    let dg = median3(g);
    if (noiseHere > 2) dg = boxBlur(dg, 1);
    if (noiseHere > 5) dg = median3(dg);
    const dn = dg.d;
    const edgeMin = Math.max(4, 3 * noiseSigma(dg));
    const blurOf = (horizontal) => {
      let sD = 0, sV = 0; const k = 4;
      for (let y = k + 1; y < h - k - 1; y++) for (let x = k + 1; x < w - k - 1; x++) {
        const i = y * w + x, st = horizontal ? 1 : w;
        let b0 = 0, b1 = 0;
        for (let j = -k; j <= k; j++) { b0 += dn[i + j * st]; b1 += dn[i - st + j * st]; }
        const dV = Math.abs(dn[i] - dn[i - st]);
        if (dV < edgeMin) continue;
        const dB = Math.abs(b0 - b1) / (2 * k + 1);
        sD += dV; sV += Math.max(0, dV - dB);
      }
      return sD > 0 ? (sD - sV) / sD : 1;
    };
    const sharpness = 1 - Math.max(blurOf(true), blurOf(false));

    // تجانس الإضاءة: لون الورق في شبكة من المربعات
    const gx = 6, gy = 8, blocks = [];
    for (let by = 0; by < gy; by++) for (let bx = 0; bx < gx; bx++) {
      const x0 = Math.floor(bx * w / gx), x1 = Math.floor((bx + 1) * w / gx);
      const y0 = Math.floor(by * h / gy), y1 = Math.floor((by + 1) * h / gy);
      const bh = new Uint32Array(256);
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) bh[clamp(d[y * w + x] | 0, 0, 255)]++;
      blocks.push(percentile(bh, 0.95));
    }
    blocks.sort((a, b) => a - b);
    const shadow = blocks[Math.floor(blocks.length * 0.9)] - blocks[Math.floor(blocks.length * 0.1)];

    const skew = estimateSkew(g);

    const m = {
      sharpness: Math.round(sharpness * 1000) / 1000,
      contrast: Math.round(contrast),
      paper: Math.round(o.light),
      ink: Math.round(o.dark),
      shadow: Math.round(shadow),
      skew: skew.angle,
      skewConfidence: skew.confidence,
      noise: Math.round(noise * 10) / 10,
      width: originalWidth || gFull.w
    };
    return m;
  }

  const CHECKS = [
    { key: 'sharpness', label: 'حدة النص', weight: 0.25, score: (m) => lerpScore(m.sharpness, 0.30, 0.75), min: 55,
      fmt: (m) => m.sharpness.toFixed(2), issue: 'النص ضبابي' },
    { key: 'contrast', label: 'التباين', weight: 0.20, score: (m) => lerpScore(m.contrast, 45, 150), min: 55,
      fmt: (m) => m.contrast + '', issue: 'الخط باهت والتباين ضعيف' },
    { key: 'paper', label: 'الإضاءة', weight: 0.10, score: (m) => lerpScore(m.paper, 120, 205), min: 60,
      fmt: (m) => m.paper + '', issue: 'الصورة مظلمة' },
    { key: 'shadow', label: 'تجانس الإضاءة', weight: 0.15, score: (m) => 100 - lerpScore(m.shadow, 15, 80), min: 65,
      fmt: (m) => m.shadow + '', issue: 'ظلال أو إضاءة غير متساوية' },
    { key: 'skew', label: 'استقامة الأسطر', weight: 0.15,
      score: (m) => (m.skewConfidence < 0.05 ? 100 : 100 - lerpScore(Math.abs(m.skew), 0.3, 6)), min: 88,
      fmt: (m) => m.skew.toFixed(1) + '°', issue: 'الفاتورة مائلة' },
    { key: 'noise', label: 'نقاء الصورة', weight: 0.10, score: (m) => 100 - lerpScore(m.noise, 3, 15), min: 70,
      fmt: (m) => m.noise.toFixed(1), issue: 'تشويش وحبيبات' },
    { key: 'width', label: 'الدقة', weight: 0.05, score: (m) => lerpScore(m.width, 600, 1600), min: 50,
      fmt: (m) => m.width + 'px', issue: 'دقة الصورة منخفضة' }
  ];

  function assess(gFull, originalWidth) {
    const m = measure(gFull, originalWidth);
    let total = 0;
    const checks = CHECKS.map((c) => {
      const s = c.score(m); total += s * c.weight;
      return { key: c.key, label: c.label, score: s, value: c.fmt(m), ok: s >= c.min, issue: c.issue };
    });
    const overall = Math.round(total);
    const issues = checks.filter((c) => !c.ok).map((c) => c.key);
    const verdict = issues.length === 0 && overall >= 75 ? 'clear' : overall >= 55 && issues.length <= 2 ? 'fair' : 'poor';
    return { metrics: m, checks, overall, issues, verdict, needsEnhancement: issues.length > 0 };
  }

  /* ---------- خطوات التحسين ---------- */

  // إزالة الظلال: تقدير الخلفية (الورق) ثم قسمة الصورة عليها
  function flattenIllumination(g) {
    let small = g, f = 1;
    while (small.w > 700) { small = halve(small); f *= 2; }
    const r = Math.max(3, Math.round(small.w / 45));
    const bgSmall = boxBlur(maxFilter(small, r), r * 2);
    const bg = resizeBilinear(bgSmall, g.w, g.h);
    const d = new Float32Array(g.d.length);
    for (let i = 0; i < d.length; i++) d[i] = clamp((g.d[i] / Math.max(bg.d[i], 1)) * 250, 0, 255);
    return { w: g.w, h: g.h, d };
  }

  // شد التباين وتقوية الخط الباهت (جاما > 1 تُغمّق الحبر الرمادي)
  function stretchContrast(g, gamma) {
    const hist = histogram(g), o = otsu(hist);
    const lo = percentile(hist, Math.min(0.01, o.inkRatio * 0.2));
    // كل ما هو أفتح من منتصف المسافة بين العتبة ولون الورق يصبح أبيض: يختفي التشويش المتبقي في الورق
    const hi = Math.max(lo + 20, o.t + (o.light - o.t) * 0.55);
    const d = new Float32Array(g.d.length), span = hi - lo;
    for (let i = 0; i < d.length; i++) {
      const v = clamp((g.d[i] - lo) / span, 0, 1);
      d[i] = 255 * Math.pow(v, gamma);
    }
    return { w: g.w, h: g.h, d };
  }

  function unsharp(g, amount) {
    const b = boxBlur(boxBlur(g, 1), 1);
    const d = new Float32Array(g.d.length);
    for (let i = 0; i < d.length; i++) d[i] = clamp(g.d[i] + amount * (g.d[i] - b.d[i]), 0, 255);
    return { w: g.w, h: g.h, d };
  }

  // تحويل إلى أبيض وأسود بأسلوب Sauvola (عتبة محلية تتكيف مع كل منطقة)
  function sauvola(g, r, k) {
    const sq = { w: g.w, h: g.h, d: new Float32Array(g.d.length) };
    for (let i = 0; i < g.d.length; i++) sq.d[i] = g.d[i] * g.d[i];
    const mean = boxBlur(g, r), mean2 = boxBlur(sq, r);
    const d = new Float32Array(g.d.length);
    for (let i = 0; i < d.length; i++) {
      const m = mean.d[i], sd = Math.sqrt(Math.max(0, mean2.d[i] - m * m));
      d[i] = g.d[i] > m * (1 + k * (sd / 128 - 1)) ? 255 : 0;
    }
    return { w: g.w, h: g.h, d };
  }

  /*
   * enhance: يطبق فقط الخطوات التي يحتاجها التقرير
   * options.force = true لتطبيق كل الخطوات
   * options.binarize = true لتحويل الناتج إلى أبيض وأسود (Sauvola)
   */
  function enhance(g, report, options) {
    options = options || {};
    const need = (k) => options.force || report.issues.indexOf(k) >= 0;
    const steps = [];
    let cur = g;

    // 1) الدقة: تكبير الصور الصغيرة وتصغير الضخمة
    if (cur.w < 1500) {
      const tw = 2000; cur = resizeBilinear(cur, tw, Math.round(cur.h * tw / cur.w));
      steps.push({ key: 'width', text: 'رفع الدقة إلى ' + tw + 'px' });
    } else if (cur.w > 2600) {
      cur = resizeToWidth(cur, 2400);
    }

    // 2) الميلان
    const angle = report.metrics.skew;
    if ((need('skew') || options.force) && Math.abs(angle) >= 0.3 && report.metrics.skewConfidence >= 0.05) {
      cur = rotateCorrect(cur, angle);
      steps.push({ key: 'skew', text: 'تعديل الميلان بمقدار ' + Math.abs(angle).toFixed(1) + '°' });
    }

    // 3) التشويش
    if (need('noise')) {
      cur = median3(cur);
      if (report.metrics.noise > 9) { cur = median3(cur); cur = boxBlur(cur, 1); }
      steps.push({ key: 'noise', text: 'إزالة التشويش والحبيبات' });
    }

    // 4) الظلال والإضاءة
    if (need('shadow') || need('paper')) {
      cur = flattenIllumination(cur);
      steps.push({ key: 'shadow', text: 'إزالة الظلال وتوحيد الإضاءة' });
    }

    // 5) التباين والخط الباهت
    if (need('contrast') || need('paper') || need('shadow')) {
      const faded = report.metrics.contrast < 100;
      cur = stretchContrast(cur, faded ? 1.6 : 1.25);
      steps.push({ key: 'contrast', text: faded ? 'توضيح الخط الباهت وضبط التباين' : 'ضبط التباين' });
    }

    // 6) الحدة
    if (need('sharpness')) {
      cur = unsharp(cur, report.metrics.sharpness < 0.17 ? 1.6 : 1.0);
      steps.push({ key: 'sharpness', text: 'زيادة حدة الحروف' });
    }

    // 7) أبيض وأسود عند الحاجة
    // الأبيض والأسود اختياري فقط: محرك القراءة يقوم بعتبته الخاصة، والتحويل القسري قد يكسر الحروف العربية الرفيعة
    if (options.binarize === true) {
      cur = sauvola(cur, Math.max(12, Math.round(cur.w / 70)), 0.18);
      steps.push({ key: 'binarize', text: 'تحويل إلى أبيض وأسود بعتبة محلية' });
    }

    return { image: cur, steps };
  }

  const api = {
    fromImageData, toRGBA, clone, resizeToWidth, resizeBilinear, histogram, otsu, percentile,
    boxBlur, maxFilter, median3, estimateSkew, rotateCorrect, measure, assess, enhance,
    flattenIllumination, stretchContrast, unsharp, sauvola, CHECKS
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Imaging = api;
})(typeof self !== 'undefined' ? self : this);
