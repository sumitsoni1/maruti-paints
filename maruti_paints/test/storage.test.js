const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStorage } = require('../lib/storage');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'maruti-'));

async function fresh(dir = tmpDir()) {
  const s = createStorage(dir);
  await s.init();
  return s;
}

test('first run seeds inventory and settings', async () => {
  const s = await fresh();
  assert.deepStrictEqual((await s.getInventory()).map((i) => i.name),
    ['Enamel', 'Wall Paints', 'Brush', 'Roller', 'Indigo Paints']);
  assert.strictEqual((await s.getSettings()).shopName, 'Maruti Paint');
  assert.strictEqual(await s.peekNextNumber(), 'MP-0001');
});

test('invoices number sequentially and can be edited', async () => {
  const s = await fresh();
  const a = await s.saveInvoice({ name: 'A', lines: [] });
  const b = await s.saveInvoice({ name: 'B', lines: [] });
  assert.deepStrictEqual([a.number, b.number], ['MP-0001', 'MP-0002']);
  assert.ok(a.uid && a.uid !== b.uid);
  await s.saveInvoice({ ...a, name: 'A edited' });
  assert.strictEqual((await s.getInvoice('MP-0001')).name, 'A edited');
  assert.strictEqual((await s.getInvoice('MP-0001')).uid, a.uid);
  assert.strictEqual((await s.listInvoices()).length, 2);
  assert.strictEqual(await s.peekNextNumber(), 'MP-0003');
});

test('reinstall: existing data folder is picked up, not overwritten', async () => {
  const dir = tmpDir();
  const first = await fresh(dir);
  await first.saveInventory([{ id: 'x', name: 'Primer', unit: 'Litre', price: 150, gstRate: 18, hsn: '3209' }]);
  await first.saveSettings({ phone: '111' });
  await first.saveInvoice({ name: 'Old customer', lines: [] });

  const again = await fresh(dir); // fresh app instance, same folder
  assert.strictEqual((await again.getInventory())[0].name, 'Primer');
  assert.strictEqual((await again.getSettings()).phone, '111');
  assert.strictEqual((await again.listInvoices())[0].name, 'Old customer');
  assert.strictEqual(await again.peekNextNumber(), 'MP-0002');
});

test('a corrupt file is reported, not silently replaced', async () => {
  const dir = tmpDir();
  const s = await fresh(dir);
  fs.writeFileSync(path.join(dir, 'inventory.json'), '{oops');
  await assert.rejects(s.getInventory(), /Could not read/);
});

test('estimates numbered separately; old invoices without a type still count', async () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'invoices'), { recursive: true });
  // An invoice saved by version 1.0 has no "type" field.
  fs.writeFileSync(path.join(dir, 'invoices', 'MP-0001.json'), JSON.stringify({ number: 'MP-0001', seq: 1, name: 'Old', lines: [] }));
  const s = await fresh(dir);
  assert.strictEqual((await s.saveInvoice({ type: 'estimate', name: 'E', lines: [] })).number, 'EST-0001');
  assert.strictEqual((await s.saveInvoice({ name: 'B', lines: [] })).number, 'MP-0002');
  assert.strictEqual(await s.peekNextNumber('estimate'), 'EST-0002');
});

test('numbering follows the prefix, so another device series does not skip ours', async () => {
  const s = await fresh();
  await s.saveInvoice({ name: 'A', lines: [] }); // MP-0001
  await s.saveSettings({ invoicePrefix: 'MPM-' });
  assert.strictEqual((await s.saveInvoice({ name: 'B', lines: [] })).number, 'MPM-0001');
  await s.saveSettings({ estimatePrefix: 'MPM-' }); // clashing prefixes never overwrite
  assert.strictEqual((await s.saveInvoice({ type: 'estimate', name: 'E', lines: [] })).number, 'MPM-0002');
  assert.strictEqual((await s.getInvoice('MPM-0001')).name, 'B');
});

test('backup copies the data folder', async () => {
  const s = await fresh();
  await s.saveInvoice({ name: 'A', lines: [] });
  const dest = s.backup(tmpDir());
  assert.ok(fs.existsSync(path.join(dest, 'invoices', 'MP-0001.json')));
  assert.throws(() => s.backup(s.dataDir), /outside the data folder/);
});

