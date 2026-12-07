// اختبارات الاستخراج: node tests/extract.test.js
const assert = require('assert');
const X = require('../assets/js/extract.js');
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; console.log('✓', name); } catch (e) { fail++; console.log('✗', name, '\n  ', e.message); } }
const v = (r, k) => r[k] && r[k].value;

t('فاتورة عربية سعودية نموذجية', () => {
  const r = X.extract(`مؤسسة الواحة للتجارة Al Waha Trading Est.
الرياض - حي العليا
فاتورة ضريبية Tax Invoice
رقم الفاتورة: INV-2026-0418 Invoice No
التاريخ: 2026-11-23 Date
الرقم الضريبي: 310245678900003 VAT No
العميل: شركة المدار للمقاولات
ورق طباعة A4 10 95.00 950.00
المجموع قبل الضريبة 2,450.00 SAR
ضريبة القيمة المضافة 15% 367.50 SAR
الإجمالي شامل الضريبة 2,817.50 SAR`);
  assert.strictEqual(v(r, 'supplier'), 'مؤسسة الواحة للتجارة Al Waha Trading Est.');
  assert.strictEqual(v(r, 'vatNumber'), '310245678900003');
  assert.strictEqual(v(r, 'invoiceNumber'), 'INV-2026-0418');
  assert.strictEqual(v(r, 'date'), '2026-11-23');
  assert.strictEqual(v(r, 'subtotal'), 2450);
  assert.strictEqual(v(r, 'vatAmount'), 367.5);
  assert.strictEqual(v(r, 'total'), 2817.5);
  assert.strictEqual(r.check.status, 'ok');
  assert.strictEqual(r.check.rate, 15);
});

t('أرقام هندية وفواصل عربية وترتيب معكوس', () => {
  const r = X.extract(`شركة النور المحدودة
فاتورة ضريبية مبسطة
٣٠٠١٢٣٤٥٦٧٠٠٠٠٣ :الرقم الضريبي
فاتورة رقم ٥٥٢١
التاريخ ١٥/٠٣/٢٠٢٦
١٬٢٠٠٫٠٠ الإجمالي غير شامل الضريبة
١٨٠٫٠٠ ضريبة القيمة المضافة ١٥٪
١٬٣٨٠٫٠٠ الإجمالي شامل الضريبة`);
  assert.strictEqual(v(r, 'supplier'), 'شركة النور المحدودة');
  assert.strictEqual(v(r, 'vatNumber'), '300123456700003');
  assert.strictEqual(v(r, 'invoiceNumber'), '5521');
  assert.strictEqual(v(r, 'date'), '2026-03-15');
  assert.strictEqual(v(r, 'subtotal'), 1200);
  assert.strictEqual(v(r, 'vatAmount'), 180);
  assert.strictEqual(v(r, 'total'), 1380);
});

t('فاتورة إنجليزية مع رقم المشتري الضريبي وتاريخ استحقاق', () => {
  const r = X.extract(`ACME Supplies LLC
TAX INVOICE
Supplier VAT Number: 3000 1112 2233 343
Customer VAT No: 399999999900003
Invoice #: A-7781
Invoice Date: 12 Jan 2026
Due Date: 11 Feb 2026
Subtotal 1,000.00
VAT (15%) 150.00
Total Amount Due SAR 1,150.00`);
  assert.strictEqual(v(r, 'supplier'), 'ACME Supplies LLC');
  assert.strictEqual(v(r, 'vatNumber'), '300011122233343');
  assert.strictEqual(v(r, 'invoiceNumber'), 'A-7781');
  assert.strictEqual(v(r, 'date'), '2026-01-12');
  assert.strictEqual(v(r, 'total'), 1150);
  assert.strictEqual(v(r, 'subtotal'), 1000);
  assert.strictEqual(r.check.status, 'ok');
});

t('اشتقاق الضريبة عند غيابها', () => {
  const r = X.extract(`Store X\nSub Total 200.00\nGrand Total 230.00`);
  assert.strictEqual(v(r, 'vatAmount'), 30);
  assert.strictEqual(r.vatAmount.derived, true);
});

t('صيغة أوروبية للمبالغ', () => {
  assert.strictEqual(X.parseAmount('1.234,56'), 1234.56);
  assert.strictEqual(X.parseAmount('1,234.56'), 1234.56);
  assert.strictEqual(X.parseAmount('12,50'), 12.5);
  assert.strictEqual(X.parseAmount('1,234'), 1234);
});

t('تاريخ هجري يُعلَّم', () => {
  const r = X.extract(`مطعم البيت\nالتاريخ 1447/05/02\nالإجمالي 45.00`);
  assert.strictEqual(v(r, 'date'), '1447-05-02');
  assert.strictEqual(r.date.hijri, true);
});

t('مخرجات Tesseract حقيقية من الفاتورة التجريبية بعد التحسين', () => {
  const txt = require('fs').readFileSync(__dirname + '/fixtures/ocr-enhanced-sample.txt', 'utf8');
  const r = X.extract(txt);
  assert.strictEqual(v(r, 'vatNumber'), '310245678900003');
  assert.strictEqual(v(r, 'invoiceNumber'), 'INV-2026-0418');
  assert.strictEqual(v(r, 'date'), '2026-11-23');
  assert.strictEqual(v(r, 'subtotal'), 2450);
  assert.strictEqual(v(r, 'vatAmount'), 367.5);
  assert.strictEqual(v(r, 'total'), 2817.5);
  assert.strictEqual(r.check.status, 'ok');
});

t('أخطاء قراءة شائعة: صريبة بدل ضريبة و %15', () => {
  const r = X.extract(`مؤسسة الريان\nالرقم الصريبي: 300000000000003\nالمجموع قبل الصريبة 100.00\nصريبة القيمة المضافة %15 15.00\nالإجمالي شامل الصريبة 115.00`);
  assert.strictEqual(v(r, 'vatNumber'), '300000000000003');
  assert.strictEqual(v(r, 'vatAmount'), 15);
  assert.strictEqual(v(r, 'total'), 115);
  assert.strictEqual(r.check.status, 'ok');
});

console.log(`\n${pass} ناجح، ${fail} فاشل`);
process.exit(fail ? 1 : 0);
