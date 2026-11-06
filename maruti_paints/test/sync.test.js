const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStorage } = require('../lib/storage');
const { mergeSnapshots } = require('../src/sync');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'maruti-sync-'));
const tick = () => new Promise((r) => setTimeout(r, 5)); // distinct timestamps

// A phone is the same storage with its own number series (MPM-/ESTM-).
async function device(prefixes) {
  const dir = tmpDir();
  const s = createStorage(dir);
  await s.init();
  if (prefixes) await s.saveSettings(prefixes);
  return s;
}

async function sync(comp, ph) {
  const { merged, conflicts, stats } = mergeSnapshots(await comp.snapshot(), await ph.snapshot());
  if (conflicts.length) return { conflicts };
  await comp.applySnapshot(merged);
  await ph.applySnapshot(merged, { takeShop: true });
  return { stats };
}

test('first sync: both sides end up with every bill, shop details come from the computer', async () => {
  const comp = await device();
  const ph = await device({ invoicePrefix: 'MPM-', estimatePrefix: 'ESTM-', shopName: 'Wrong name' });
  await comp.saveInvoice({ name: 'Shop bill', lines: [] });
  await ph.saveInvoice({ name: 'Phone bill', lines: [] });
  await ph.saveInvoice({ type: 'estimate', name: 'Phone estimate', lines: [] });

  const { stats } = await sync(comp, ph);
  assert.deepStrictEqual(stats, { toComputer: 2, toPhone: 1 });
  const numbers = async (s) => (await s.listInvoices()).map((i) => i.number).sort();
  assert.deepStrictEqual(await numbers(comp), ['ESTM-0001', 'MP-0001', 'MPM-0001']);
  assert.deepStrictEqual(await numbers(ph), ['ESTM-0001', 'MP-0001', 'MPM-0001']);
  assert.strictEqual((await ph.getSettings()).shopName, 'Maruti Paint');
  assert.strictEqual((await ph.getSettings()).invoicePrefix, 'MPM-'); // phone keeps its own series
  assert.strictEqual(await ph.peekNextNumber(), 'MPM-0002');
  assert.strictEqual(await comp.peekNextNumber(), 'MP-0002');

  // Nothing new: a second sync moves nothing.
  assert.deepStrictEqual((await sync(comp, ph)).stats, { toComputer: 0, toPhone: 0 });
});

test('latest edit wins; deletions travel both ways', async () => {
  const comp = await device();
  const ph = await device({ invoicePrefix: 'MPM-', estimatePrefix: 'ESTM-' });
  const a = await comp.saveInvoice({ name: 'A', lines: [] });
  const b = await comp.saveInvoice({ name: 'B', lines: [] });
  await sync(comp, ph);

  await tick();
  await ph.saveInvoice({ ...(await ph.getInvoice(a.number)), name: 'A edited on phone' });
  await comp.deleteInvoice(b.number);
  const items = await ph.getInventory();
  await ph.saveInventory(items.map((i) => (i.id === 'item-1' ? { ...i, price: 450 } : i)));
  await sync(comp, ph);

  assert.strictEqual((await comp.getInvoice(a.number)).name, 'A edited on phone');
  assert.strictEqual(await ph.getInvoice(b.number), null);
  assert.strictEqual((await comp.getInventory()).find((i) => i.id === 'item-1').price, 450);
});

test('two different bills with the same number stop the sync instead of overwriting', async () => {
  const pcA = await device();
  const pcB = await device(); // second computer also using MP-
  const ph = await device({ invoicePrefix: 'MPM-', estimatePrefix: 'ESTM-' });
  await pcA.saveInvoice({ name: 'From A', lines: [] });
  await pcB.saveInvoice({ name: 'From B', lines: [] });
  await sync(pcA, ph);
  const res = await sync(pcB, ph);
  assert.deepStrictEqual(res.conflicts, ['MP-0001']);
  assert.strictEqual((await pcB.getInvoice('MP-0001')).name, 'From B'); // untouched
  assert.strictEqual((await ph.getInvoice('MP-0001')).name, 'From A');
});

test('items never edited (no timestamp) are kept by the merge', () => {
  const comp = { invoices: [], customers: [], inventory: [{ id: 'item-1', price: 100 }], tombstones: {} };
  const phone = { invoices: [], customers: [], inventory: [{ id: 'item-1', price: 0 }, { id: 'p1', price: 5 }], tombstones: {} };
  const { merged } = mergeSnapshots(comp, phone);
  assert.deepStrictEqual(merged.inventory.map((i) => [i.id, i.price]), [['item-1', 100], ['p1', 5]]); // tie -> computer
});