test('customers list is built from existing bills on first run, newest details win', async () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'invoices'), { recursive: true });
  const write = (n, inv) => fs.writeFileSync(path.join(dir, 'invoices', `${n}.json`), JSON.stringify({ number: n, ...inv }));
  write('MP-0001', { seq: 1, date: '2026-09-01', name: 'Ramesh', address: 'Old address', lines: [] });
  write('MP-0002', { seq: 2, date: '2026-10-01', name: 'ramesh ', phone: '999', address: 'New address', lines: [] });
  write('MP-0003', { seq: 3, date: '2026-10-02', name: 'Sita', lines: [] });
  const s = await fresh(dir);
  assert.deepStrictEqual((await s.getCustomers()).map((c) => [c.name, c.phone, c.address]),
    [['ramesh', '999', 'New address'], ['Sita', '', '']]);
  // A saved (even emptied) list is never rebuilt.
  await s.saveCustomers([]);
  await fresh(dir);
  assert.deepStrictEqual(await s.getCustomers(), []);
});

test('lists stamp only changed rows and remember deletions', async () => {
  const s = await fresh();
  const items = await s.getInventory();
  const saved = await s.saveInventory(items.map((i) => (i.id === 'item-1' ? { ...i, price: 99 } : i)));
  assert.ok(saved.find((i) => i.id === 'item-1').updatedAt);
  const firstStamp = saved.find((i) => i.id === 'item-1').updatedAt;
  const again = await s.saveInventory(saved.filter((i) => i.id !== 'item-2'));
  assert.strictEqual(again.find((i) => i.id === 'item-1').updatedAt, firstStamp); // unchanged row keeps its stamp
  const { tombstones } = await s.snapshot();
  assert.ok(tombstones.inventory['item-2']);
  await s.saveInvoice({ name: 'X', lines: [] });
  await s.deleteInvoice('MP-0001');
  assert.ok((await s.snapshot()).tombstones.invoices['MP-0001']);
});

test('phone seed: price list loaded once, own items kept, synced phones untouched', async () => {
  const s = await fresh();
  const seed = {
    inventory: [{ id: 'cat-0004/Gr-1/1 L', itemKey: '0004/Gr-1/1 L', name: 'Gattu Synthetic Enamel, White, 1 L', price: 280.8, gstRate: 18, updatedAt: '2026-10-20T00:00:00.000Z' }],
    margins: { default: 5, byCategory: {} },
  };
  const own = (await s.getInventory()).map((i) => (i.id === 'item-3' ? { ...i, price: 90 } : i)); // a default item the user priced
  await s.saveInventory(own);
  assert.strictEqual(await s.seedInventory(seed), true);
  const after = await s.getInventory();
  assert.deepStrictEqual(after.map((i) => i.name), ['Gattu Synthetic Enamel, White, 1 L', 'Brush']);
  assert.strictEqual(after[0].updatedAt, '2026-10-20T00:00:00.000Z'); // computer's stamp kept for sync
  assert.deepStrictEqual((await s.getSettings()).margins, { default: 5, byCategory: {} });
  // Second launch (or a phone that already synced the price list): nothing changes.
  assert.strictEqual(await s.seedInventory({ ...seed, inventory: [{ ...seed.inventory[0], price: 1 }] }), false);
  assert.strictEqual((await s.getInventory())[0].price, 280.8);
});

test('empty initial inventory applies only to a fresh mobile installation', async () => {
  const { createStorage: sharedStorage } = require('../src/storage');
  const files = new Map();
  const adapter = {
    read: async (key) => files.get(key) ?? null,
    write: async (key, value) => { files.set(key, value); },
    exists: async (key) => files.has(key),
    mkdir: async () => {}, list: async () => [], remove: async (key) => { files.delete(key); },
  };
  const first = sharedStorage(adapter, { initialInventory: [] });
  await first.init();
  assert.deepStrictEqual(await first.getInventory(), []);
  await first.saveInventory([{ id: 'kept', name: 'Existing paint', price: 30 }]);
  const updated = sharedStorage(adapter, { initialInventory: [] });
  await updated.init();
  assert.strictEqual((await updated.getInventory())[0].id, 'kept');
});
