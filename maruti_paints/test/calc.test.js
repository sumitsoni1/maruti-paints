const test = require('node:test');
const assert = require('node:assert');
const {
  whatsappNumber, parseCsv, mergeInventoryCsv, computeLine, computeTotals, amountInWords, formatINR, summarize, csvRow,
  isCatalogueCsv, parseCatalogueCsv, mergeCatalogue, applyMargins, catalogueItemName, catalogueExportRows, packOrder,
} = require('../src/calc');

test('line amount and GST split into CGST/SGST', () => {
  assert.deepStrictEqual(computeLine({ price: 250, qty: 4, gstRate: 18 }),
    { amount: 1000, gst: 180, cgst: 90, sgst: 90 });
});

test('odd paise split keeps CGST + SGST equal to GST', () => {
  const c = computeLine({ price: 10.05, qty: 1, gstRate: 5 }); // gst 0.50 -> 0.25 + 0.25
  assert.strictEqual(+(c.cgst + c.sgst).toFixed(2), c.gst);
  const d = computeLine({ price: 0.3, qty: 1, gstRate: 5 }); // gst 0.02 (rounded)
  assert.strictEqual(+(d.cgst + d.sgst).toFixed(2), d.gst);
});

test('mixed GST rates and slabs; total exact to the paisa', () => {
  const t = computeTotals([
    { price: 320.5, qty: 2, gstRate: 18 },  // 641.00 -> 115.38
    { price: 45, qty: 3, gstRate: 12 },     // 135.00 -> 16.20
    { price: '', qty: '', gstRate: '' },    // blank line ignored
  ]);
  assert.strictEqual(t.subtotal, 776);
  assert.strictEqual(t.gst, 131.58);
  assert.strictEqual(t.total, 907.58);
  assert.deepStrictEqual(t.slabs.map((s) => [s.rate, s.taxable]), [[12, 135], [18, 641]]);
});

test('amount in words (Indian system)', () => {
  assert.strictEqual(amountInWords(0), 'Rupees Zero Only');
  assert.strictEqual(amountInWords(908), 'Rupees Nine Hundred Eight Only');
  assert.strictEqual(amountInWords(1234567), 'Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven Only');
  assert.strictEqual(amountInWords(25000000), 'Rupees Two Crore Fifty Lakh Only');
  assert.strictEqual(amountInWords(907.58), 'Rupees Nine Hundred Seven and Fifty Eight Paise Only');
  assert.strictEqual(amountInWords(0.5), 'Rupees Zero and Fifty Paise Only');
});

test('INR formatting', () => {
  assert.strictEqual(formatINR(1234567.5), '12,34,567.50');
});

test('report summary: range, estimates excluded, HSN, items', () => {
  const invoices = [
    { type: 'invoice', date: '2026-10-01', lines: [
      { item: 'Apex 20L', hsn: '3209', unit: 'Bucket', price: 5000, qty: 1, gstRate: 18 },
      { item: 'Brush 4in', hsn: '9603', unit: 'Piece', price: 100, qty: 2, gstRate: 18 },
    ] },
    { type: 'invoice', date: '2026-10-05', lines: [
      { item: 'Apex 20L', hsn: '3209', unit: 'Bucket', price: 5000, qty: 1, gstRate: 18 },
    ] },
    { type: 'estimate', date: '2026-10-06', lines: [{ item: 'X', price: 99999, qty: 1, gstRate: 18 }] },
    { type: 'invoice', date: '2026-09-30', lines: [{ item: 'Old', price: 100, qty: 1, gstRate: 18 }] },
  ];
  const r = summarize(invoices, '2026-10-01', '2026-10-31');
  assert.strictEqual(r.count, 2);
  assert.strictEqual(r.taxable, 10200);
  assert.strictEqual(r.total, 12036);
  assert.deepStrictEqual(r.hsn.map((h) => [h.hsn, h.qty, h.taxable]), [['3209', 2, 10000], ['9603', 2, 200]]);
  assert.strictEqual(r.items[0].item, 'Apex 20L');
});

test('csv quoting', () => {
  assert.strictEqual(csvRow(['a', 'b,c', 'say "hi"', 5]), 'a,"b,c","say ""hi""",5');
});

test('csv parse handles quotes, commas, CRLF and BOM', () => {
  assert.deepStrictEqual(parseCsv('\ufeffa,"b,1","c ""q"""\r\nx,y,z\r\n\r\n'),
    [['a', 'b,1', 'c "q"'], ['x', 'y', 'z']]);
});

test('inventory import: loose headers, update by name, add new, skip blanks', () => {
  const items = [{ id: '1', name: 'Enamel', brand: '', hsn: '', unit: 'Litre', price: 0, gstRate: 18 }];
  const csv = 'Item Name,Brand,HSN Code,Unit,Price (Rs),GST %\n' +
    'enamel,Asian Paints,3208,Litre,"₹1,250",18%\n' +
    'Apex Ultima 20L,Asian Paints,3209,Bucket,9800,18\n' +
    ',,,,,\n' +
    ',Berger,,,,\n';
  const r = mergeInventoryCsv(items, csv);
  assert.deepStrictEqual([r.added, r.updated, r.skipped], [1, 1, 1]);
  assert.strictEqual(r.items[0].price, 1250);
  assert.strictEqual(r.items[0].brand, 'Asian Paints');
  assert.strictEqual(r.items[1].name, 'Apex Ultima 20L');
  assert.strictEqual(r.items[1].unit, 'Bucket');
  assert.strictEqual(items[0].price, 0); // original list untouched
  assert.throws(() => mergeInventoryCsv(items, 'foo,bar\n1,2'), /No "Item" column/);
});

