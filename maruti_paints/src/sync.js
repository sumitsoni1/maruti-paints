// Two-way merge of a computer's data with a phone's data.
// Rules:
//  - Records are matched by invoice number / customer id / item id.
//  - The most recently edited copy wins (updatedAt). On a tie the computer wins.
//  - A deletion wins over any copy edited before it was deleted.
//  - Two *different* invoices with the same number (e.g. two computers both
//    using "MP-") are never merged: the sync stops and reports them.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Sync = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const stamp = (r) => String((r && (r.updatedAt || r.createdAt)) || '');

  function mergeTombstones(a = {}, b = {}) {
    const out = {};
    for (const kind of ['invoices', 'customers', 'inventory', 'purchases']) {
      out[kind] = { ...(a[kind] || {}) };
      for (const [k, at] of Object.entries((b[kind]) || {})) {
        if (!out[kind][k] || at > out[kind][k]) out[kind][k] = at;
      }
    }
    return out;
  }

  // Merge two lists keyed by `key`. `comp` = computer side (wins ties).
  function mergeRecords(comp, phone, key, deleted, conflictCheck) {
    const byKey = new Map();
    const conflicts = [];
    for (const [side, list] of [['comp', comp], ['phone', phone]]) {
      for (const r of list || []) {
        const k = r[key];
        if (!byKey.has(k)) byKey.set(k, {});
        byKey.get(k)[side] = r;
      }
    }
    const merged = [];
    for (const [k, { comp: c, phone: p }] of byKey) {
      const tomb = deleted[k];
      const alive = [c, p].filter((r) => r && (!tomb || stamp(r) > tomb));
      if (!alive.length) continue;
      if (alive.length === 2 && conflictCheck && conflictCheck(alive[0], alive[1])) {
        conflicts.push(k);
        continue;
      }
      merged.push(alive.length === 1 ? alive[0] : (stamp(p) > stamp(c) ? p : c));
    }
    return { merged, conflicts };
  }

  const differentInvoice = (a, b) => a.uid && b.uid && a.uid !== b.uid;

  function mergeSnapshots(comp, phone) {
    const tombstones = mergeTombstones(comp.tombstones, phone.tombstones);
    const inv = mergeRecords(comp.invoices, phone.invoices, 'number', tombstones.invoices, differentInvoice);
    const cust = mergeRecords(comp.customers, phone.customers, 'id', tombstones.customers);
    const items = mergeRecords(comp.inventory, phone.inventory, 'id', tombstones.inventory);
    const purch = mergeRecords(comp.purchases || [], phone.purchases || [], 'id', tombstones.purchases || {});

    const has = (list, r, key) => list.some((x) => x[key] === r[key] && stamp(x) === stamp(r));
    const merged = {
      invoices: inv.merged.sort((a, b) => String(a.number).localeCompare(String(b.number))),
      customers: cust.merged,
      inventory: items.merged,
      purchases: purch.merged,
      tombstones,
      shop: comp.shop,
    };
    const stats = {
      toComputer: merged.invoices.filter((r) => !has(comp.invoices || [], r, 'number')).length,
      toPhone: merged.invoices.filter((r) => !has(phone.invoices || [], r, 'number')).length,
    };
    return { merged, conflicts: inv.conflicts, stats };
  }

  return { mergeSnapshots };
});
