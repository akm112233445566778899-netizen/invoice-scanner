/*
 * sample.js — يولّد فاتورة تجريبية خيالية ثم يُفسد جودتها عمداً
 * (ميلان + خط باهت + ظل + ضبابية + تشويش) لتجربة الأداة بدون ملف حقيقي.
 */
(function (root) {
  'use strict';

  const FONT = '"IBM Plex Sans Arabic", "Noto Naskh Arabic", "Segoe UI", Tahoma, Arial, sans-serif';

  function drawInvoice(ink) {
    const W = 1240, H = 1754;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
    x.fillStyle = ink; x.strokeStyle = ink; x.textBaseline = 'middle';

    const R = W - 90, L = 90;
    const ar = (t, px, y, size, bold) => { x.direction = 'rtl'; x.textAlign = 'right'; x.font = (bold ? '700 ' : '400 ') + size + 'px ' + FONT; x.fillText(t, px, y); };
    const en = (t, px, y, size, bold, align) => { x.direction = 'ltr'; x.textAlign = align || 'left'; x.font = (bold ? '700 ' : '400 ') + size + 'px ' + FONT; x.fillText(t, px, y); };
    const rule = (y, w) => { x.lineWidth = w || 2; x.beginPath(); x.moveTo(L, y); x.lineTo(R, y); x.stroke(); };

    ar('مؤسسة الواحة للتجارة', R, 120, 46, true);
    en('Al Waha Trading Est.', L, 120, 34, true);
    ar('الرياض - حي العليا - ص.ب 12345', R, 180, 24);
    en('Tel: 011 456 7890', L, 180, 24);
    rule(225, 3);

    x.direction = 'rtl'; x.textAlign = 'center'; x.font = '700 40px ' + FONT;
    x.fillText('فاتورة ضريبية  Tax Invoice', W / 2, 290);

    const info = [
      ['رقم الفاتورة: INV-2026-0418', 'Invoice No'],
      ['التاريخ: 2026-11-23', 'Date'],
      ['الرقم الضريبي: 310245678900003', 'VAT No'],
      ['العميل: شركة المدار للمقاولات', 'Customer']
    ];
    info.forEach((r, i) => { ar(r[0], R, 380 + i * 58, 30); en(r[1], L, 380 + i * 58, 24); });

    let y = 650;
    rule(y - 34, 2);
    ar('الصنف', R, y, 28, true); en('الكمية', 640, y, 28, true, 'center'); en('السعر', 450, y, 28, true, 'center'); en('المجموع', L + 60, y, 28, true, 'center');
    rule(y + 34, 2);
    const items = [
      ['ورق طباعة A4', '10', '95.00', '950.00'],
      ['حبر طابعة ليزر', '4', '250.00', '1,000.00'],
      ['ملفات حفظ', '20', '25.00', '500.00']
    ];
    items.forEach((it, i) => {
      const yy = y + 95 + i * 70;
      ar(it[0], R, yy, 28); en(it[1], 640, yy, 28, false, 'center'); en(it[2], 450, yy, 28, false, 'center'); en(it[3], L + 60, yy, 28, false, 'center');
    });
    y = y + 95 + items.length * 70;
    rule(y - 20, 2);

    const tot = [
      ['المجموع قبل الضريبة', '2,450.00 SAR'],
      ['ضريبة القيمة المضافة 15%', '367.50 SAR'],
      ['الإجمالي شامل الضريبة', '2,817.50 SAR']
    ];
    tot.forEach((t, i) => { const yy = y + 50 + i * 66; ar(t[0], R, yy, 32, i === 2); en(t[1], L, yy, 32, i === 2); });
    rule(y + 50 + 3 * 66 - 10, 3);

    ar('شكراً لتعاملكم معنا', W / 2 + 160, H - 150, 26);
    return c;
  }

  // يُفسد الجودة: ميلان، دقة أقل، ضبابية، ظل جانبي، ورق رمادي، تشويش
  function degraded() {
    const src = drawInvoice('#8f8f8f');
    const W = 1000, H = 1414;
    // ضبابية بتصغير ثم تكبير (تعمل في كل المتصفحات)
    const tiny = document.createElement('canvas'); tiny.width = 560; tiny.height = 792;
    const t = tiny.getContext('2d'); t.imageSmoothingQuality = 'high'; t.drawImage(src, 0, 0, tiny.width, tiny.height);

    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    x.fillStyle = '#d9d6cf'; x.fillRect(0, 0, W, H);
    x.save();
    x.translate(W / 2, H / 2); x.rotate(4.2 * Math.PI / 180);
    x.fillStyle = '#f1efe9'; x.fillRect(-W * 0.46, -H * 0.46, W * 0.92, H * 0.92);
    x.globalCompositeOperation = 'multiply';
    x.imageSmoothingQuality = 'high';
    x.drawImage(tiny, -W * 0.46, -H * 0.46, W * 0.92, H * 0.92);
    x.restore();

    // ظل مائل كأن يداً أو هاتفاً يحجب الضوء
    x.globalCompositeOperation = 'multiply';
    const g = x.createLinearGradient(0, 0, W, H * 0.6);
    g.addColorStop(0, 'rgba(70,70,80,0.75)'); g.addColorStop(0.45, 'rgba(150,150,155,0.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.globalCompositeOperation = 'source-over';

    // تشويش
    const img = x.getImageData(0, 0, W, H), d = img.data;
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < d.length; i += 4) {
      const n = (rnd() + rnd() + rnd() - 1.5) * 26;
      d[i] += n; d[i + 1] += n; d[i + 2] += n;
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  root.SampleInvoice = { drawInvoice, degraded };
})(self);