test('WhatsApp number gets the India country code', () => {
  assert.strictEqual(whatsappNumber('98765 43210'), '919876543210');
  assert.strictEqual(whatsappNumber('09876543210'), '919876543210');
  assert.strictEqual(whatsappNumber('+91-98765-43210'), '919876543210');
  assert.strictEqual(whatsappNumber(''), '');
  assert.strictEqual(whatsappNumber('12345'), '');
});

const CATALOGUE = 'Item Key,Brand,Price List,Effective From,Category,Product Code,Product,Shade Code,Shades,Pack,Unit,Dealer Price,HSN,GST%\n'
  + '0030/Gr-1/20 L,Asian Paints,Dealer Price List,2026-06-20,Emulsions,0030,Royale Luxury Emulsion,Gr-1,"Regal White, Radiant White",20 L,Piece,10538.00,3209,18\n'
  + '0030/Gr-1/1 L,Asian Paints,Dealer Price List,2026-06-20,Emulsions,0030,Royale Luxury Emulsion,Gr-1,"Regal White, Radiant White",1 L,Piece,543.00,3209,18\n'
  + '0004/Gr-1/1 L,Asian Paints,Dealer Price List,2026-06-20,Enamels,0004,Gattu Synthetic Enamel,Gr-1,White,1 L,Piece,234.00,3208,18\n';

test('catalogue item names: short shade shown, long shade group shows its code', () => {
  assert.strictEqual(catalogueItemName({ product: 'Gattu Synthetic Enamel', shadeCode: 'Gr-1', shades: 'White', pack: '1 L' }),
    'Gattu Synthetic Enamel, White, 1 L');
  assert.strictEqual(catalogueItemName({ product: 'Royale Luxury Emulsion', shadeCode: 'Gr-1', shades: 'Regal White, Radiant White', pack: '20 L' }),
    'Royale Luxury Emulsion, Gr-1, 20 L');
  assert.strictEqual(catalogueItemName({ product: 'Mixers', shadeCode: '50571010100', shades: 'TruCare Electric Mixer', pack: '' }),
    'Mixers, TruCare Electric Mixer');
  assert.ok(packOrder('200 ml') < packOrder('1 L') && packOrder('1 L') < packOrder('4 L'));
});

test('price list import: dealer price + category margin, then update by item key', () => {
  assert.ok(isCatalogueCsv(CATALOGUE));
  assert.ok(!isCatalogueCsv('Item,Price\nA,1'));
  const margins = { default: 10, byCategory: { Enamels: 20 } };
  const own = { id: 'item-1', name: 'Brush 4in', unit: 'Piece', price: 90, gstRate: 18 };
  const r = mergeCatalogue([own], parseCatalogueCsv(CATALOGUE), margins);
  assert.deepStrictEqual([r.added, r.updated, r.notInList], [3, 0, 0]);
  const royale = r.items.find((i) => i.itemKey === '0030/Gr-1/20 L');
  assert.strictEqual(royale.name, 'Royale Luxury Emulsion, Gr-1, 20 L');
  assert.strictEqual(royale.price, 11591.8); // 10538 + 10%
  assert.strictEqual(r.items.find((i) => i.productCode === '0004').price, 280.8); // 234 + 20%
  assert.strictEqual(r.items[0], r.items.find((i) => i.id === 'item-1')); // own item kept

  // A hand-set price survives the next price list; others follow the new dealer price.
  royale.price = 12000; royale.priceManual = true;
  const next = CATALOGUE.replace('10538.00', '11000.00').replace('543.00', '540.00')
    .split('\n').filter((l) => !l.startsWith('0004')).join('\n');
  const r2 = mergeCatalogue(r.items, parseCatalogueCsv(next), margins);
  assert.deepStrictEqual([r2.added, r2.updated, r2.priceUp, r2.priceDown, r2.notInList], [0, 2, 1, 1, 1]);
  const royale2 = r2.items.find((i) => i.itemKey === '0030/Gr-1/20 L');
  assert.deepStrictEqual([royale2.dealerPrice, royale2.price], [11000, 12000]);
  assert.strictEqual(r2.items.find((i) => i.itemKey === '0030/Gr-1/1 L').price, 594);
  assert.strictEqual(r2.items.length, 4);
});

test('margins: change one category, hand-set prices untouched', () => {
  const r = mergeCatalogue([], parseCatalogueCsv(CATALOGUE), { default: 0 });
  r.items[2].priceManual = true; r.items[2].price = 300;
  const out = applyMargins(r.items, { default: 0, byCategory: { Emulsions: 15 } }, 'Emulsions');
  assert.deepStrictEqual(out.map((i) => i.price), [12118.7, 624.45, 300]);
});

test('export and re-import keeps names, custom prices and own items', () => {
  const r = mergeCatalogue([{ id: 'item-1', name: 'Brush 4in', unit: 'Piece', price: 90, gstRate: 18 }],
    parseCatalogueCsv(CATALOGUE), { default: 10 });
  r.items[1].priceManual = true; r.items[1].price = 11111;
  const csv = catalogueExportRows(r.items).map(csvRow).join('\r\n');
  const back = mergeCatalogue([], parseCatalogueCsv(csv), { default: 10 });
  assert.strictEqual(back.items.length, 4);
  assert.strictEqual(back.items.find((i) => i.name === 'Brush 4in').price, 90);
  const royale = back.items.find((i) => i.itemKey === '0030/Gr-1/20 L');
  assert.deepStrictEqual([royale.price, royale.priceManual], [11111, true]);
});
