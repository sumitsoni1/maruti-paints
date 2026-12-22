const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePurchaseCsv, purchaseExportRows, csvRow } = require('../src/calc');

test('purchase CSV round trip preserves bill metadata, quoted names, zero prices and taxes', () => {
  const bill = { supplier: 'Paints, Ltd', supplierGstin: '00123', invoiceNo: 'B-1', date: '2026-12-12', lines: [
    { item: 'Brush "Fine", 1', category: 'Tools', hsn: '0096', qty: 2, purchasePrice: 0, gstRate: 18, igstRate: 0 },
    { item: 'Paint', category: '', hsn: '3209', qty: 1, purchasePrice: 24.5, gstRate: 0, igstRate: 18 },
  ] };
  const parsed = parsePurchaseCsv(purchaseExportRows(bill).map(csvRow).join('\r\n'));
  assert.deepEqual(parsed, { ...bill, lines: bill.lines.map((l) => ({ ...l, itemId: '' })) });
});

test('purchase CSV rejects invalid quantities, prices, dates and mixed bills', () => {
  assert.throws(() => parsePurchaseCsv('Item,Qty,Purchase Price\nBrush,0,24'), /Qty/);
  assert.throws(() => parsePurchaseCsv('Item,Qty,Purchase Price\nBrush,2,no'), /purchasePrice/);
  assert.throws(() => parsePurchaseCsv('Item,Qty,Purchase Price,Date\nBrush,2,24,2026-02-30'), /YYYY-MM-DD/);
  assert.throws(() => parsePurchaseCsv('Item,Qty,Purchase Price,Invoice No\nBrush,2,24,A\nPaint,1,30,B'), /one supplier bill/);
  assert.throws(() => parsePurchaseCsv('Item,Qty\nBrush,2'), /Purchase Price/);
});

test('purchase CSV supports rate and quantity aliases and a single half tax', () => {
  const bill = parsePurchaseCsv('Item,Quantity,Rate,CGST%\nBrush,2,24,9');
  assert.equal(bill.lines[0].gstRate, 18);
  assert.equal(bill.lines[0].purchasePrice, 24);
});
