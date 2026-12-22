// Data storage shared by the desktop app (Node files) and the phone app
// (Capacitor files). Everything is plain JSON in one folder:
//   settings.json, inventory.json, customers.json, deleted.json,
//   invoices/<number>.json
// The folder access itself is an "adapter" so the same rules (numbering,
// sync bookkeeping) run on both platforms.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MarutiStorage = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULT_INVENTORY = [
    { name: 'Enamel', unit: 'Litre' },
    { name: 'Wall Paints', unit: 'Litre' },
    { name: 'Brush', unit: 'Piece' },
    { name: 'Roller', unit: 'Piece' },
    { name: 'Indigo Paints', unit: 'Litre' },
  ].map((item, i) => ({ id: `item-${i + 1}`, brand: '', hsn: '', price: 0, gstRate: 18, ...item }));
  const DEFAULT_IDS = new Set(DEFAULT_INVENTORY.map((i) => i.id));

  const DEFAULT_SETTINGS = {
    shopName: 'Maruti Paint',
    shopAddress: 'Babuganj, Barah Pathar, Dehri, Bihar 821307',
    gstin: '10ABCDE1234F1Z5',
    phone: '9717626439',
    invoicePrefix: 'MP-',
    estimatePrefix: 'EST-',
    terms: '',
  };

  // Shop details and selling margins are copied from the computer to the phone on sync;
  // number prefixes stay per device so series never clash.
  const SHOP_FIELDS = ['shopName', 'shopAddress', 'gstin', 'phone', 'terms', 'margins', 'claudeApiKey', 'claudeModel'];

  const typeOf = (inv) => (inv.type === 'estimate' ? 'estimate' : 'invoice');
  const nowIso = () => new Date().toISOString();
  const safeFileName = (n) => String(n).replace(/[^A-Za-z0-9_-]/g, '_');
  const newId = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const sameIgnoringStamp = (a, b) => {
    const strip = ({ updatedAt, ...rest }) => rest;
    return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
  };

  function createStorage(fsx, { defaults = {}, initialInventory = DEFAULT_INVENTORY } = {}) {
    const defaultSettings = { ...DEFAULT_SETTINGS, ...defaults };
    let invoiceCache = null; // number -> record; this storage is the only writer

    async function readJson(rel, fallback) {
      const text = await fsx.read(rel);
      if (text == null) return fallback;
      try {
        return JSON.parse(text);
      } catch (err) {
        // A corrupt file must not be silently overwritten with defaults.
        throw new Error(`Could not read ${rel}: ${err.message}`);
      }
    }

    const writeJson = (rel, data) => fsx.write(rel, JSON.stringify(data, null, 2));
    const fileFor = (number) => `invoices/${safeFileName(number)}.json`;

    async function loadInvoices() {
      if (invoiceCache) return invoiceCache;
      const cache = new Map();
      for (const f of await fsx.list('invoices')) {
        if (!f.endsWith('.json')) continue;
        try {
          const inv = await readJson(`invoices/${f}`, null);
          if (inv && inv.number) cache.set(inv.number, inv);
        } catch {
          // skip an unreadable file rather than hiding the whole list
        }
      }
      invoiceCache = cache;
      return cache;
    }

    async function init() {
      await fsx.mkdir('invoices');
      if (!(await fsx.exists('inventory.json'))) await writeJson('inventory.json', initialInventory);
      if (!(await fsx.exists('settings.json'))) await writeJson('settings.json', defaultSettings);
      if (!(await fsx.exists('customers.json'))) await writeJson('customers.json', await customersFromInvoices());
      if (!(await fsx.exists('deleted.json'))) await writeJson('deleted.json', { invoices: {}, customers: {}, inventory: {} });
    }

    // First run after the Customers list was added: build it from past bills
    // (newest details win), so existing customers are not lost.
    async function customersFromInvoices() {
      const seen = new Map();
      const newestFirst = [...(await loadInvoices()).values()]
        .sort((a, b) => String(b.date).localeCompare(String(a.date)));
      for (const inv of newestFirst) {
        const key = String(inv.name || '').trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.set(key, { id: `cust-${seen.size + 1}`, name: inv.name.trim(), phone: inv.phone || '', address: inv.address || '' });
      }
      return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
    }

    // ---- deletions are remembered so sync can pass them on ----
    async function getTombstones() {
      const t = await readJson('deleted.json', {});
      return { invoices: {}, customers: {}, inventory: {}, ...t };
    }

    async function addTombstones(kind, keys) {
      if (!keys.length) return;
      const t = await getTombstones();
      const at = nowIso();
      for (const k of keys) t[kind][k] = at;
      await writeJson('deleted.json', t);
    }

    // Save a list (inventory / customers), stamping changed rows and
    // remembering removed ones.
    async function saveList(file, kind, list) {
      const before = new Map((await readJson(file, [])).map((x) => [x.id, x]));
      const at = nowIso();
      const next = list.map((x) => {
        const old = before.get(x.id);
        return old && sameIgnoringStamp(old, x) ? { ...x, updatedAt: old.updatedAt } : { ...x, updatedAt: at };
      });
      const ids = new Set(next.map((x) => x.id));
      await writeJson(file, next);
      await addTombstones(kind, [...before.keys()].filter((id) => !ids.has(id)));
      return next;
    }

    // The phone app ships with a price list (seed.json, made when the APK is
    // built). Load it once, on a device that has no price-list items yet, so a
    // new phone works without a sync. Items keep the computer's ids and edit
    // times, so a later sync merges with them instead of duplicating.
    async function seedInventory(seed) {
      const items = (seed && seed.inventory) || [];
      const current = await readJson('inventory.json', []);
      if (!items.length || current.some((i) => i.itemKey)) return false;
      const ids = new Set(items.map((i) => i.id));
      const untouchedDefault = (i) => DEFAULT_IDS.has(i.id) && !Number(i.price) && !i.updatedAt;
      const own = current.filter((i) => !ids.has(i.id) && !untouchedDefault(i));
      await writeJson('inventory.json', [...items, ...own]);
      const settings = await getSettings();
      if (seed.margins && !settings.margins) await saveSettings({ margins: seed.margins });
      return true;
    }

    const getCustomers = () => readJson('customers.json', []);
    const saveCustomers = (list) => saveList('customers.json', 'customers', list);
    const getInventory = () => readJson('inventory.json', []);
    const saveInventory = (items) => saveList('inventory.json', 'inventory', items);
    const getPurchases = () => readJson('purchases.json', []);
    const savePurchases = (list) => writeJson('purchases.json', list).then(() => list);

    async function getSettings() {
      return { ...defaultSettings, ...(await readJson('settings.json', {})) };
    }

    async function saveSettings(settings) {
      await writeJson('settings.json', { ...(await getSettings()), ...settings });
      return getSettings();
    }

    async function listInvoices() {
      return [...(await loadInvoices()).values()];
    }

    // Next number = highest number already used with this prefix + 1. Derived
    // from the files, so it stays right after a reinstall or a sync.
    async function nextNumberFor(type) {
      const s = await getSettings();
      const prefix = type === 'estimate' ? s.estimatePrefix : s.invoicePrefix;
      const invoices = await loadInvoices();
      let max = 0;
      for (const n of invoices.keys()) {
        if (!n.startsWith(prefix)) continue;
        const rest = n.slice(prefix.length);
        if (/^\d+$/.test(rest)) max = Math.max(max, Number(rest));
      }
      let seq = max + 1;
      const fmt = (q) => `${prefix}${String(q).padStart(4, '0')}`;
      while (invoices.has(fmt(seq))) seq += 1;
      return { seq, number: fmt(seq) };
    }

    async function peekNextNumber(type = 'invoice') {
      return (await nextNumberFor(type)).number;
    }

    async function getInvoice(number) {
      return (await loadInvoices()).get(number) || null;
    }

    async function writeInvoice(record) {
      await writeJson(fileFor(record.number), record);
      (await loadInvoices()).set(record.number, record);
    }

    async function saveInvoice(invoice) {
      const now = nowIso();
      const record = { ...invoice, type: typeOf(invoice), updatedAt: now };
      if (!record.number) {
        const { seq, number } = await nextNumberFor(record.type);
        Object.assign(record, { seq, number, createdAt: now });
      }
      record.uid ||= newId('inv');
      await writeInvoice(record);
      return record;
    }

    async function deleteInvoice(number) {
      await fsx.remove(fileFor(number));
      (await loadInvoices()).delete(number);
      await addTombstones('invoices', [number]);
    }

    // ---- sync ----
    // Everything another device needs to merge with us.
    async function snapshot() {
      const invoices = [];
      for (const inv of await listInvoices()) {
        // Older bills get a permanent id the first time they are synced, so
        // two different bills that happen to share a number are detected.
        if (!inv.uid) await writeInvoice({ ...inv, uid: newId('inv') });
        invoices.push((await loadInvoices()).get(inv.number));
      }
      const settings = await getSettings();
      const shop = Object.fromEntries(SHOP_FIELDS.map((k) => [k, settings[k]]));
      return {
        invoices,
        customers: await getCustomers(),
        inventory: await getInventory(),
        purchases: await getPurchases(),
        tombstones: await getTombstones(),
        shop,
      };
    }

    // Replace local data with a merged snapshot (see sync.js).
    async function applySnapshot(merged, { takeShop = false } = {}) {
      const local = await loadInvoices();
      const keep = new Set(merged.invoices.map((i) => i.number));
      for (const number of [...local.keys()]) {
        if (!keep.has(number)) {
          await fsx.remove(fileFor(number));
          local.delete(number);
        }
      }
      for (const inv of merged.invoices) {
        const cur = local.get(inv.number);
        if (!cur || JSON.stringify(cur) !== JSON.stringify(inv)) await writeInvoice(inv);
      }
      await writeJson('customers.json', merged.customers);
      await writeJson('inventory.json', merged.inventory);
      if (Array.isArray(merged.purchases)) await writeJson('purchases.json', merged.purchases);
      await writeJson('deleted.json', merged.tombstones);
      if (takeShop && merged.shop) await saveSettings(merged.shop);
    }

    return {
      init,
      getSettings,
      saveSettings,
      getInventory,
      saveInventory,
      seedInventory,
      getCustomers,
      saveCustomers,
      getPurchases,
      savePurchases,
      listInvoices,
      peekNextNumber,
      getInvoice,
      saveInvoice,
      deleteInvoice,
      snapshot,
      applySnapshot,
    };
  }

  return { createStorage, DEFAULT_INVENTORY, DEFAULT_SETTINGS, SHOP_FIELDS };
});
