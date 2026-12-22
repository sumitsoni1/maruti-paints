const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../src/app.js'), 'utf8');
function setup(items) {
  const start = source.indexOf('function autofillPurchaseLineFromInventory(');
  const end = source.indexOf('\nfunction handlePurchaseLineEvent', start);
  const context = { findInventoryByFuzzyName: (name) => items.find((i) => i.name === name), halfGst: (n) => n / 2 };
  vm.createContext(context);
  vm.runInContext(source.slice(start, end), context);
  const fields = {};
  return { fill: (line) => context.autofillPurchaseLineFromInventory({ querySelector: (selector) => fields[selector] ||= { value: '' } }, line), fields };
}
test('purchase selection fills inventory metadata and buy price, preserving zero', () => {
  const { fill, fields } = setup([{ id: 'a', name: 'Brush', category: 'Tools', hsn: '9603', purchasePrice: 0, price: 50, gstRate: 12, igstRate: 12 }]);
  const line = { item: 'Brush', category: '', hsn: '', purchasePrice: '', gstRate: 18, igstRate: 0 };
  fill(line);
  assert.equal(line.purchasePrice, 0); assert.equal(line.category, 'Tools'); assert.equal(line.hsn, '9603');
  assert.equal(fields['[data-pl-f="cgstRate"]'].value, 6); assert.equal(line.igstRate, 12);
});
test('catalogue dealer price fills buy rate; same-item edits are preserved', () => {
  const { fill } = setup([{ id: 'a', name: 'Paint', dealerPrice: 240, price: 300 }]);
  const line = { item: 'Paint', purchasePrice: '' };
  fill(line); assert.equal(line.purchasePrice, 240);
  line.purchasePrice = 210; fill(line); assert.equal(line.purchasePrice, 210);
});
test('switching item updates metadata, clears absent fields and resets IGST', () => {
  const { fill } = setup([{ id: 'b', name: 'New paint', purchasePrice: 100, gstRate: 5 }]);
  const line = { item: 'New paint', itemId: 'a', category: 'Old', hsn: '9603', purchasePrice: 50, gstRate: 18, igstRate: 18 };
  fill(line);
  assert.equal(line.itemId, 'b'); assert.equal(line.purchasePrice, 100);
  assert.equal(line.category, ''); assert.equal(line.hsn, ''); assert.equal(line.gstRate, 5); assert.equal(line.igstRate, 0);
});
test('first inventory selection replaces prefilled purchase details', () => {
  const { fill } = setup([{ id: 'a', name: 'Paint', category: 'Emulsion', hsn: '3209', purchasePrice: 900, gstRate: 12 }]);
  const line = { item: 'Paint', itemId: '', category: 'Old', hsn: '3208', purchasePrice: 500, gstRate: 18 };
  fill(line);
  assert.equal(line.category, 'Emulsion');
  assert.equal(line.hsn, '3209');
  assert.equal(line.purchasePrice, 900);
  assert.equal(line.gstRate, 12);
  line.purchasePrice = 850;
  fill(line);
  assert.equal(line.purchasePrice, 850);
});
