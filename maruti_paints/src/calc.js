// Invoice maths and report aggregation, shared by the app window and the tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Calc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const norm = (s) => String(s || '').trim().toLowerCase();
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const num = (v) => Number(v) || 0;

  // Prices are excluding GST. GST is charged per line at its own rate and
  // split equally into CGST/SGST.
  function computeLine(line) {
    const amount = round2(num(line.price) * num(line.qty));
    const gst = round2((amount * num(line.gstRate)) / 100);
    const cgst = round2(gst / 2);
    const sgst = round2(gst - cgst);
    return { amount, gst, cgst, sgst };
  }

  // Total is exact to the paisa (no rounding to the rupee).
  function computeTotals(lines) {
    let subtotal = 0, cgst = 0, sgst = 0;
    const byRate = {};
    for (const line of lines) {
      const c = computeLine(line);
      subtotal += c.amount;
      cgst += c.cgst;
      sgst += c.sgst;
      if (!c.amount) continue;
      const rate = num(line.gstRate);
      const slab = (byRate[rate] ||= { rate, taxable: 0, cgst: 0, sgst: 0 });
      slab.taxable = round2(slab.taxable + c.amount);
      slab.cgst = round2(slab.cgst + c.cgst);
      slab.sgst = round2(slab.sgst + c.sgst);
    }
    subtotal = round2(subtotal);
    cgst = round2(cgst);
    sgst = round2(sgst);
    return {
      subtotal,
      cgst,
      sgst,
      gst: round2(cgst + sgst),
      total: round2(subtotal + cgst + sgst),
      slabs: Object.values(byRate).sort((a, b) => a.rate - b.rate),
    };
  }

  const inRange = (date, from, to) => (!from || date >= from) && (!to || date <= to);

  // Everything the Reports tab shows for a date range (ISO yyyy-mm-dd, inclusive).
  function summarize(invoices, from, to) {
    const sales = invoices.filter((i) => i.type !== 'estimate' && inRange(i.date, from, to));
    const r = { count: sales.length, taxable: 0, cgst: 0, sgst: 0, total: 0 };
    const slabs = {}, hsn = {}, items = {};

    for (const inv of sales) {
      const t = computeTotals(inv.lines);
      r.taxable += t.subtotal;
      r.cgst += t.cgst; r.sgst += t.sgst; r.total += t.total;

      for (const line of inv.lines) {
        const c = computeLine(line);
        if (!c.amount && !num(line.qty)) continue;
        const rate = num(line.gstRate);
        const s = (slabs[rate] ||= { rate, taxable: 0, cgst: 0, sgst: 0 });
        s.taxable += c.amount; s.cgst += c.cgst; s.sgst += c.sgst;

        const hk = `${line.hsn || ''}|${rate}|${line.unit || ''}`;
        const h = (hsn[hk] ||= { hsn: line.hsn || '', rate, unit: line.unit || '', qty: 0, taxable: 0, cgst: 0, sgst: 0, items: new Set() });
        h.qty += num(line.qty); h.taxable += c.amount; h.cgst += c.cgst; h.sgst += c.sgst;
        h.items.add(line.item);

        const ik = `${line.item}|${line.unit || ''}`;
        const it = (items[ik] ||= { item: line.item, unit: line.unit || '', qty: 0, taxable: 0 });
        it.qty += num(line.qty); it.taxable += c.amount;
      }
    }

    const fix = (o) => {
      for (const k of Object.keys(o)) if (typeof o[k] === 'number') o[k] = round2(o[k]);
      return o;
    };
    fix(r);
    r.gst = round2(r.cgst + r.sgst);
    r.slabs = Object.values(slabs).map(fix).sort((a, b) => a.rate - b.rate);
    r.hsn = Object.values(hsn)
      .map((h) => fix({ ...h, items: [...h.items].join(', ') }))
      .sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate);
    r.items = Object.values(items).map(fix).sort((a, b) => b.taxable - a.taxable);
    return r;
  }

  // Indian numbering: 12,34,567.00
  function formatINR(n) {
    return Number(n || 0).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  function twoDigits(n) {
    if (n < 20) return ONES[n];
    return `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`;
  }

  function threeDigits(n) {
    const h = Math.floor(n / 100), rest = n % 100;
    return [h ? `${ONES[h]} Hundred` : '', rest ? twoDigits(rest) : ''].filter(Boolean).join(' ');
  }

  // Rupees (crore / lakh / thousand) and paise in words.
  function amountInWords(n) {
    const paiseTotal = Math.round(Math.abs(Number(n) || 0) * 100);
    let v = Math.floor(paiseTotal / 100);
    const paise = paiseTotal % 100;
    const parts = [];
    const crore = Math.floor(v / 1e7); v %= 1e7;
    const lakh = Math.floor(v / 1e5); v %= 1e5;
    const thousand = Math.floor(v / 1e3); v %= 1e3;
    if (crore) parts.push(`${crore >= 100 ? threeDigits(crore) : twoDigits(crore)} Crore`);
    if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
    if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
    if (v) parts.push(threeDigits(v));
    const rupees = `Rupees ${parts.join(' ') || 'Zero'}`;
    return paise ? `${rupees} and ${twoDigits(paise)} Paise Only` : `${rupees} Only`;
  }

  // Quote a value for CSV (Excel-safe).
  function csvRow(values) {
    return values.map((v) => {
      const s = String(v ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',');
  }

  // Minimal RFC 4180 CSV parser (handles quotes, commas and newlines in quotes).
  function parseCsv(text) {
    const rows = [];
    let row = [], field = '', quoted = false;
    text = String(text).replace(/^\ufeff/, '');
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') quoted = false;
        else field += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim() !== ''));
  }

  // Merge rows from an inventory CSV into the item list. Header names are
  // matched loosely so a hand-made Excel sheet works. Same name => update.
  function mergeInventoryCsv(items, text) {
    const rows = parseCsv(text);
    if (!rows.length) throw new Error('The file is empty');
    const head = rows[0].map((h) => h.toLowerCase().replace(/[^a-z%]/g, ''));
    // An exact header wins over a prefix match, so "Item Key" or "Price List"
    // never stand in for "Item" or "Price".
    const col = (...names) => {
      const exact = head.findIndex((h) => names.includes(h));
      return exact >= 0 ? exact : head.findIndex((h) => names.some((n) => h.startsWith(n)) && !['itemkey', 'pricelist'].includes(h));
    };
    const idx = {
      name: col('item', 'name', 'product'),
      brand: col('brand', 'company'),
      hsn: col('hsn'),
      unit: col('unit', 'uom'),
      price: col('price', 'rate'),
      gstRate: col('gst', 'tax'),
    };
    if (idx.name < 0) throw new Error('No "Item" column found in the first row');

    const result = items.map((i) => ({ ...i }));
    const byName = new Map(result.map((i) => [i.name.trim().toLowerCase(), i]));
    let added = 0, updated = 0, skipped = 0;
    for (const r of rows.slice(1)) {
      const get = (k) => (idx[k] >= 0 ? String(r[idx[k]] ?? '').trim() : '');
      const name = get('name');
      if (!name) { skipped++; continue; }
      const fields = {};
      for (const k of ['brand', 'hsn', 'unit']) if (get(k)) fields[k] = get(k);
      const price = get('price').replace(/[₹,\s]/g, '');
      if (price !== '' && !isNaN(Number(price))) fields.price = Number(price);
      const gst = get('gstRate').replace(/[%\s]/g, '');
      if (gst !== '' && !isNaN(Number(gst))) fields.gstRate = Number(gst);

      const existing = byName.get(name.toLowerCase());
      if (existing) { Object.assign(existing, fields); updated++; }
      else {
        const item = { id: `item-${Date.now()}-${result.length}`, name, brand: '', hsn: '', unit: 'Piece', price: 0, gstRate: 18, ...fields };
        result.push(item);
        byName.set(name.toLowerCase(), item);
        added++;
      }
    }
    return { items: result, added, updated, skipped };
  }

  // ---- structured catalogue (company price lists) ----
  // A catalogue item is one product + shade + pack size from a price list,
  // matched across price lists by its itemKey. Its selling price is the dealer
  // price plus the category's margin, unless the price was set by hand.
  const CATALOGUE_COLUMNS = {
    itemKey: 'itemkey', brand: 'brand', priceList: 'pricelist', effectiveFrom: 'effectivefrom',
    category: 'category', productCode: 'productcode', product: 'product', shadeCode: 'shadecode',
    shades: 'shades', pack: 'pack', unit: 'unit', dealerPrice: 'dealerprice', hsn: 'hsn', gstRate: 'gst%',
    name: 'item', price: 'sellingprice', priceManual: 'customprice',
  };
  const normHead = (h) => h.toLowerCase().replace(/[^a-z%]/g, '');

  function isCatalogueCsv(text) {
    const head = (parseCsv(String(text).split(/\r?\n/, 1)[0])[0] || []).map(normHead);
    return head.includes('itemkey') && head.includes('dealerprice');
  }

  const isCatalogueItem = (item) => Boolean(item && item.itemKey);

  function marginFor(item, margins = {}) {
    const own = (margins.byCategory || {})[item.category];
    return Number(own ?? margins.default ?? 0) || 0;
  }

  const sellingPrice = (dealerPrice, margin) => round2(num(dealerPrice) * (1 + num(margin) / 100));

  // Bill name: product, shade, pack. A short shade description is used when
  // there is one ("White", "SN 2"); a long shade group shows its code ("Gr-1").
  function catalogueItemName(row) {
    const shades = String(row.shades || '').trim();
    const code = String(row.shadeCode || '').trim();
    const longCode = code.length >= 10; // tool item codes: the description is the name
    const shade = longCode || (shades && !shades.includes(',') && shades.length <= 32) ? shades : code || shades;
    return [row.product, shade, row.pack].map((s) => String(s || '').trim()).filter(Boolean).join(', ');
  }

  // Pack sizes in one unit so 200 ml < 1 L < 4 L.
  function packOrder(pack) {
    const m = String(pack || '').match(/^([\d.]+)\s*(ml|L|g|kg)/);
    if (!m) return 0;
    return Number(m[1]) * ({ ml: 1, L: 1000, g: 1, kg: 1000 })[m[2]];
  }

  function parseCatalogueCsv(text) {
    const rows = parseCsv(text);
    if (!rows.length) throw new Error('The file is empty');
    const head = rows[0].map(normHead);
    const idx = Object.fromEntries(Object.entries(CATALOGUE_COLUMNS).map(([k, h]) => [k, head.indexOf(h)]));
    return rows.slice(1).map((r) => {
      const get = (k) => (idx[k] >= 0 ? String(r[idx[k]] ?? '').trim() : '');
      const amount = (k) => {
        const v = get(k).replace(/[₹,%\s]/g, '');
        return v !== '' && !isNaN(Number(v)) ? Number(v) : null;
      };
      return {
        itemKey: get('itemKey'), brand: get('brand'), priceList: get('priceList'), effectiveFrom: get('effectiveFrom'),
        category: get('category'), productCode: get('productCode'), product: get('product'),
        shadeCode: get('shadeCode'), shades: get('shades'), pack: get('pack'), unit: get('unit'),
        dealerPrice: amount('dealerPrice'), hsn: get('hsn'), gstRate: amount('gstRate'),
        name: get('name'), price: amount('price'), priceManual: /^(yes|y|true|1)$/i.test(get('priceManual')),
      };
    });
  }

  // Merge a price list into the inventory. Items are matched by itemKey:
  // dealer price, names and price list are updated; a hand-set selling price
  // and the item's own HSN / GST are kept. Rows without an itemKey (your own
  // items, from an exported sheet) are matched by name.
  function mergeCatalogue(items, rows, margins = {}) {
    const result = items.map((i) => ({ ...i }));
    const byKey = new Map(result.filter(isCatalogueItem).map((i) => [i.itemKey, i]));
    const byName = new Map(result.map((i) => [norm(i.name), i]));
    const seen = new Set();
    const stats = { added: 0, updated: 0, priceUp: 0, priceDown: 0, unchanged: 0, skipped: 0 };

    const uniqueName = (row, self) => {
      const taken = (n) => { const o = byName.get(norm(n)); return o && o !== self; };
      let name = row.name || catalogueItemName(row);
      if (taken(name) && row.shadeCode) name = `${name} (${row.shadeCode})`;
      if (taken(name) && row.productCode) name = `${name} [${row.productCode}]`;
      return name;
    };

    for (const row of rows) {
      if (!row.itemKey) {
        const name = row.name || row.product;
        if (!name) { stats.skipped++; continue; }
        const fields = {};
        for (const k of ['brand', 'hsn', 'unit']) if (row[k]) fields[k] = row[k];
        if (row.price != null) fields.price = row.price;
        if (row.gstRate != null) fields.gstRate = row.gstRate;
        const existing = byName.get(norm(name));
        if (existing) { Object.assign(existing, fields); stats.updated++; }
        else {
          const item = { id: `item-${Date.now()}-${result.length}`, name, brand: '', hsn: '', unit: 'Piece', price: 0, gstRate: 18, ...fields };
          result.push(item);
          byName.set(norm(name), item);
          stats.added++;
        }
        continue;
      }
      if (row.dealerPrice == null || seen.has(row.itemKey)) { stats.skipped++; continue; }
      seen.add(row.itemKey);

      const fields = {
        itemKey: row.itemKey, brand: row.brand, priceList: row.priceList, effectiveFrom: row.effectiveFrom,
        category: row.category || 'Others', productCode: row.productCode, product: row.product,
        shadeCode: row.shadeCode, shades: row.shades, pack: row.pack, dealerPrice: row.dealerPrice,
      };
      let item = byKey.get(row.itemKey);
      if (item) {
        if (row.dealerPrice > num(item.dealerPrice)) stats.priceUp++;
        else if (row.dealerPrice < num(item.dealerPrice)) stats.priceDown++;
        else stats.unchanged++;
        byName.delete(norm(item.name));
        Object.assign(item, fields);
        if (row.price != null && row.priceManual) Object.assign(item, { price: row.price, priceManual: true });
        stats.updated++;
      } else {
        item = {
          id: `cat-${row.itemKey}`, ...fields, unit: row.unit || 'Piece',
          hsn: row.hsn, gstRate: row.gstRate ?? 18, priceManual: Boolean(row.priceManual && row.price != null),
        };
        if (item.priceManual) item.price = row.price;
        result.push(item);
        byKey.set(row.itemKey, item);
        stats.added++;
      }
      item.name = uniqueName(row, item);
      byName.set(norm(item.name), item);
      if (!item.priceManual) item.price = sellingPrice(item.dealerPrice, marginFor(item, margins));
    }
    const notInList = result.filter((i) => isCatalogueItem(i) && !seen.has(i.itemKey)).length;
    return { items: result, ...stats, notInList };
  }

  // Recalculate selling prices after a margin change (hand-set prices kept).
  function applyMargins(items, margins, category = null) {
    return items.map((i) => (isCatalogueItem(i) && !i.priceManual && (category == null || i.category === category)
      ? { ...i, price: sellingPrice(i.dealerPrice, marginFor(i, margins)) }
      : i));
  }

  const CATALOGUE_EXPORT_HEAD = ['Item Key', 'Brand', 'Price List', 'Effective From', 'Category', 'Product Code', 'Product',
    'Shade Code', 'Shades', 'Pack', 'Unit', 'Dealer Price', 'Item', 'Selling Price', 'Custom Price', 'HSN', 'GST%'];

  function catalogueExportRows(items) {
    return [CATALOGUE_EXPORT_HEAD, ...items.map((i) => [
      i.itemKey || '', i.brand || '', i.priceList || '', i.effectiveFrom || '', i.category || '', i.productCode || '',
      i.product || '', i.shadeCode || '', i.shades || '', i.pack || '', i.unit || '', i.dealerPrice ?? '',
      i.name, i.price, i.priceManual ? 'Yes' : '', i.hsn || '', i.gstRate,
    ])];
  }

  // WhatsApp wants digits with country code; Indian 10-digit numbers get 91.
  function whatsappNumber(phone) {
    let d = String(phone || '').replace(/\D/g, '');
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    if (d.length === 10) return `91${d}`;
    return d.length >= 11 ? d : '';
  }

  return {
    parseCsv, mergeInventoryCsv, whatsappNumber,
    isCatalogueCsv, isCatalogueItem, parseCatalogueCsv, mergeCatalogue, applyMargins, marginFor, sellingPrice,
    catalogueItemName, packOrder, catalogueExportRows,
    round2, computeLine, computeTotals, summarize,
    formatINR, amountInWords, csvRow,
  };
});
