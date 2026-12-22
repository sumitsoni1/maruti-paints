/* global Calc */
const {
  computeLine, computeTotals, summarize, formatINR, amountInWords, csvRow, mergeInventoryCsv, whatsappNumber,
  isCatalogueCsv, isCatalogueItem, parseCatalogueCsv, mergeCatalogue, applyMargins, marginFor, sellingPrice,
  packOrder, catalogueExportRows,
} = Calc;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const rupees = (n) => `₹ ${formatINR(n)}`;
// CGST and SGST are each half of the GST rate (sale within the state), so the
// two columns are linked: editing either one sets the GST rate for both.
const halfGst = (rate) => (rate === '' || rate == null || isNaN(Number(rate)) ? '' : Calc.round2(Number(rate) / 2));
const gstFromHalf = (v) => (v === '' ? '' : Calc.round2(Number(v) * 2));
const TAX_FIELDS = { cgstRate: 'sgstRate', sgstRate: 'cgstRate' };
// A price box value with two decimals ("2612.80"); blank stays blank.
const money = (v) => (v === '' || v == null || isNaN(Number(v)) ? '' : Number(v).toFixed(2));
const norm = (s) => String(s || '').trim().toLowerCase();
const invoiceTotal = (inv) => computeTotals(inv.lines || []).total;

const UNITS = ['Litre', 'ml', 'Kg', 'Gram', 'Piece', 'Box', 'Bucket', 'Can', 'Packet', 'Bag', 'Roll', 'Sheet', 'Set', 'Pair', 'Metre'];

// Unit dropdown. A unit not in the list (e.g. from an imported sheet) is kept as an option.
function unitSelect(value, { blank = false } = {}) {
  const current = String(value || '');
  const units = current && !UNITS.some((u) => norm(u) === norm(current)) ? [current, ...UNITS] : UNITS;
  const options = units.map((u) => `<option${norm(u) === norm(current) ? ' selected' : ''}>${esc(u)}</option>`);
  if (blank) options.unshift(`<option value=""${current ? '' : ' selected'}>—</option>`);
  return `<select data-f="unit" aria-label="Unit">${options.join('')}</select>`;
}

const IS_MOBILE = window.api.platform === 'android';
document.body.classList.add(IS_MOBILE ? 'is-mobile' : 'is-desktop');
// "Maruti Paint (New)" phone app: Billing and Inventory in a bottom bar,
// everything else under Profile. The classic app and the desktop keep the tabs.
const IS_V2 = IS_MOBILE && window.APP_FLAVOR === 'modern';
document.body.classList.toggle('layout-v2', IS_V2);
if (IS_MOBILE) {
  $('#btn-sync').textContent = 'Sync';
  $('#btn-pdf').textContent = 'Share PDF';
  $('#btn-pdf').classList.add('primary');
  $('#sync-title').textContent = 'Sync with computer';
  $('#inv-name').placeholder = 'Customer name';
  $('#bill-hint').textContent = 'Prices exclude GST. Tap Search item to find a product by name, colour or code, then tap a pack size to add it.';
}

const state = {
  settings: {},
  inventory: [],
  customers: [],
  invoices: [],
  purchases: [],
  purchaseDraft: null,
  invoice: null,
  dirty: false,
  nextNumbers: { invoice: '', estimate: '' },
  historyFilter: 'all',
  editingIdx: null,
  inventoryDraft: null,
  editingNew: false,
  inventorySort: { field: null, dir: 'asc' },
  purchasesSort: { field: null, dir: 'asc' },
};

// Shared helpers for click-to-sort on table headers.
function cycleSort(cur, field) {
  if (cur.field !== field) return { field, dir: 'asc' };
  if (cur.dir === 'asc') return { field, dir: 'desc' };
  return { field: null, dir: 'asc' }; // third click clears sort
}

function sortArrow(cur, field) {
  if (cur.field !== field) return '';
  return cur.dir === 'asc' ? ' ↑' : ' ↓';
}

function compareValues(a, b, dir) {
  const aEmpty = a === '' || a == null;
  const bEmpty = b === '' || b == null;
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;   // empties always to the bottom
  if (bEmpty) return -1;
  if (typeof a === 'number' && typeof b === 'number') return (a - b) * (dir === 'desc' ? -1 : 1);
  return String(a).localeCompare(String(b)) * (dir === 'desc' ? -1 : 1);
}

function applyHeaderSortMarkers(table, cur) {
  const ths = table.querySelectorAll('thead th[data-sort]');
  ths.forEach((th) => {
    const field = th.dataset.sort;
    const base = th.dataset.label || th.textContent.replace(/[↑↓]\s*$/, '').trim();
    th.dataset.label = base;
    th.textContent = base + sortArrow(cur, field);
    th.classList.toggle('sorted', cur.field === field);
  });
}

// ---------- helpers ----------
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => isoDate(new Date());

function displayDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}

let toastTimer;
function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 5000 : 2400);
}

async function run(fn) {
  try {
    return await fn();
  } catch (err) {
    toast(err.message, true);
    throw err;
  }
}

// Debounced auto-save used by the Inventory and Customers tables.
function autoSaver(noteSel, save) {
  let timer;
  return () => {
    clearTimeout(timer);
    $(noteSel).textContent = 'Saving…';
    timer = setTimeout(async () => {
      await run(save);
      $(noteSel).textContent = 'All changes saved';
    }, 400);
  };
}

// ---------- tabs ----------
const TAB_RENDER = {
  profile: () => renderProfile(),
  history: () => renderHistory(),
  customers: () => renderCustomers(),
  reports: () => renderReports(),
  purchases: () => renderPurchases(),
};

function showTab(name) {
  $$('.tab, .bottom-nav [data-tab]').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
  $('#btn-profile').classList.toggle('active', V2_SUBPAGES.includes(name) || name === 'profile');
  if (IS_V2) window.scrollTo(0, 0);
  TAB_RENDER[name]?.();
}

$$('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));

// ---------- "Maruti Paint (New)": bottom bar, Profile and its pages ----------
// History, Customers, Reports and Settings open from Profile (History also
// from Billing's "Past bills") and get a back arrow to where they came from.
const V2_SUBPAGES = ['history', 'customers', 'reports', 'settings'];
const SAMPLE_GSTIN = '10ABCDE1234F1Z5'; // the placeholder printed until the real one is entered
let v2ReturnTo = 'profile';

function openSubpage(name, from = 'profile') {
  v2ReturnTo = from;
  $$('.v2-back').forEach((b) => { b.textContent = from === 'invoice' ? '‹ Billing' : '‹ Profile'; });
  showTab(name);
}

if (IS_V2) {
  for (const name of V2_SUBPAGES) {
    $(`#tab-${name}`).insertAdjacentHTML('afterbegin', '<button class="v2-back">‹ Profile</button>');
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('.v2-back')) showTab(v2ReturnTo);
  });
  $('.bottom-nav [data-tab="invoice"]').classList.add('active');
}
$$('.bottom-nav [data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
$('#btn-profile').addEventListener('click', () => showTab('profile'));
$('#btn-past-bills').addEventListener('click', () => openSubpage('history', 'invoice'));

function timeAgo(iso) {
  const mins = Math.round((Date.now() - new Date(iso)) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
  return `${Math.round(mins / 60 / 24)} days ago`;
}

function lastSync() {
  try { return localStorage.getItem('maruti.lastSync'); } catch { return null; }
}

const initials = (name) => String(name || 'MP').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

function renderProfile() {
  const s = state.settings;
  $('#pf-name').textContent = s.shopName || 'Maruti Paint';
  $('#pf-logo').textContent = initials(s.shopName);
  $('#pf-sub').textContent = [s.gstin && `GSTIN ${s.gstin}`, s.phone].filter(Boolean).join(' · ');
  $('#pf-warn').hidden = Boolean(s.gstin) && s.gstin !== SAMPLE_GSTIN;
  const synced = lastSync();
  $('#pf-sync-text').textContent = synced ? `⟳ Synced with computer ${timeAgo(synced)}` : '⟳ Not synced with the computer yet';
  $('#pf-customers').textContent = state.customers.length;
  const [from, to] = periodRange('month');
  $('#pf-sales').textContent = rupees(summarize(state.invoices, from, to).total);
  const bills = state.invoices.length;
  $('#pf-bills').textContent = bills ? `${bills} bill${bills === 1 ? '' : 's'}` : '';
}

$('#tab-profile').addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]')?.dataset.go;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (go === 'appearance') {
    openSubpage('settings');
    $('#appearance-card').scrollIntoView({ block: 'start' });
  } else if (go) openSubpage(go);
  else if (act === 'import') $('#btn-import-items').click();
  else if (act === 'export') $('#btn-export-items').click();
  else if (act === 'sync') openSync();
});
$('#pf-sync').addEventListener('click', () => openSync());

async function refreshInvoices() {
  state.invoices = await run(() => window.api.listInvoices());
}

// ---------- customers: model ----------
function customersNamed(name) {
  const key = norm(name);
  return key ? state.customers.filter((c) => norm(c.name) === key) : [];
}

// Bills belonging to a customer: linked by id, or (older bills) by name.
function billsOf(c) {
  return state.invoices.filter((inv) => (inv.customerId
    ? inv.customerId === c.id
    : norm(inv.name) === norm(c.name)));
}

// Find or create the customer for a bill being saved, keeping their
// phone/address up to date with what was typed on the bill.
async function upsertCustomerFor(inv) {
  let c = state.customers.find((x) => x.id === inv.customerId);
  if (!c) {
    const sameName = customersNamed(inv.name);
    c = sameName.find((x) => inv.phone && x.phone === inv.phone)
      || (sameName.length === 1 && (!inv.phone || !sameName[0].phone) ? sameName[0] : null);
  }
  if (!c) {
    c = { id: `cust-${Date.now()}`, name: inv.name, phone: '', address: '' };
    state.customers.push(c);
  }
  if (inv.phone) c.phone = inv.phone;
  if (inv.address) c.address = inv.address;
  state.customers = await window.api.saveCustomers(state.customers);
  return c.id;
}

// ---------- billing: model ----------
function emptyLine() {
  return { item: '', shade: '', hsn: '', unit: '', price: '', qty: '', gstRate: '' };
}

function blankInvoice(type = 'invoice', customer = null) {
  return {
    number: null, type, date: today(),
    customerId: customer ? customer.id : null,
    name: customer ? customer.name : '',
    phone: customer ? customer.phone || '' : '',
    address: customer ? customer.address || '' : '',
    lines: [emptyLine()],
  };
}

function findInventoryItem(name) {
  const key = norm(name);
  return state.inventory.find((i) => norm(i.name) === key);
}

// Propagate a billing-line edit back to the Inventory row that matches by name.
// Only the fields the bill owns (price, unit, hsn, gstRate derived from CGST/SGST)
// are written; stock / purchased / sold are unaffected.
let syncTimer = null;
const _syncDirty = new Set();
function syncLineEditToInventory(line, field) {
  const invItem = findInventoryItem(line.item);
  if (!invItem) return;
  if (field === 'cgstRate' || field === 'sgstRate') invItem.gstRate = Number(line.gstRate);
  else if (field === 'price') invItem.price = Number(line.price) || 0;
  else if (field === 'unit') invItem.unit = line.unit;
  else if (field === 'hsn') invItem.hsn = String(line.hsn || '');
  _syncDirty.add(invItem.id);
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    const labels = [...state.inventory].filter((i) => _syncDirty.has(i.id)).map((i) => i.name).slice(0, 2).join(', ');
    _syncDirty.clear();
    run(saveInventoryNow).then(() => toast(`Inventory updated: ${labels}`));
  }, 1200);
}

// Pack-suffix detector for plain items — matches "100 ml", "4 LT", "20 L", "500 g", "5 kg" etc.
const PACK_SUFFIX = /\s*(\d+(?:\.\d+)?)\s*(ML|L|LT|LTR|LITRE|KG|G|GM|GMS)\s*$/i;

function normalizePackString(m) {
  const n = m[1];
  const u = m[2].toUpperCase();
  if (u === 'ML') return `${n} ml`;
  if (u === 'L' || u === 'LT' || u === 'LTR' || u === 'LITRE') return `${n} L`;
  if (u === 'KG') return `${n} kg`;
  return `${n} g`;
}

// The same product and shade in its other pack sizes, smallest first.
// For catalogue items, groups by (product, shadeCode, shades). For plain
// items, groups by base-name (name minus the pack-size suffix).
function packSizesOf(item) {
  if (!item) return [];
  if (isCatalogueItem(item)) {
    return state.inventory
      .filter((i) => isCatalogueItem(i) && i.product === item.product && i.productCode === item.productCode
        && i.shadeCode === item.shadeCode && i.shades === item.shades)
      .sort((a, b) => packOrder(a.pack) - packOrder(b.pack));
  }
  const nm = String(item.name || '');
  const m = nm.match(PACK_SUFFIX);
  if (!m) return [];
  const base = nm.slice(0, -m[0].length).trim();
  if (!base || base.length < 3) return [];
  const baseKey = norm(base);
  const variants = state.inventory
    .filter((i) => {
      const n = String(i.name || '');
      const mm = n.match(PACK_SUFFIX);
      if (!mm) return false;
      return norm(n.slice(0, -mm[0].length)) === baseKey;
    })
    .map((i) => {
      const mm = i.name.match(PACK_SUFFIX);
      return mm ? { ...i, pack: normalizePackString(mm) } : i;
    });
  if (variants.length < 2) return [];
  return variants.sort((a, b) => packOrder(a.pack) - packOrder(b.pack));
}

function packSwitch(line) {
  const item = findInventoryItem(line.item);
  const sizes = packSizesOf(item);
  if (sizes.length < 2) return '';
  const current = norm(item.name);
  const options = sizes.map((s) => {
    const isCurrent = s === item || norm(s.name) === current;
    return `<option value="${esc(s.name)}"${isCurrent ? ' selected' : ''}>${esc(s.pack)} · ₹${formatINR(s.price)}</option>`;
  });
  return `<select class="pack-switch" data-pack aria-label="Pack size">${options.join('')}</select>`;
}

// ---------- billing: render ----------
function setDirty(dirty) {
  state.dirty = dirty;
  const badge = $('#inv-status');
  if (dirty) {
    badge.textContent = 'Unsaved changes';
    badge.className = 'badge unsaved';
  } else {
    badge.textContent = state.invoice.number ? 'Saved' : '';
    badge.className = 'badge';
  }
}

function renderInvoiceHeader() {
  const inv = state.invoice;
  const isEstimate = inv.type === 'estimate';
  $$('#doc-type button').forEach((b) => {
    b.classList.toggle('active', b.dataset.type === inv.type);
    b.title = inv.number && b.dataset.type !== inv.type
      ? `Start a new ${b.dataset.type === 'estimate' ? 'estimate' : 'tax invoice'}` : '';
  });
  $('#doc-title').textContent = isEstimate ? 'Estimate' : 'Invoice';
  $('#inv-number').textContent = inv.number || state.nextNumbers[inv.type];
  $('#btn-convert').hidden = !(inv.number && isEstimate);
  $('#estimate-hint').hidden = !isEstimate;

  const refs = [];
  if (inv.fromEstimate) refs.push(`Created from estimate ${inv.fromEstimate}`);
  if (inv.convertedTo) refs.push(`Converted to invoice ${inv.convertedTo}`);
  $('#ref-note').textContent = refs.join(' · ');
  $('#ref-note').hidden = !refs.length;

  for (const f of ['date', 'name', 'phone', 'address']) $(`#inv-${f}`).value = inv[f] || '';
}

function renderLines() {
  $('#lines-body').innerHTML = state.invoice.lines.map((line, i) => {
    const c = computeLine(line);
    const taxCell = (f, label, amount) => `<td class="c-tax" data-label="${label}">
        <span class="tax-pct"><input data-f="${f}" class="num" type="number" inputmode="decimal" min="0" max="50" step="any" value="${esc(halfGst(line.gstRate))}"><i>%</i></span>
        <span class="tax-amt" data-${f}-amt>${c.amount ? `₹${formatINR(amount)}` : ''}</span>
      </td>`;
    return `
    <tr data-idx="${i}">
      <td class="c-idx">${i + 1}</td>
      <td class="c-item" data-label="Item">
        <input data-f="item" value="${esc(line.item)}" placeholder="Search item…" autocomplete="off"${IS_MOBILE ? ' readonly' : ''}>
        <div class="item-sub">
          <span data-pack-slot>${packSwitch(line)}</span>
          <span class="shade-tag" data-shade-tag>${shadeTag(line.shade)}</span>
        </div>
      </td>
      <td data-label="HSN"><input data-f="hsn" value="${esc(line.hsn)}"></td>
      <td data-label="Unit">${unitSelect(line.unit, { blank: true })}</td>
      <td data-label="Price ₹"><input data-f="price" class="num" type="number" inputmode="decimal" min="0" step="0.01" value="${esc(money(line.price))}"></td>
      <td data-label="Qty"><input data-f="qty" class="num" type="number" inputmode="decimal" min="0" step="any" value="${esc(line.qty)}"></td>
      ${taxCell('cgstRate', 'CGST', c.cgst)}
      ${taxCell('sgstRate', 'SGST', c.sgst)}
      <td class="c-num" data-label="Amount ₹" data-amount>${formatINR(c.amount)}</td>
      <td class="c-del"><button class="icon-btn" data-remove title="Remove line" aria-label="Remove line">×</button></td>
    </tr>`;
  }).join('');
}

// Refresh a line's amount and its CGST / SGST amounts after an edit.
function refreshLineAmounts(tr, line) {
  const c = computeLine(line);
  tr.querySelector('[data-amount]').textContent = formatINR(c.amount);
  tr.querySelector('[data-cgstRate-amt]').textContent = c.amount ? `₹${formatINR(c.cgst)}` : '';
  tr.querySelector('[data-sgstRate-amt]').textContent = c.amount ? `₹${formatINR(c.sgst)}` : '';
}

function renderTotals() {
  const t = computeTotals(state.invoice.lines);
  $('#t-subtotal').textContent = rupees(t.subtotal);
  $('#t-cgst').textContent = rupees(t.cgst);
  $('#t-sgst').textContent = rupees(t.sgst);
  $('#t-total').textContent = rupees(t.total);
  $('#t-words').textContent = t.total ? amountInWords(t.total) : '';
  const count = state.invoice.lines.filter((l) => !isBlankLine(l)).length;
  $('#bb-count').textContent = `${count} item${count === 1 ? '' : 's'}`;
  $('#bb-subtotal').textContent = rupees(t.subtotal);
  $('#bb-cgst').textContent = rupees(t.cgst);
  $('#bb-sgst').textContent = rupees(t.sgst);
  $('#bb-total').textContent = rupees(t.total);
}

// The bill bar repeats the totals while the totals card is off screen, so the
// amount is always visible at the counter.
new IntersectionObserver(([entry]) => {
  $('#bill-bar').hidden = entry.isIntersecting || !$('#tab-invoice').classList.contains('active');
}).observe($('.totals'));

function renderInvoice() {
  renderInvoiceHeader();
  renderLines();
  renderTotals();
  setDirty(state.dirty);
}

async function refreshNextNumbers() {
  const [invoice, estimate] = await Promise.all([
    window.api.nextInvoiceNumber('invoice'),
    window.api.nextInvoiceNumber('estimate'),
  ]);
  state.nextNumbers = { invoice, estimate };
  if (!state.invoice.number) $('#inv-number').textContent = state.nextNumbers[state.invoice.type];
}

function confirmDiscard() {
  return !state.dirty || confirm('This bill has unsaved changes. Discard them?');
}

function startNew(invoice) {
  state.invoice = invoice;
  state.dirty = false;
  renderInvoice();
  showTab('invoice');
}

function newInvoice(type = state.invoice?.type || 'invoice', customer = null) {
  if (!confirmDiscard()) return;
  startNew(blankInvoice(type, customer));
  $(customer ? '#lines-body [data-f="item"]' : '#inv-name').focus();
}

// Copy customer and items into a fresh, unsaved bill.
function cloneAsNew(type, extra = {}) {
  const src = state.invoice;
  const copy = blankInvoice(type);
  Object.assign(copy, {
    customerId: src.customerId || null,
    name: src.name, phone: src.phone, address: src.address,
    lines: src.lines.map((l) => ({ ...l })),
    ...extra,
  });
  return copy;
}

async function openInvoice(number) {
  if (!confirmDiscard()) return;
  const inv = await run(() => window.api.getInvoice(number));
  if (!inv) return toast('File not found', true);
  startNew({
    phone: '', type: 'invoice', customerId: null,
    ...inv,
    lines: inv.lines.length ? inv.lines.map((l) => ({ ...emptyLine(), ...l })) : [emptyLine()],
  });
}

// ---------- suggestions (item and customer search) ----------
// Our own list instead of the browser's: it shows only the best few matches,
// and on the phone it scrolls the field up so the list sits above the keyboard.
const SUGGEST_MAX = IS_MOBILE ? 3 : 6;
const ITEM_LIST_MAX = 100; // desktop item dropdown scrolls, so it can list a whole category
const suggestBox = document.createElement('ul');
suggestBox.id = 'suggest';
suggestBox.setAttribute('role', 'listbox');
suggestBox.hidden = true;
document.body.appendChild(suggestBox);
const suggest = { input: null, items: [], active: -1, onPick: null };

// Best matches first. Every typed word must appear (name or extra text); each
// scores by how well it matches the name: a whole word ("2" in "SN 2") beats
// the start of a word, which beats appearing inside one or only in the extra.
function matchScore(name, q, words) {
  const tokens = name.split(/[^a-z0-9.%]+/);
  let score = name.startsWith(q) ? -1 : 0;
  for (const w of words) {
    score += tokens.includes(w) ? 0 : tokens.some((t) => t.startsWith(w)) ? 1 : name.includes(w) ? 2 : 3;
  }
  return score;
}

const queryWords = (query) => norm(query).split(/\s+/).filter(Boolean);

function rankMatches(list, query, nameOf, extraOf, limit = SUGGEST_MAX) {
  const q = norm(query);
  const words = queryWords(query);
  if (!words.length) return [];
  const scored = [];
  for (const x of list) {
    const name = norm(nameOf(x));
    if (!name) continue;
    const hay = `${name} ${norm(extraOf(x))}`;
    if (!words.every((w) => hay.includes(w))) continue;
    scored.push({ x, score: matchScore(name, q, words), name });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name, 'en', { numeric: true }))
    .slice(0, limit)
    .map((r) => r.x);
}

const SUGGEST_SOURCES = {
  // One row per product + shade; the best-matching pack size is the one picked.
  // A shade group ("Gr-0: Ad Grey, Bus Green, …") is listed colour by colour
  // when the search names a colour, so "enamel bus green" shows Bus Green.
  item: {
    find: (q, limit = SUGGEST_MAX) => {
      const byCategory = categoryEntries(q);
      if (byCategory) return byCategory.slice(0, limit);
      const words = queryWords(q);
      const seen = new Set();
      const entries = [];
      for (const i of rankMatches(state.inventory, q, (x) => x.name,
        (x) => [x.brand, x.category, x.productCode, x.shadeCode, x.shades].join(' '), Infinity)) {
        const key = isCatalogueItem(i) ? [i.product, i.productCode, i.shadeCode, i.shades].join('|') : i.id;
        if (seen.has(key)) continue;
        seen.add(key);
        const colours = isCatalogueItem(i) && i.shades.includes(',') ? i.shades.split(',').map((c) => c.trim()).filter(Boolean) : [];
        const base = norm([groupLabel(i), i.brand, i.category, i.productCode, i.shadeCode].join(' '));
        if (!colours.length || words.every((w) => base.includes(w))) {
          entries.push({ item: i, label: groupLabel(i) });
          continue;
        }
        for (const colour of colours) {
          if (words.every((w) => base.includes(w) || norm(colour).includes(w))) {
            entries.push({ item: i, colour, label: `${i.product}, ${colour}` });
          }
        }
      }
      const nq = norm(q);
      return entries
        .map((e, order) => ({ ...e, score: matchScore(norm(e.label), nq, words), order }))
        .sort((a, b) => a.score - b.score || a.order - b.order)
        .slice(0, limit);
    },
    label: (e) => e.label,
    detail: (e) => {
      const i = e.item;
      if (!isCatalogueItem(i)) return [i.brand, i.unit, `₹${formatINR(i.price)}`].filter(Boolean).join(' · ');
      const sizes = packSizesOf(i);
      const head = [e.colour ? i.shadeCode : '', i.category].filter(Boolean);
      if (sizes.length < 2) return [...head, `₹${formatINR(i.price)}`].join(' · ');
      const prices = sizes.map((s) => Number(s.price) || 0);
      return [...head, sizes.map((s) => s.pack).join(' · '),
        `₹${formatINR(Math.min(...prices))} – ₹${formatINR(Math.max(...prices))}`].join(' · ');
    },
  },
  customer: {
    find: (q) => rankMatches(state.customers, q, (c) => c.name, (c) => c.phone),
    label: (c) => c.name,
    detail: (c) => [c.phone, (c.address || '').split('\n')[0]].filter(Boolean).join(' · '),
  },
};

function hideSuggest() {
  suggestBox.hidden = true;
  suggest.input?.removeAttribute('aria-expanded');
  Object.assign(suggest, { input: null, items: [], active: -1 });
}

function placeSuggest() {
  const input = suggest.input;
  if (!input || suggestBox.hidden) return;
  const r = input.getBoundingClientRect();
  const vv = window.visualViewport;
  const viewTop = vv ? vv.offsetTop : 0;
  const viewBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  // Below the field if the list fits there (or there is more room below),
  // otherwise above it. Its height is capped to the room on that side, so it
  // scrolls instead of running off the window (or behind the phone keyboard).
  const spaceBelow = viewBottom - r.bottom - 12;
  const spaceAbove = r.top - viewTop - 12;
  const natural = Math.min(suggestBox.scrollHeight, 480); // full list height, even while capped
  const below = spaceBelow >= natural || spaceBelow >= spaceAbove;
  suggestBox.style.maxHeight = `${Math.max(160, Math.min(480, below ? spaceBelow : spaceAbove))}px`;
  const h = suggestBox.offsetHeight;
  suggestBox.style.left = `${r.left}px`;
  suggestBox.style.width = `${Math.max(r.width, 220)}px`;
  suggestBox.style.top = `${below ? r.bottom + 4 : r.top - 4 - h}px`;
}

function showSuggest(input, source, onPick) {
  const isItem = source === 'item';
  const items = SUGGEST_SOURCES[source].find(input.value, isItem && !IS_MOBILE ? ITEM_LIST_MAX : SUGGEST_MAX);
  if (!items.length || (items.length === 1 && norm(SUGGEST_SOURCES[source].label(items[0])) === norm(input.value))) {
    hideSuggest();
    return;
  }
  const src = SUGGEST_SOURCES[source];
  const words = queryWords(input.value);
  Object.assign(suggest, { input, items, active: -1, onPick });
  suggestBox.innerHTML = items.map((x, i) => `
    <li role="option" data-i="${i}">
      <span class="s-name">${isItem ? highlight(src.label(x), words) : esc(src.label(x))}</span>
      <span class="s-detail">${esc(src.detail(x))}</span>
    </li>`).join('');
  suggestBox.scrollTop = 0;
  suggestBox.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  placeSuggest();
}

// Desktop: an empty item box shows recent searches and categories to browse,
// like the phone's search page. A chip fills the box and lists the matches.
function showBrowse(input) {
  const recent = recentSearches();
  const cats = categoriesOf(state.inventory).map(([c]) => c);
  if (!recent.length && !cats.length) { hideSuggest(); return; }
  const chips = (list) => `<div class="s-chips">${list.map((q) => `<button class="s-chip" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>`;
  Object.assign(suggest, { input, items: [], active: -1, onPick: pickItem });
  suggestBox.innerHTML = `<li class="s-browse" role="presentation">
    ${recent.length ? `<div class="s-head"><span>Recent searches</span><button class="s-link" data-clear-recent>Clear</button></div>${chips(recent)}` : ''}
    ${cats.length ? `<div class="s-head"><span>Categories</span></div>${chips(cats)}` : ''}
  </li>`;
  suggestBox.scrollTop = 0;
  suggestBox.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  placeSuggest();
}

function pickSuggest(i) {
  const { input, items, onPick } = suggest;
  if (!input || !items[i]) return;
  if (onPick === pickItem) rememberSearch(input.value);
  hideSuggest();
  onPick(items[i], input);
}

function setActiveSuggest(i) {
  suggest.active = i;
  $$('#suggest li').forEach((li, k) => li.classList.toggle('active', k === i));
  $$('#suggest li')[i]?.scrollIntoView({ block: 'nearest' });
}

// Keep focus in the field while tapping a suggestion.
suggestBox.addEventListener('pointerdown', (e) => e.preventDefault());
suggestBox.addEventListener('click', (e) => {
  const chip = e.target.closest('.s-chip');
  if (chip && suggest.input) {
    suggest.input.value = chip.dataset.q;
    showSuggest(suggest.input, 'item', pickItem);
    return;
  }
  if (e.target.closest('[data-clear-recent]')) {
    try { localStorage.removeItem(RECENT_KEY); } catch {}
    showBrowse(suggest.input);
    return;
  }
  const li = e.target.closest('li[data-i]');
  if (li) pickSuggest(Number(li.dataset.i));
});

// Arrow keys / Enter / Esc while the list is open. Capture phase so Enter
// picks the item instead of adding a new bill line.
document.addEventListener('keydown', (e) => {
  if (suggestBox.hidden || e.target !== suggest.input) return;
  const n = suggest.items.length;
  if (!n && e.key !== 'Escape') return; // browse panel: typing starts a search
  if (e.key === 'ArrowDown') setActiveSuggest((suggest.active + 1) % n);
  else if (e.key === 'ArrowUp') setActiveSuggest((suggest.active - 1 + n) % n);
  else if (e.key === 'Enter' && suggest.active >= 0) pickSuggest(suggest.active);
  else if (e.key === 'Escape') hideSuggest();
  else return;
  e.preventDefault();
  e.stopPropagation();
}, true);

document.addEventListener('focusout', (e) => { if (e.target === suggest.input) hideSuggest(); });
window.addEventListener('resize', placeSuggest);
// Re-place when the page scrolls, but not when the list itself is scrolled.
window.addEventListener('scroll', (e) => { if (e.target !== suggestBox) placeSuggest(); }, true);
window.visualViewport?.addEventListener('resize', placeSuggest);
window.visualViewport?.addEventListener('scroll', placeSuggest);

// On the phone, move the field to the top of the screen so its suggestions
// are not hidden behind the keyboard.
function liftForKeyboard(input) {
  if (!IS_MOBILE) return;
  const lift = () => {
    if (document.activeElement !== input) return;
    const below = $('.topbar').getBoundingClientRect().bottom + 12;
    window.scrollBy(0, input.getBoundingClientRect().top - below);
    placeSuggest();
  };
  // The keyboard opening scrolls the page itself, so lift again once it has.
  window.visualViewport?.addEventListener('resize', () => setTimeout(lift, 50), { once: true });
  setTimeout(lift, 400);
}

// A search that is exactly a category name ("Enamels", e.g. from a category
// chip) lists that category's products A–Z, one row per product and shade,
// instead of every item that merely mentions the word.
function categoryEntries(q) {
  const key = norm(q);
  if (!key) return null;
  const inCat = state.inventory.filter((i) => norm(i.category) === key);
  if (!inCat.length) return null;
  const seen = new Set();
  return inCat
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    .filter((i) => {
      const group = isCatalogueItem(i)
        ? [i.product, i.productCode, i.shadeCode, i.shades].join('|')
        : norm(i.name);
      return !seen.has(group) && seen.add(group);
    })
    .map((i) => ({ item: i, label: isCatalogueItem(i) ? groupLabel(i) : i.name }));
}

// Product name without its pack size, when it comes in several sizes.
function groupLabel(i) {
  const suffix = `, ${i.pack}`;
  return i.pack && packSizesOf(i).length > 1 && i.name.endsWith(suffix) ? i.name.slice(0, -suffix.length) : i.name;
}

// The colour picked in search (e.g. "Bus Green" from a shade group) is kept
// with the line and printed on the invoice as "Shade: …". There is no box
// to type it: it comes only from the search.
const shadeTag = (shade) => (shade ? `Shade: ${esc(shade)}` : '');

function setLineShade(tr, shade) {
  const line = state.invoice.lines[Number(tr.dataset.idx)];
  if (!line || (line.shade || '') === shade) return;
  line.shade = shade;
  tr.querySelector('[data-shade-tag]').innerHTML = shadeTag(shade);
  setDirty(true);
}

function pickItem(entry, input) {
  input.value = entry.item.name;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  setLineShade(input.closest('tr'), entry.colour || '');
}

function pickCustomer(c, input) {
  const inv = state.invoice;
  input.value = c.name;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (c.phone) { inv.phone = c.phone; $('#inv-phone').value = c.phone; }
  fillCustomer(c);
  if (!state.invoice.lines.some((l) => l.item)) $('#lines-body [data-f="item"]')?.focus();
}

$('#lines-body').addEventListener('focusin', (e) => {
  if (e.target.dataset.f !== 'item') return;
  if (IS_MOBILE) openItemSearch(e.target);
  else if (!e.target.value.trim()) showBrowse(e.target);
});
$('#lines-body').addEventListener('input', (e) => {
  if (!e.isTrusted || e.target.dataset.f !== 'item') return;
  if (!IS_MOBILE && !e.target.value.trim()) showBrowse(e.target);
  else showSuggest(e.target, 'item', pickItem);
});
$('#inv-name').addEventListener('focus', (e) => liftForKeyboard(e.target));
$('#inv-name').addEventListener('input', (e) => {
  if (e.isTrusted) showSuggest(e.target, 'customer', pickCustomer);
});

// ---------- phone: full-screen item search ----------
// Like a food-delivery app's search: its own page, recent searches and
// categories before typing, then every match in a scrolling list. Each result
// shows its pack sizes as chips, so one tap adds the exact pack.
const IS_PAGE = 40;
const RECENT_KEY = 'maruti.recentSearches';
const itemSearch = { input: null, entries: [], shown: 0, words: [] };

function recentSearches() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
}

function rememberSearch(q) {
  const text = q.trim();
  if (!text) return;
  const list = [text, ...recentSearches().filter((r) => norm(r) !== norm(text))].slice(0, 8);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch {}
}

// Escaped text with the typed words in bold.
function highlight(text, words) {
  const marks = new Array(text.length).fill(false);
  const lower = text.toLowerCase();
  for (const w of words) {
    for (let at = lower.indexOf(w); at >= 0; at = lower.indexOf(w, at + 1)) marks.fill(true, at, at + w.length);
  }
  let out = '', i = 0;
  while (i < text.length) {
    let j = i;
    while (j < text.length && marks[j] === marks[i]) j++;
    out += marks[i] ? `<b>${esc(text.slice(i, j))}</b>` : esc(text.slice(i, j));
    i = j;
  }
  return out;
}

function resultRow(entry, k) {
  const src = SUGGEST_SOURCES.item;
  const i = entry.item;
  const sizes = packSizesOf(i);
  const chips = sizes.length > 1
    ? `<div class="is-packs">${sizes.map((s) => `<button class="is-pack${s === i ? ' best' : ''}" data-k="${k}" data-name="${esc(s.name)}">${esc(s.pack)} <span>₹${formatINR(s.price)}</span></button>`).join('')}</div>`
    : '';
  const detail = isCatalogueItem(i)
    ? [entry.colour ? i.shadeCode : '', i.category, sizes.length > 1 ? '' : `₹${formatINR(i.price)}`].filter(Boolean).join(' · ')
    : src.detail(entry);
  return `<li class="is-row" data-k="${k}">
    <div class="is-name">${highlight(src.label(entry), itemSearch.words)}</div>
    <div class="is-detail">${esc(detail)}</div>${chips}
  </li>`;
}

function renderItemSearch() {
  const q = $('#is-input').value;
  const body = $('#is-body');
  $('#is-clear').hidden = !q;
  itemSearch.words = queryWords(q);
  if (!itemSearch.words.length) {
    const recent = recentSearches();
    const cats = categoriesOf(state.inventory).map(([c]) => c);
    body.innerHTML = (recent.length ? `<div class="is-section"><span>Your recent searches</span><button class="is-link" id="is-clear-recent">Clear</button></div>
      <div class="is-chips">${recent.map((r) => `<button class="is-chip" data-q="${esc(r)}">${esc(r)}</button>`).join('')}</div>` : '')
      + (cats.length ? `<div class="is-section"><span>Categories</span></div>
      <div class="is-chips">${cats.map((c) => `<button class="is-chip cat" data-q="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : '');
    itemSearch.entries = [];
    return;
  }
  itemSearch.entries = SUGGEST_SOURCES.item.find(q, Infinity);
  itemSearch.shown = 0;
  body.innerHTML = `<button class="is-row is-custom" id="is-use-typed">Use “${esc(q.trim())}” as item</button>
    <ul class="is-list" id="is-list"></ul>
    <p class="is-foot" id="is-foot"></p>`;
  showMoreResults();
  body.scrollTop = 0;
}

function showMoreResults() {
  const list = $('#is-list');
  if (!list) return;
  const { entries } = itemSearch;
  const next = entries.slice(itemSearch.shown, itemSearch.shown + IS_PAGE);
  list.insertAdjacentHTML('beforeend', next.map((e, n) => resultRow(e, itemSearch.shown + n)).join(''));
  itemSearch.shown += next.length;
  const q = $('#is-input').value.trim();
  $('#is-foot').textContent = entries.length
    ? `Showing ${itemSearch.shown} of ${entries.length} result${entries.length === 1 ? '' : 's'} for “${q}”`
    : `No items match “${q}”. Check the spelling, or use it as a new item above.`;
}

function openItemSearch(input) {
  input.blur();
  itemSearch.input = input;
  const box = $('#item-search');
  box.hidden = false;
  document.body.classList.add('is-open');
  $('#is-input').value = '';
  renderItemSearch();
  setTimeout(() => $('#is-input').focus(), 50);
}

function closeItemSearch() {
  if ($('#item-search').hidden) return false;
  $('#item-search').hidden = true;
  document.body.classList.remove('is-open');
  $('#is-input').blur();
  return true;
}

function chooseFromSearch(entry, packName) {
  const input = itemSearch.input;
  rememberSearch($('#is-input').value);
  closeItemSearch();
  if (!input) return;
  const item = packName ? findInventoryItem(packName) || entry.item : entry.item;
  pickItem({ ...entry, item }, input);
}

// Android back closes the search page or the sync window before leaving the app.
window.api.onBack?.(() => {
  if (closeItemSearch()) return true;
  if ($('#sync-dialog').open) { closeSync(); return true; }
  if (IS_V2) {
    const active = $('.panel.active').id.replace('tab-', '');
    if (V2_SUBPAGES.includes(active)) { showTab(v2ReturnTo); return true; }
    if (active !== 'invoice') { showTab('invoice'); return true; }
  }
  return false;
});
$('#is-back').addEventListener('click', () => closeItemSearch());
$('#is-input').addEventListener('input', renderItemSearch);
$('#is-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('#is-input').blur(); } // hide the keyboard to see the list
});
$('#is-clear').addEventListener('click', () => {
  $('#is-input').value = '';
  renderItemSearch();
  $('#is-input').focus();
});
$('#is-body').addEventListener('scroll', (e) => {
  const b = e.currentTarget;
  if (b.scrollTop + b.clientHeight > b.scrollHeight - 400 && itemSearch.shown < itemSearch.entries.length) showMoreResults();
});
$('#is-body').addEventListener('click', (e) => {
  const chip = e.target.closest('.is-chip');
  if (chip) {
    $('#is-input').value = chip.dataset.q;
    renderItemSearch();
    return;
  }
  if (e.target.closest('#is-clear-recent')) {
    try { localStorage.removeItem(RECENT_KEY); } catch {}
    renderItemSearch();
    return;
  }
  if (e.target.closest('#is-use-typed')) {
    const input = itemSearch.input;
    const typed = $('#is-input').value.trim();
    closeItemSearch();
    if (input) {
      input.value = typed;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      setLineShade(input.closest('tr'), '');
    }
    return;
  }
  const pack = e.target.closest('.is-pack');
  const row = e.target.closest('.is-row[data-k]');
  if (row) chooseFromSearch(itemSearch.entries[Number(row.dataset.k)], pack?.dataset.name);
});

// ---------- billing: events ----------
// On an unsaved bill the switch changes its type; on a saved bill it
// starts a fresh bill of the chosen type.
$('#doc-type').addEventListener('click', (e) => {
  const type = e.target.dataset.type;
  const inv = state.invoice;
  if (!type || type === inv.type) return;
  if (inv.number) {
    newInvoice(type);
    return;
  }
  inv.type = type;
  renderInvoice();
  setDirty(true);
});

function fillCustomer(c) {
  const inv = state.invoice;
  inv.customerId = c.id;
  for (const k of ['phone', 'address']) {
    if (!inv[k] && c[k]) { inv[k] = c[k]; $(`#inv-${k}`).value = c[k]; }
  }
}

['date', 'name', 'phone', 'address'].forEach((f) => {
  $(`#inv-${f}`).addEventListener('input', (e) => {
    const inv = state.invoice;
    inv[f] = e.target.value;
    e.target.classList.remove('invalid');
    setDirty(true);
    // A returning customer: link them and fill phone/address where still empty.
    // Two customers with the same name are told apart by phone.
    if (f === 'name' || f === 'phone') {
      const matches = customersNamed(inv.name);
      const c = matches.length === 1 ? matches[0] : matches.find((x) => inv.phone && x.phone === inv.phone);
      if (c) fillCustomer(c);
      else if (f === 'name') inv.customerId = null;
    }
  });
});

$('#lines-body').addEventListener('input', (e) => {
  const tr = e.target.closest('tr');
  const f = e.target.dataset.f;
  if (!tr || !f) return;
  const line = state.invoice.lines[Number(tr.dataset.idx)];
  if (TAX_FIELDS[f]) {
    line.gstRate = gstFromHalf(e.target.value);
    tr.querySelector(`[data-f="${TAX_FIELDS[f]}"]`).value = e.target.value;
  } else line[f] = e.target.value;
  e.target.classList.remove('invalid');

  if (f === 'item') {
    if (e.isTrusted) setLineShade(tr, ''); // typing another item drops the picked colour
    const match = findInventoryItem(e.target.value);
    if (match) {
      Object.assign(line, { hsn: match.hsn, unit: match.unit, price: match.price, gstRate: match.gstRate });
      tr.querySelector('[data-f="hsn"]').value = line.hsn;
      for (const k of Object.keys(TAX_FIELDS)) tr.querySelector(`[data-f="${k}"]`).value = halfGst(line.gstRate);
      tr.querySelector('[data-f="price"]').value = money(line.price);
      tr.querySelector('[data-f="unit"]').outerHTML = unitSelect(line.unit, { blank: true });
      if (!line.qty) tr.querySelector('[data-f="qty"]').focus();
    }
    tr.querySelector('[data-pack-slot]').innerHTML = packSwitch(line);
  }

  // User correction on Rate / Unit / HSN / GST during billing flows back
  // to Inventory — assumption: if they fixed it on the bill, the inventory
  // row was out of date. Only on actual typing (not programmatic refills).
  if (e.isTrusted && ['price', 'unit', 'hsn', 'cgstRate', 'sgstRate'].includes(f)) {
    syncLineEditToInventory(line, f);
  }

  refreshLineAmounts(tr, line);
  renderTotals();
  setDirty(true);
});

// Another pack size of the same product: swap the item, keep the quantity.
$('#lines-body').addEventListener('change', (e) => {
  if (!e.target.matches('[data-pack]')) return;
  const input = e.target.closest('td').querySelector('[data-f="item"]');
  input.value = e.target.value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

$('#lines-body').addEventListener('click', (e) => {
  if (!e.target.matches('[data-remove]')) return;
  state.invoice.lines.splice(Number(e.target.closest('tr').dataset.idx), 1);
  if (!state.invoice.lines.length) state.invoice.lines.push(emptyLine());
  renderLines();
  renderTotals();
  setDirty(true);
});

// Enter in any line field adds a new line, for fast keyboard billing.
$('#lines-body').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.dataset.f) return;
  e.preventDefault();
  addLine();
});

function addLine() {
  state.invoice.lines.push(emptyLine());
  renderLines();
  $('#lines-body tr:last-child [data-f="item"]').focus();
}

$('#btn-add-line').addEventListener('click', addLine);

function isBlankLine(l) {
  return !String(l.item).trim() && !Number(l.qty) && !Number(l.price);
}

function validateInvoice() {
  const inv = state.invoice;
  let firstBad = null;
  const flag = (el) => { el.classList.add('invalid'); firstBad ||= el; };

  if (!inv.name.trim()) flag($('#inv-name'));
  if (!inv.date) flag($('#inv-date'));

  const rows = $$('#lines-body tr');
  const filled = inv.lines.filter((l) => !isBlankLine(l));
  if (!filled.length) {
    flag(rows[0].querySelector('[data-f="item"]'));
    toast('Add at least one item', true);
  }
  inv.lines.forEach((l, i) => {
    if (isBlankLine(l)) return;
    const tr = rows[i];
    if (!String(l.item).trim()) flag(tr.querySelector('[data-f="item"]'));
    if (!(Number(l.qty) > 0)) flag(tr.querySelector('[data-f="qty"]'));
    if (l.price === '' || !(Number(l.price) >= 0)) flag(tr.querySelector('[data-f="price"]'));
  });

  if (firstBad) {
    firstBad.focus();
    if (filled.length) toast('Please fill the highlighted fields', true);
    return false;
  }
  return true;
}

async function saveInvoice({ quiet = false } = {}) {
  if (!validateInvoice()) return null;
  const inv = state.invoice;
  const isNew = !inv.number;
  const lines = inv.lines
    .filter((l) => !isBlankLine(l))
    .map((l) => ({
      item: l.item.trim(),
      shade: String(l.shade || '').trim(),
      hsn: String(l.hsn || '').trim(),
      unit: String(l.unit || '').trim(),
      price: Number(l.price) || 0,
      qty: Number(l.qty) || 0,
      gstRate: Number(l.gstRate) || 0,
    }));
  const payload = {
    ...inv,
    name: inv.name.trim(),
    phone: (inv.phone || '').trim(),
    address: inv.address.trim(),
    lines,
    totals: computeTotals(lines),
  };
  payload.customerId = await run(() => upsertCustomerFor(payload));
  const saved = await run(() => window.api.saveInvoice(payload));

  // Link the estimate to the invoice it became.
  if (isNew && saved.fromEstimate) {
    const est = await window.api.getInvoice(saved.fromEstimate);
    if (est) await window.api.saveInvoice({ ...est, convertedTo: saved.number });
  }

  state.invoice = { ...saved, lines: saved.lines.map((l) => ({ ...emptyLine(), ...l })) };
  state.dirty = false;
  await Promise.all([refreshNextNumbers(), refreshInvoices()]);
  const lowStock = isNew && saved.type === 'invoice' ? await deductStockForBill(lines) : [];
  renderInvoice();
  if (!quiet) toast(`${saved.type === 'estimate' ? 'Estimate' : 'Invoice'} ${saved.number} saved`);
  if (lowStock.length) toast(`⚠ Low stock: ${lowStock.map((l) => `${l.name} (${l.qty})`).join(', ')}`, true);
  return saved;
}

// Deduct sold qty from inventory stock (match by case-insensitive name).
// Returns the lines whose stock went <= 0 after deduction, for a warning toast.
async function deductStockForBill(lines) {
  const byName = new Map(state.inventory.map((i, idx) => [norm(i.name), idx]));
  const low = [];
  const deducted = [];
  const unmatched = [];
  for (const l of lines) {
    const idx = byName.get(norm(l.item));
    if (idx == null) { unmatched.push(l.item); continue; }
    const item = state.inventory[idx];
    const before = Number(item.stockQty) || 0;
    const after = Calc.round2(before - (Number(l.qty) || 0));
    item.stockQty = after;
    deducted.push(`${item.name}: ${before}→${after}`);
    if (after <= 0) low.push({ name: item.name, qty: after });
  }
  if (deducted.length) await saveInventoryNow();
  const parts = [];
  if (deducted.length) parts.push(`stock: ${deducted.join(' | ')}`);
  if (unmatched.length) parts.push(`no inventory match: ${unmatched.join(', ')}`);
  if (parts.length) toast(parts.join(' · '));
  return low;
}

// ---------- printing ----------
function renderPrint(inv) {
  const s = state.settings;
  const isEstimate = inv.type === 'estimate';
  const t = computeTotals(inv.lines);

  // CGST and SGST are each half the line's GST rate.
  const halfRate = (rate) => `${Calc.round2(Number(rate || 0) / 2)}%`;
  const lineRows = inv.lines.map((l, i) => {
    const c = computeLine(l);
    return `<tr>
      <td class="c">${i + 1}</td>
      <td>${esc(l.item)}${l.shade ? `<div class="pi-shade">Shade: ${esc(l.shade)}</div>` : ''}</td>
      <td class="c">${esc(l.hsn)}</td>
      <td class="r">${esc(l.qty)} ${esc(l.unit)}</td>
      <td class="r">${formatINR(l.price)}</td>
      <td class="r">${formatINR(c.amount)}</td>
      <td class="r"><span class="pi-rate">${halfRate(l.gstRate)}</span>${formatINR(c.cgst)}</td>
      <td class="r"><span class="pi-rate">${halfRate(l.gstRate)}</span>${formatINR(c.sgst)}</td>
      <td class="r">${formatINR(Calc.round2(c.amount + c.gst))}</td>
    </tr>`;
  }).join('');
  $('#print-area').innerHTML = `
    <div class="pi" data-number="${esc(inv.number)}">
      <div class="pi-head">
        <div>
          <div class="pi-shop">${esc(s.shopName)}</div>
          <div>${esc(s.shopAddress)}</div>
          <div>Phone: ${esc(s.phone)}</div>
          ${isEstimate ? '' : `<div><strong>GSTIN:</strong> ${esc(s.gstin)}</div>`}
        </div>
        <div class="pi-title">
          <div class="t">${isEstimate ? 'ESTIMATE / QUOTATION' : 'TAX INVOICE'}</div>
          <div><strong>${isEstimate ? 'Estimate' : 'Invoice'} No:</strong> ${esc(inv.number)}</div>
          <div><strong>Date:</strong> ${esc(displayDate(inv.date))}</div>
          ${inv.fromEstimate ? `<div>Ref. estimate: ${esc(inv.fromEstimate)}</div>` : ''}
        </div>
      </div>
      <div class="pi-meta">
        <div>
          <div class="label">${isEstimate ? 'Prepared for' : 'Bill To'}</div>
          <div><strong>${esc(inv.name)}</strong></div>
          <div>${esc(inv.address).replace(/\n/g, '<br>')}</div>
          ${inv.phone ? `<div>Phone: ${esc(inv.phone)}</div>` : ''}
        </div>
      </div>
      <table class="pi-lines">
        <thead>
          <tr><th>#</th><th>Item</th><th>HSN</th><th>Qty</th><th>Rate (₹)</th>
            <th>Taxable Value (₹)</th><th>CGST (₹)</th><th>SGST (₹)</th><th>Total (₹)</th></tr>
        </thead>
        <tbody>${lineRows}</tbody>
        <tfoot><tr>
          <td colspan="5" class="r">Total</td>
          <td class="r">${formatINR(t.subtotal)}</td>
          <td class="r">${formatINR(t.cgst)}</td>
          <td class="r">${formatINR(t.sgst)}</td>
          <td class="r">${formatINR(t.total)}</td>
        </tr></tfoot>
      </table>
      <div class="pi-bottom">
        <div class="tax">
          <div class="pi-words"><strong>Amount in words:</strong> ${esc(amountInWords(t.total))}</div>
        </div>
        <div class="sum">
          <table class="pi-sum">
            <tr><td>Amount excluding GST</td><td class="r">${formatINR(t.subtotal)}</td></tr>
            <tr><td>CGST</td><td class="r">${formatINR(t.cgst)}</td></tr>
            <tr><td>SGST</td><td class="r">${formatINR(t.sgst)}</td></tr>
            <tr class="g"><td>Total</td><td class="r">₹ ${formatINR(t.total)}</td></tr>
          </table>
        </div>
      </div>
      <div class="pi-foot">
        <div>${isEstimate ? 'This is an estimate, not a tax invoice. Prices are valid for 15 days and may change with tinting/shade.' : esc(s.terms)}</div>
        <div class="pi-sign">For ${esc(s.shopName)}<div class="line">Authorised Signatory</div></div>
      </div>
    </div>`;
}

async function saveAndOutput(kind) {
  const inv = state.dirty || !state.invoice.number ? await saveInvoice({ quiet: true }) : state.invoice;
  if (!inv) return;
  renderPrint(inv);
  if (kind === 'print') {
    const res = await run(() => window.api.print(inv.number));
    if (res.pdf) toast('No printer found on this computer — opened the PDF instead');
  } else {
    if (IS_MOBILE) toast('Preparing PDF…');
    await run(() => window.api.savePdf(inv.number));
    if (!IS_MOBILE) toast(`Saved PDF for ${inv.number}`);
  }
}

function whatsappMessage(inv) {
  const doc = inv.type === 'estimate' ? 'estimate' : 'invoice';
  return `Namaste ${inv.name}, please find your ${doc} ${inv.number} from ${state.settings.shopName} `
    + `for ${rupees(invoiceTotal(inv))}. Thank you!`;
}

async function shareOnWhatsApp() {
  const inv = state.dirty || !state.invoice.number ? await saveInvoice({ quiet: true }) : state.invoice;
  if (!inv) return;
  renderPrint(inv);
  toast('Preparing PDF…');
  const res = await run(() => window.api.shareWhatsApp(inv.number, whatsappNumber(inv.phone), whatsappMessage(inv)));
  if (!IS_MOBILE) {
    toast(`PDF saved — drag ${inv.number}.pdf from the folder into the WhatsApp chat`);
  } else if (!res.whatsapp) {
    toast('WhatsApp not found on this phone — choose an app to share with');
  }
}

$('#btn-new').addEventListener('click', () => newInvoice());
$('#btn-convert').addEventListener('click', () => {
  if (!confirmDiscard()) return;
  if (state.invoice.convertedTo && !confirm(`This estimate was already converted to ${state.invoice.convertedTo}. Create another invoice from it?`)) return;
  startNew(cloneAsNew('invoice', { fromEstimate: state.invoice.number }));
  toast('Review the items, then save the invoice');
});
// Errors are already shown as a toast by run(); don't leave them unhandled.
const quietly = (p) => p.catch(() => {});
$('#btn-save').addEventListener('click', () => quietly(saveInvoice()));
$('#btn-print').addEventListener('click', () => quietly(saveAndOutput('print')));
$('#btn-pdf').addEventListener('click', () => quietly(saveAndOutput('pdf')));
$('#btn-whatsapp').addEventListener('click', () => quietly(shareOnWhatsApp()));

document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || !$('#tab-invoice').classList.contains('active')) return;
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); quietly(saveInvoice()); }
  if (k === 'p') { e.preventDefault(); quietly(saveAndOutput('print')); }
});

window.addEventListener('beforeunload', (e) => {
  if (state.dirty) e.preventDefault();
});

// ---------- history ----------
function typePill(inv) {
  if (inv.type !== 'estimate') return '<span class="pill">Invoice</span>';
  return inv.convertedTo
    ? `<span class="pill ok">Estimate → ${esc(inv.convertedTo)}</span>`
    : '<span class="pill warn">Estimate</span>';
}

function renderHistory() {
  const q = norm($('#history-search').value);
  const f = state.historyFilter;
  const list = state.invoices.filter((inv) => (f === 'all' || (inv.type || 'invoice') === f)
    && (!q || [inv.number, inv.name, inv.phone, displayDate(inv.date), inv.date]
      .some((v) => norm(v).includes(q))))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  $('#history-body').innerHTML = list.map((inv) => `
    <tr>
      <td class="h-num"><strong>${esc(inv.number)}</strong></td>
      <td class="h-date">${esc(displayDate(inv.date))}</td>
      <td class="h-cust">${esc(inv.name)}${inv.phone ? `<div class="sub">${esc(inv.phone)}</div>` : ''}</td>
      <td class="c-num h-total">${IS_MOBILE ? '₹ ' : ''}${formatINR(invoiceTotal(inv))}</td>
      <td class="h-type">${typePill(inv)}</td>
      <td class="c-actions">
        <button class="btn small" data-open="${esc(inv.number)}">Open</button>
        <button class="btn small danger" data-delete="${esc(inv.number)}">Delete</button>
      </td>
    </tr>`).join('');
  $('#history-empty').hidden = list.length > 0;
  $('#history-empty').textContent = state.invoices.length ? 'Nothing matches your search.' : 'No bills yet.';
}

$('#history-search').addEventListener('input', renderHistory);
$('#history-filter').addEventListener('click', (e) => {
  if (!e.target.dataset.filter) return;
  state.historyFilter = e.target.dataset.filter;
  $$('#history-filter button').forEach((b) => b.classList.toggle('active', b === e.target));
  renderHistory();
});

$('#history-body').addEventListener('click', async (e) => {
  const open = e.target.dataset.open;
  const del = e.target.dataset.delete;
  if (open) openInvoice(open);
  if (del && confirm(`Delete ${del}? This cannot be undone.`)) {
    await run(() => window.api.deleteInvoice(del));
    if (state.invoice.number === del) {
      state.invoice = blankInvoice();
      state.dirty = false;
    }
    await Promise.all([refreshNextNumbers(), refreshInvoices()]);
    renderInvoice();
    renderHistory();
    toast(`${del} deleted`);
  }
});

// ---------- customers ----------
const saveCustomersSoon = autoSaver('#cust-saved', async () => {
  await window.api.saveCustomers(state.customers);
});

function renderCustomers() {
  const q = norm($('#customer-search').value);
  const rows = [];
  state.customers
    .map((c, i) => ({ c, i, bills: billsOf(c).filter((inv) => inv.type !== 'estimate') }))
    .filter(({ c }) => !q || [c.name, c.phone, c.address].some((v) => norm(v).includes(q)))
    .sort((a, b) => a.c.name.localeCompare(b.c.name))
    .forEach(({ c, i, bills }) => {
      const total = bills.reduce((s, inv) => s + invoiceTotal(inv), 0);
      const last = bills.map((inv) => inv.date).sort().pop();
      rows.push(`
      <tr data-idx="${i}">
        <td><input data-f="name" value="${esc(c.name)}" placeholder="Customer name" class="${c.name.trim() ? '' : 'invalid'}"></td>
        <td><input data-f="phone" type="tel" value="${esc(c.phone)}" placeholder="Phone"></td>
        <td><input data-f="address" value="${esc(c.address)}" placeholder="Address"></td>
        <td class="c-num" data-label="Bills">${bills.length}</td>
        <td class="c-num" data-label="Purchases ₹">${formatINR(total)}</td>
        <td data-label="Last bill">${last ? esc(displayDate(last)) : '<span class="sub">—</span>'}</td>
        <td class="c-actions">
          <button class="btn small primary" data-new-bill>New bill</button>
          <button class="btn small" data-view-bills>Bills</button>
          <button class="btn small danger" data-delete-customer>Delete</button>
        </td>
      </tr>`);
    });
  $('#customer-body').innerHTML = rows.join('');
  $('#customer-empty').hidden = rows.length > 0;
  $('#customer-empty').textContent = state.customers.length
    ? 'No customers match your search.'
    : 'No customers yet. They are added automatically when you save a bill.';
  $('#cust-saved').textContent = q
    ? `Showing ${rows.length} of ${state.customers.length}`
    : `${state.customers.length} customer${state.customers.length === 1 ? '' : 's'}`;
}

$('#customer-search').addEventListener('input', renderCustomers);

$('#customer-body').addEventListener('input', (e) => {
  const f = e.target.dataset.f;
  const c = state.customers[Number(e.target.closest('tr').dataset.idx)];
  c[f] = e.target.value;
  if (f === 'name') e.target.classList.toggle('invalid', !c.name.trim());
  saveCustomersSoon();
});

$('#customer-body').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-idx]');
  if (!tr) return;
  const c = state.customers[Number(tr.dataset.idx)];
  if (e.target.matches('[data-new-bill]')) {
    if (!c.name.trim()) return toast('Enter the customer name first', true);
    newInvoice('invoice', c);
  } else if (e.target.matches('[data-view-bills]')) {
    $('#history-search').value = c.phone || c.name;
    showTab('history');
  } else if (e.target.matches('[data-delete-customer]')) {
    if (!confirm(`Remove "${c.name || 'this customer'}" from the customer list? Their saved bills are kept.`)) return;
    state.customers.splice(Number(tr.dataset.idx), 1);
    renderCustomers();
    saveCustomersSoon();
  }
});

$('#btn-add-customer').addEventListener('click', () => {
  $('#customer-search').value = '';
  state.customers.push({ id: `cust-${Date.now()}`, name: '', phone: '', address: '' });
  renderCustomers();
  // New rows are blank so they sort first.
  const input = $('#customer-body tr [data-f="name"].invalid');
  input.scrollIntoView({ block: 'center' });
  input.focus();
});

// ---------- reports ----------
function periodRange(kind) {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth();
  switch (kind) {
    case 'today': return [today(), today()];
    case 'month': return [isoDate(new Date(y, m, 1)), isoDate(new Date(y, m + 1, 0))];
    case 'lastmonth': return [isoDate(new Date(y, m - 1, 1)), isoDate(new Date(y, m, 0))];
    case 'fy': {
      const start = m >= 3 ? y : y - 1; // Indian FY: 1 April – 31 March
      return [`${start}-04-01`, `${start + 1}-03-31`];
    }
    default: return [$('#rep-from').value, $('#rep-to').value];
  }
}

function applyPeriod() {
  const kind = $('#rep-period').value;
  if (kind !== 'custom') {
    const [from, to] = periodRange(kind);
    $('#rep-from').value = from;
    $('#rep-to').value = to;
  }
  renderReports();
}

$('#rep-period').addEventListener('change', applyPeriod);
['#rep-from', '#rep-to'].forEach((sel) => $(sel).addEventListener('input', () => {
  $('#rep-period').value = 'custom';
  renderReports();
}));

const emptyRow = (cols, text = 'No sales in this period') => `<tr><td colspan="${cols}" class="empty-row">${text}</td></tr>`;

let lastReport = null;
function renderReports() {
  if (!$('#rep-from').value) applyPeriod();
  const from = $('#rep-from').value, to = $('#rep-to').value;
  const r = summarize(state.invoices, from, to);
  lastReport = { r, from, to };

  $('#r-total').textContent = rupees(r.total);
  $('#r-count').textContent = `${r.count} invoice${r.count === 1 ? '' : 's'}`;
  $('#r-taxable').textContent = rupees(r.taxable);
  $('#r-gst').textContent = rupees(r.gst);
  $('#r-gst-split').textContent = `CGST ${formatINR(r.cgst)} · SGST ${formatINR(r.sgst)}`;

  $('#r-slabs').innerHTML = r.slabs.map((s) => `<tr><td>${s.rate}%</td><td class="c-num">${formatINR(s.taxable)}</td>
    <td class="c-num">${formatINR(s.cgst)}</td><td class="c-num">${formatINR(s.sgst)}</td><td class="c-num">${formatINR(s.cgst + s.sgst)}</td></tr>`).join('') || emptyRow(5);
  $('#r-hsn').innerHTML = r.hsn.map((h) => `<tr><td>${esc(h.hsn) || '<span class="sub late">missing</span>'}</td><td class="sub-cell">${esc(h.items)}</td><td>${esc(h.unit)}</td>
    <td class="c-num">${h.qty}</td><td class="c-num">${h.rate}%</td><td class="c-num">${formatINR(h.taxable)}</td>
    <td class="c-num">${formatINR(h.cgst)}</td><td class="c-num">${formatINR(h.sgst)}</td></tr>`).join('') || emptyRow(8);
  $('#r-items').innerHTML = r.items.map((i) => `<tr><td>${esc(i.item)}</td><td class="c-num">${i.qty} ${esc(i.unit)}</td>
    <td class="c-num">${formatINR(i.taxable)}</td></tr>`).join('') || emptyRow(3);
}

// GST portal unit codes (UQC) for common shop units.
const UQC = { litre: 'LTR', liter: 'LTR', ltr: 'LTR', piece: 'PCS', pcs: 'PCS', kg: 'KGS', box: 'BOX', packet: 'PAC', roll: 'ROL', can: 'CAN', bucket: 'NOS', sheet: 'NOS', nos: 'NOS' };

async function exportCsv(name, rows) {
  const file = await run(() => window.api.saveCsv(name, rows.map(csvRow).join('\r\n')));
  if (file) toast('Exported — opening the folder');
}

$('#btn-export-hsn').addEventListener('click', () => {
  const { r, from, to } = lastReport;
  exportCsv(`HSN summary ${from} to ${to}.csv`, [
    ['HSN', 'Description', 'UQC', 'Total Quantity', 'Rate (%)', 'Taxable Value', 'Central Tax', 'State/UT Tax', 'Total Value'],
    ...r.hsn.map((h) => [h.hsn, h.items, UQC[norm(h.unit)] || 'OTH', h.qty, h.rate, h.taxable, h.cgst, h.sgst,
      Calc.round2(h.taxable + h.cgst + h.sgst)]),
  ]);
});

$('#btn-export-register').addEventListener('click', () => {
  const { from, to } = lastReport;
  const list = state.invoices
    .filter((i) => i.type !== 'estimate' && i.date >= from && i.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.seq || 0) - (b.seq || 0));
  exportCsv(`Sales register ${from} to ${to}.csv`, [
    ['Invoice No', 'Date', 'Customer', 'Phone', 'Taxable Value', 'CGST', 'SGST', 'Invoice Total'],
    ...list.map((i) => {
      const t = computeTotals(i.lines);
      return [i.number, displayDate(i.date), i.name, i.phone || '', t.subtotal, t.cgst, t.sgst, t.total];
    }),
  ]);
});

// ---------- inventory ----------
// Price-list items (catalogue) show product, shade and pack from the list;
// your own items keep a free name. Long lists are shown a page at a time.
const INV_PAGE = 100;
let invLimit = INV_PAGE;

const saveInventorySoon = autoSaver('#inv-saved', async () => {
  await window.api.saveInventory(state.inventory);
});

const margins = () => ({ default: 0, byCategory: {}, ...(state.settings.margins || {}) });

function categoriesOf(items) {
  const map = new Map();
  for (const i of items) {
    const cat = i.category || (isCatalogueItem(i) ? 'Others' : 'My items');
    if (!map.has(cat)) map.set(cat, []);
    map.get(cat).push(i);
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

// The value shared by every item, or '' when they differ.
const commonValue = (items, k) => (items.every((i) => String(i[k] ?? '') === String(items[0][k] ?? '')) ? items[0][k] ?? '' : '');

function renderCategories() {
  const cats = categoriesOf(state.inventory);
  const sel = $('#inventory-category');
  const current = sel.value;
  sel.innerHTML = `<option value="">All categories (${state.inventory.length})</option>`
    + cats.map(([cat, items]) => `<option value="${esc(cat)}">${esc(cat)} (${items.length})</option>`).join('');
  sel.value = cats.some(([cat]) => cat === current) ? current : '';
}

function itemCategory(i) {
  return i.category || (isCatalogueItem(i) ? 'Others' : 'My items');
}

function inventoryMatches() {
  const words = norm($('#inventory-search').value).split(/\s+/).filter(Boolean);
  const cat = $('#inventory-category').value;
  const out = [];
  state.inventory.forEach((item, i) => {
    if (cat && itemCategory(item) !== cat) return;
    if (words.length) {
      const hay = norm([item.name, item.brand, item.hsn, item.category, item.productCode, item.shadeCode, item.shades].join(' '));
      if (!words.every((w) => hay.includes(w))) return;
    }
    out.push(i);
  });
  const sort = state.inventorySort;
  if (sort.field) {
    const half = (r) => (r === '' || r == null ? '' : Number(r) / 2);
    const flows = state.itemFlows || computeItemFlows();
    const getVal = (item) => {
      switch (sort.field) {
        case 'cgst':
        case 'sgst': return half(item.gstRate);
        case 'purchased': return flows.purchased.get(norm(item.name)) || 0;
        case 'sold': return flows.sold.get(norm(item.name)) || 0;
        default: return item[sort.field];
      }
    };
    out.sort((a, b) => compareValues(getVal(state.inventory[a]), getVal(state.inventory[b]), sort.dir));
  }
  return out;
}

function priceNote(item) {
  if (!isCatalogueItem(item)) return '';
  return item.priceManual
    ? '<button class="link" data-reset-price title="Go back to dealer price + margin">custom · use margin</button>'
    : `<span class="sub">+${marginFor(item, margins())}% margin</span>`;
}

// Read-only row: every column visible, pencil to edit, × to delete.
function inventoryRowReadonly(item, i) {
  const stockVal = Number(item.stockQty) || 0;
  const halfR = halfGst(item.gstRate);
  const sub = item.category ? `<div class="sub">${esc(item.category)}</div>` : '';
  const key = norm(item.name);
  const purchased = state.itemFlows ? state.itemFlows.purchased.get(key) || 0 : 0;
  const sold = state.itemFlows ? state.itemFlows.sold.get(key) || 0 : 0;
  return `<tr data-idx="${i}" class="inv-row">
    <td><div class="i-name">${esc(item.name) || '<span class="sub">(no name)</span>'}</div>${sub}</td>
    <td data-label="Unit">${esc(item.unit || '—')}</td>
    <td class="c-num" data-label="Dealer ₹">${item.price === '' || item.price == null ? '—' : `₹${formatINR(item.price)}`}</td>
    <td data-label="HSN">${esc(item.hsn || '—')}</td>
    <td class="c-num" data-label="CGST %">${halfR === '' ? '—' : halfR}</td>
    <td class="c-num" data-label="SGST %">${halfR === '' ? '—' : halfR}</td>
    <td class="c-num" data-label="Balance">
      <span class="stock-badge ${stockVal < 0 ? 'stock-low' : ''}" title="Purchased ${purchased}, Sold ${sold}">${esc(stockVal)}</span>
      ${(purchased || sold) ? `<div class="sub stock-flow">${purchased || 0} in · ${sold || 0} out</div>` : ''}
    </td>
    <td class="c-actions">
      <button class="icon-btn" data-edit-item title="Edit" aria-label="Edit">✎</button>
      <button class="icon-btn" data-delete-item title="Delete" aria-label="Delete">×</button>
    </td>
  </tr>`;
}

// Edit row: inputs in every cell, bound to state.inventoryDraft (not state.inventory).
function inventoryRowEditing(draft, i, names) {
  const dup = draft.name && draft.name.trim() && names.get(norm(draft.name)) > 1;
  const stockVal = Number(draft.stockQty) || 0;
  return `<tr data-idx="${i}" class="inv-row edit-mode">
    <td>
      <input data-f="name" value="${esc(draft.name)}" placeholder="Item name" class="${!draft.name.trim() || dup ? 'invalid' : ''}" title="${dup ? 'Duplicate item name' : ''}">
      <input data-f="category" value="${esc(draft.category || '')}" placeholder="Category" class="sub-input" list="category-list">
    </td>
    <td>${unitSelect(draft.unit)}</td>
    <td><input data-f="price" class="num" type="number" min="0" step="0.01" value="${esc(money(draft.price))}"></td>
    <td><input data-f="hsn" value="${esc(draft.hsn)}" placeholder="e.g. 3209"></td>
    <td><input data-f="cgstRate" class="num" type="number" min="0" max="50" step="any" value="${esc(halfGst(draft.gstRate))}"></td>
    <td><input data-f="sgstRate" class="num" type="number" min="0" max="50" step="any" value="${esc(halfGst(draft.gstRate))}"></td>
    <td><input data-f="stockQty" class="num ${stockVal < 0 ? 'stock-low' : ''}" type="number" step="any" value="${esc(stockVal)}"></td>
    <td class="c-actions">
      <button class="icon-btn" data-cancel-edit title="Cancel" aria-label="Cancel">↶</button>
      <button class="icon-btn primary" data-done-edit title="Save" aria-label="Save">✓</button>
    </td>
  </tr>`;
}

function inventoryRow(item, i, names) {
  if (state.editingIdx === i && state.inventoryDraft) {
    return inventoryRowEditing(state.inventoryDraft, i, names);
  }
  return inventoryRowReadonly(item, i);
}

// Per-item ledger — totals of qty bought (from purchase bills) and qty sold
// (from invoices). Recomputed on each inventory render so it stays fresh.
function computeItemFlows() {
  const purchased = new Map();
  const sold = new Map();
  for (const p of state.purchases || []) {
    for (const l of p.lines || []) {
      const k = norm(l.item);
      if (!k) continue;
      purchased.set(k, (purchased.get(k) || 0) + (Number(l.qty) || 0));
    }
  }
  for (const inv of state.invoices || []) {
    if (inv.type === 'estimate') continue;
    for (const l of inv.lines || []) {
      const k = norm(l.item);
      if (!k) continue;
      sold.set(k, (sold.get(k) || 0) + (Number(l.qty) || 0));
    }
  }
  return { purchased, sold };
}

function renderInventory() {
  renderCategories();
  state.itemFlows = computeItemFlows();
  // Populate the category datalist from unique, non-blank categories.
  const uniqueCats = [...new Set(state.inventory.map((it) => (it.category || '').trim()).filter(Boolean))].sort();
  const dl = $('#category-list');
  if (dl) dl.innerHTML = uniqueCats.map((c) => `<option value="${esc(c)}">`).join('');
  applyHeaderSortMarkers($('#inventory-table'), state.inventorySort);
  const names = new Map();
  for (const i of state.inventory) names.set(norm(i.name), (names.get(norm(i.name)) || 0) + 1);
  const matches = inventoryMatches();
  const shown = matches.slice(0, invLimit);
  $('#inventory-body').innerHTML = shown.map((i) => inventoryRow(state.inventory[i], i, names)).join('');
  $('#inventory-empty').hidden = matches.length > 0 || !state.inventory.length;
  const more = $('#btn-inventory-more');
  more.hidden = matches.length <= shown.length;
  more.textContent = `Show more (${matches.length - shown.length} more)`;
  const filtered = matches.length !== state.inventory.length;
  $('#inv-saved').textContent = filtered
    ? `${matches.length} of ${state.inventory.length} items`
    : `${state.inventory.length} items`;
  refreshDeleteFilteredButton();
}

// Show "Delete filtered…" only when a search or category narrows the list
// — and never when it would nuke everything (user has a "Delete all" option
// elsewhere in that case via clearing the filter + Export + re-import).
function refreshDeleteFilteredButton() {
  const btn = $('#btn-inv-delete-filtered');
  if (!btn) return;
  const q = ($('#inventory-search').value || '').trim();
  const cat = $('#inventory-category').value || '';
  const filterActive = Boolean(q || cat);
  const matches = inventoryMatches();
  btn.hidden = !filterActive || matches.length === 0;
  btn.textContent = filterActive && matches.length ? `Delete filtered (${matches.length})…` : 'Delete filtered…';
}

function resetInventoryPage() {
  invLimit = INV_PAGE;
  renderInventory();
}

$('#inventory-search').addEventListener('input', resetInventoryPage);
$('#inventory-category').addEventListener('change', resetInventoryPage);
$('#inventory-table thead').addEventListener('click', (e) => {
  const th = e.target.closest('th[data-sort]');
  if (!th) return;
  state.inventorySort = cycleSort(state.inventorySort, th.dataset.sort);
  resetInventoryPage();
});

$('#btn-inv-delete-filtered').addEventListener('click', async () => {
  const matchIdxs = inventoryMatches();
  if (!matchIdxs.length) return;
  const items = matchIdxs.map((i) => state.inventory[i]);
  const sample = items.slice(0, 3).map((i) => i.name).join(', ');
  const more = items.length > 3 ? `, +${items.length - 3} more` : '';
  if (!confirm(`Delete ${items.length} item${items.length === 1 ? '' : 's'} currently shown by this filter?\n\n${sample}${more}\n\nThis cannot be undone.`)) return;
  const kill = new Set(items.map((i) => i.id));
  state.inventory = state.inventory.filter((i) => !kill.has(i.id));
  if (state.editingIdx != null) { state.editingIdx = null; state.inventoryDraft = null; state.editingNew = false; }
  renderInventory();
  await run(saveInventoryNow);
  toast(`Deleted ${items.length} item${items.length === 1 ? '' : 's'}`);
});
$('#btn-inventory-more').addEventListener('click', () => {
  invLimit += INV_PAGE * 2;
  renderInventory();
});

// While editing, input events update state.inventoryDraft only (no auto-save).
$('#inventory-body').addEventListener('input', (e) => {
  const f = e.target.dataset.f;
  if (!f || !state.inventoryDraft) return;
  const tr = e.target.closest('tr');
  const draft = state.inventoryDraft;
  if (TAX_FIELDS[f]) {
    draft.gstRate = gstFromHalf(e.target.value);
    const twin = tr.querySelector(`[data-f="${TAX_FIELDS[f]}"]`);
    if (twin) twin.value = e.target.value;
    return;
  }
  if (f === 'igstRate') {
    draft.igstRate = e.target.value === '' ? 0 : Number(e.target.value);
    return;
  }
  const numericFields = { price: true, purchasePrice: true, mrp: true, stockQty: true };
  draft[f] = numericFields[f] ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value;
  if (f === 'stockQty') e.target.classList.toggle('stock-low', !(Number(draft.stockQty) > 0));
  if (f === 'name') {
    const key = norm(draft.name);
    const dup = state.inventory.filter((it, j) => j !== state.editingIdx && norm(it.name) === key).length > 0;
    e.target.classList.toggle('invalid', !key || dup);
    e.target.title = dup ? 'Duplicate item name' : '';
  }
});

$('#inventory-body').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-idx]');
  if (!tr) return;
  const idx = Number(tr.dataset.idx);

  if (e.target.closest('[data-edit-item]')) {
    // Enter edit mode for this row — discard any in-flight draft.
    state.editingIdx = idx;
    state.inventoryDraft = { ...state.inventory[idx] };
    state.editingNew = false;
    renderInventory();
    const first = $(`#inventory-body tr[data-idx="${idx}"].edit-mode [data-f="name"]`);
    if (first) first.focus();
    return;
  }
  if (e.target.closest('[data-cancel-edit]')) {
    if (state.editingNew) state.inventory.splice(state.editingIdx, 1);
    state.editingIdx = null;
    state.inventoryDraft = null;
    state.editingNew = false;
    renderInventory();
    return;
  }
  if (e.target.closest('[data-done-edit]')) {
    if (state.inventoryDraft != null && state.editingIdx != null) {
      // Treat a Done on a blank new item as cancel.
      if (state.editingNew && !String(state.inventoryDraft.name || '').trim()) {
        state.inventory.splice(state.editingIdx, 1);
      } else {
        state.inventory[state.editingIdx] = { ...state.inventory[state.editingIdx], ...state.inventoryDraft };
        await run(saveInventoryNow);
      }
    }
    state.editingIdx = null;
    state.inventoryDraft = null;
    state.editingNew = false;
    renderInventory();
    return;
  }
  if (e.target.closest('[data-delete-item]')) {
    e.stopPropagation();
    const item = state.inventory[idx];
    if (!confirm(`Delete "${item.name || 'this item'}" from inventory?`)) return;
    state.inventory.splice(idx, 1);
    if (state.editingIdx === idx) { state.editingIdx = null; state.inventoryDraft = null; state.editingNew = false; }
    else if (state.editingIdx != null && state.editingIdx > idx) state.editingIdx -= 1;
    renderInventory();
    await run(saveInventoryNow);
    return;
  }
});

$('#btn-add-item').addEventListener('click', () => {
  $('#inventory-search').value = '';
  $('#inventory-category').value = '';
  const newItem = { id: `item-${Date.now()}`, name: '', hsn: '', unit: 'Litre', purchasePrice: '', price: 0, mrp: '', gstRate: 18, igstRate: 0, stockQty: 0 };
  state.inventory.unshift(newItem);
  state.editingIdx = 0;
  state.inventoryDraft = { ...newItem };
  state.editingNew = true;
  resetInventoryPage();
  const input = $('#inventory-body tr[data-idx="0"].edit-mode [data-f="name"]');
  if (input) { input.scrollIntoView({ block: 'center' }); input.focus(); }
});

async function saveInventoryNow() {
  state.inventory = await run(() => window.api.saveInventory(state.inventory));
}

// ---- import / export ----
$('#btn-export-items').addEventListener('click', () => exportCsv('Inventory.csv', catalogueExportRows(state.inventory)));

$('#btn-import-items').addEventListener('click', async () => {
  const text = await run(() => window.api.openCsv());
  if (text == null) return;
  let result, message;
  try {
    if (isCatalogueCsv(text)) {
      result = mergeCatalogue(state.inventory, parseCatalogueCsv(text), margins());
      const r = result;
      const changes = [r.priceUp && `${r.priceUp} price increase${r.priceUp === 1 ? '' : 's'}`,
        r.priceDown && `${r.priceDown} decrease${r.priceDown === 1 ? '' : 's'}`].filter(Boolean).join(', ');
      message = `Price list: ${r.added} new item(s), ${r.updated} updated${changes ? ` (${changes})` : ''}.`
        + (r.notInList ? `\n${r.notInList} price-list item(s) already in inventory are not in this file — they are kept.` : '')
        + '\nSelling prices are recalculated from your margins; prices you set yourself are kept. Continue?';
    } else {
      result = mergeInventoryCsv(state.inventory, text);
      message = `Import: ${result.added} new item(s), ${result.updated} updated${result.skipped ? `, ${result.skipped} row(s) without a name skipped` : ''}. Continue?`;
    }
  } catch (err) {
    return toast(err.message, true);
  }
  if (!result.added && !result.updated) return toast('No items found in that file', true);
  if (!confirm(message)) return;
  state.inventory = await run(() => window.api.saveInventory(result.items));
  $('#inventory-search').value = '';
  resetInventoryPage();
  toast(`Imported ${result.added} new, updated ${result.updated}`);
});

// ---------- appearance (light / dark / system), per device ----------
const THEME_NAMES = { light: 'Light', dark: 'Dark', system: 'System' };

function currentTheme() {
  try { return localStorage.getItem('maruti.theme') || 'light'; } catch { return 'light'; }
}

function applyTheme(theme) {
  try { localStorage.setItem('maruti.theme', theme); } catch {}
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  renderTheme();
}

function renderTheme() {
  const theme = currentTheme();
  $$('#theme-choice button').forEach((b) => b.classList.toggle('active', b.dataset.themeChoice === theme));
  $('#pf-theme').textContent = THEME_NAMES[theme];
}

$('#theme-choice').addEventListener('click', (e) => {
  if (e.target.dataset.themeChoice) applyTheme(e.target.dataset.themeChoice);
});
renderTheme();

// ---------- settings ----------
const SETTING_FIELDS = ['shopName', 'shopAddress', 'gstin', 'phone', 'invoicePrefix', 'estimatePrefix', 'terms', 'claudeApiKey', 'claudeModel'];

function renderSettings() {
  SETTING_FIELDS.forEach((f) => { $(`#s-${f}`).value = state.settings[f] ?? ''; });
  $('#brand-name').textContent = state.settings.shopName || 'Maruti Paint';
  $('#btn-profile').textContent = initials(state.settings.shopName);
}

$('#btn-save-settings').addEventListener('click', async () => {
  const next = {};
  SETTING_FIELDS.forEach((f) => { next[f] = $(`#s-${f}`).value.trim(); });
  next.gstin = next.gstin.toUpperCase();
  if (!next.shopName) return toast('Shop name is required', true);
  if (next.gstin && !/^[0-9]{2}[A-Z0-9]{13}$/.test(next.gstin)) {
    return toast('GSTIN should be 15 characters (e.g. 10ABCDE1234F1Z5)', true);
  }
  if (!next.invoicePrefix || !next.estimatePrefix) return toast('Number prefixes cannot be empty', true);
  if (next.invoicePrefix === next.estimatePrefix) return toast('Invoice and estimate prefixes must be different', true);
  state.settings = await run(() => window.api.saveSettings(next));
  renderSettings();
  await refreshNextNumbers();
  toast('Settings saved');
});

async function showDataDir() {
  const { dataDir } = await window.api.dataInfo();
  $('#data-dir').textContent = dataDir;
}

$('#btn-open-folder').addEventListener('click', () => run(() => window.api.openDataFolder()));
$('#btn-backup').addEventListener('click', async () => {
  const dest = await run(() => window.api.backup());
  if (dest) toast('Backup saved');
});
$('#btn-change-folder').addEventListener('click', async () => {
  if (!confirmDiscard()) return;
  const dir = await run(() => window.api.changeDataFolder());
  if (!dir) return;
  await loadAll();
  toast('Now using the new data folder');
});

// ---------- phone sync ----------
function syncStatus(msg, kind = '') {
  const el = $('#sync-status');
  el.textContent = msg;
  el.className = `sync-status ${kind}`;
}

const billsWord = (n) => `${n} bill${n === 1 ? '' : 's'}`;

function conflictMessage(numbers) {
  return `Stopped: ${numbers.join(', ')} exist${numbers.length === 1 ? 's' : ''} on both devices as different bills. `
    + 'Two computers are probably using the same invoice prefix — give each its own prefix in Settings (e.g. MP- and MPL-), then sync again.';
}

// Reload everything after a sync, without losing a bill being typed.
async function reloadAfterSync() {
  [state.settings, state.inventory, state.customers] = await Promise.all([
    window.api.getSettings(), window.api.getInventory(), window.api.getCustomers(),
  ]);
  renderSettings();
  renderInventory();
  await Promise.all([refreshNextNumbers(), refreshInvoices()]);
  if (!state.dirty && state.invoice.number) {
    const fresh = await window.api.getInvoice(state.invoice.number);
    state.invoice = fresh ? { ...fresh, lines: fresh.lines.map((l) => ({ ...emptyLine(), ...l })) } : blankInvoice(state.invoice.type);
  }
  renderInvoice();
  const active = $('.tab.active').dataset.tab;
  TAB_RENDER[active]?.();
}

let stopScan = null;
let scanWanted = false;

function endScan() {
  scanWanted = false;
  if (stopScan) { stopScan(); stopScan = null; }
}

async function openSync() {
  syncStatus('');
  $('#sync-dialog').showModal();
  if (IS_MOBILE) {
    syncStatus('Starting camera…');
    scanWanted = true;
    try {
      const stop = await window.api.startScan($('#scan-video'), (payload) => {
        stopScan = null;
        phoneSync(payload);
      });
      // The camera may finish starting after the user already chose to type the code.
      if (!scanWanted) { stop(); return; }
      stopScan = stop;
      syncStatus('Point the camera at the QR code on the computer.');
    } catch (err) {
      syncStatus(`Camera not available (${err.message}). Type the address and code instead.`, 'error');
      $('.sync-type').open = true;
    }
    return;
  }
  syncStatus('Starting…');
  try {
    const { qr, code, urls } = await window.api.syncStart();
    $('#sync-qr').src = qr;
    $('#sync-code').textContent = code;
    $('#sync-addr').textContent = urls[0].replace('http://', '');
    syncStatus('Waiting for the phone…');
  } catch (err) {
    syncStatus(err.message, 'error');
  }
}

function closeSync() {
  endScan();
  if (!IS_MOBILE) window.api.syncStop().catch(() => {});
  if ($('#sync-dialog').open) $('#sync-dialog').close();
}

async function phoneSync(payload) {
  endScan();
  if (state.dirty && !confirm('Save or discard the bill you are typing first? Press OK to sync anyway (the open bill stays as it is).')) {
    closeSync();
    return;
  }
  syncStatus('Connecting to the computer…');
  try {
    const res = await window.api.syncWith(payload, (msg) => syncStatus(msg));
    try { localStorage.setItem('maruti.lastSync', new Date().toISOString()); } catch {}
    await reloadAfterSync();
    syncStatus(`Synced with ${res.shopName || 'computer'}: ${billsWord(res.stats.toComputer)} sent, ${billsWord(res.stats.toPhone)} received.`, 'ok');
  } catch (err) {
    syncStatus(err.conflicts ? conflictMessage(err.conflicts) : err.message, 'error');
  }
}

if (!IS_MOBILE) {
  window.api.onSyncEvent(async (ev) => {
    if (ev.type === 'synced') {
      await reloadAfterSync();
      syncStatus(`Synced: ${billsWord(ev.stats.toComputer)} received from the phone, ${billsWord(ev.stats.toPhone)} sent to it. You can sync again or close this window.`, 'ok');
      toast('Phone sync complete');
    } else if (ev.type === 'conflict') {
      syncStatus(conflictMessage(ev.conflicts), 'error');
    } else if (ev.type === 'error') {
      syncStatus(`Sync failed: ${ev.message}`, 'error');
    } else if (ev.type === 'stopped' && $('#sync-dialog').open) {
      syncStatus('Sync closed. Click Sync phone to start again.');
    }
  });
}

$('#btn-sync').addEventListener('click', openSync);
$('#sync-close').addEventListener('click', closeSync);
$('#sync-dialog').addEventListener('cancel', closeSync);
$('#sync-connect').addEventListener('click', () => {
  const addr = $('#sync-in-addr').value.trim();
  const code = $('#sync-in-code').value.trim().toUpperCase();
  if (!addr || !code) return syncStatus('Enter both the address and the code shown on the computer.', 'error');
  const url = /^https?:\/\//.test(addr) ? addr : `http://${addr.includes(':') ? addr : `${addr}:47800`}`;
  phoneSync({ urls: [url], code });
});

// ---------- purchases ----------
function emptyPurchaseLine() {
  return { item: '', itemId: '', category: '', hsn: '', qty: '', purchasePrice: '', gstRate: 18, igstRate: 0 };
}

// Infer a stocking unit from the item name — used when auto-creating an
// inventory row from a scanned purchase line. Same heuristics as the CSV
// import: ML / LT / KG / G / MTR; defaults to Piece.
function inferUnitFromName(name) {
  const n = String(name || '').toUpperCase();
  if (/\d+\s*ML\b/.test(n)) return 'ml';
  if (/\d+\s*(LTR?|LITRE)\b/.test(n) || /\bLT\b/.test(n)) return 'Litre';
  if (/\d+\s*KG\b/.test(n)) return 'Kg';
  if (/\d+\s*G\b/.test(n)) return 'Gram';
  if (/\bMTR\b/.test(n)) return 'Roll';
  return 'Piece';
}

// Loose canonical form for item names: lowercase, collapse whitespace, strip
// punctuation, and canonicalize any trailing pack size ("1LT", "1 L", "1 LITRE"
// → "1 l"; "500ML" → "500 ml"). Lets "Ace Sparc  1LT" and "ace sparc 1 l" match.
function fuzzyNameKey(name) {
  let s = String(name || '').toLowerCase().trim();
  if (!s) return '';
  s = s.replace(/[(),"'`]/g, ' ').replace(/\s+/g, ' ');
  s = s.replace(/(\d+(?:\.\d+)?)\s*(ml|l|lt|ltr|litre|kg|g|gm|gms)\b/g, (_, n, u) => {
    const unit = (u === 'ml') ? 'ml'
      : (u === 'l' || u === 'lt' || u === 'ltr' || u === 'litre') ? 'l'
      : (u === 'kg') ? 'kg' : 'g';
    return `${n} ${unit}`;
  });
  return s.replace(/\s+/g, ' ').trim();
}

function findInventoryByFuzzyName(name) {
  const key = fuzzyNameKey(name);
  if (!key) return null;
  return state.inventory.find((i) => norm(i.name) === norm(name))
    || state.inventory.find((i) => fuzzyNameKey(i.name) === key) || null;
}

// Decide whether a scanned item name already lives in inventory, is close to
// an existing one, or is brand new. Token-set Jaccard over whitespace tokens.
function inventoryMatchState(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return { kind: 'empty' };
  const exact = findInventoryByFuzzyName(trimmed);
  if (exact) return { kind: 'exact', name: exact.name };
  const tokens = new Set(trimmed.toUpperCase().split(/\s+/).filter(Boolean));
  if (!tokens.size) return { kind: 'new' };
  const scored = [];
  for (const inv of state.inventory) {
    const invName = String(inv.name || '').trim();
    if (!invName) continue;
    const invTokens = new Set(invName.toUpperCase().split(/\s+/).filter(Boolean));
    let overlap = 0;
    for (const t of tokens) if (invTokens.has(t)) overlap += 1;
    const union = tokens.size + invTokens.size - overlap;
    const score = union ? overlap / union : 0;
    if (score >= 0.5) scored.push({ name: invName, score });
  }
  if (!scored.length) return { kind: 'new' };
  scored.sort((a, b) => b.score - a.score);
  return { kind: 'similar', suggestions: scored.slice(0, 3) };
}

function renderMatchBadge(state) {
  if (state.kind === 'empty') return '<span class="match-badge match-empty" data-match-slot></span>';
  if (state.kind === 'exact') return `<span class="match-badge match-exact" data-match-slot title="Matched: ${esc(state.name)}">✓ Matched</span>`;
  if (state.kind === 'new') return '<span class="match-badge match-new" data-match-slot title="This item does not exist in inventory — will be added on save">+ Will add to inventory</span>';
  const picks = state.suggestions.map((p) => `<button type="button" class="match-pick" data-pl-merge="${esc(p.name)}" title="Use this inventory name">${esc(p.name)}</button>`).join(' ');
  return `<div class="match-row" data-match-slot><span class="match-badge match-similar">⚠ Similar:</span> ${picks} <button type="button" class="match-pick-new" data-pl-keep title="Keep the scanned name and add as new">+ Add as new</button></div>`;
}

function blankPurchaseDraft() {
  return {
    id: '',
    supplier: '',
    supplierGstin: '',
    invoiceNo: '',
    date: today(),
    lines: [emptyPurchaseLine()],
  };
}

function purchaseLineAmount(l) {
  const qty = Number(l.qty) || 0;
  const purchasePrice = Number(l.purchasePrice) || 0;
  return Calc.round2(qty * purchasePrice);
}

function purchaseTotals(draft) {
  let subtotal = 0;
  let gst = 0;
  for (const l of draft.lines) {
    const amount = purchaseLineAmount(l);
    subtotal += amount;
    gst += Calc.round2((amount * (Number(l.gstRate) || 0)) / 100);
  }
  subtotal = Calc.round2(subtotal);
  gst = Calc.round2(gst);
  return { subtotal, gst, total: Calc.round2(subtotal + gst) };
}

function renderPurchases() {
  const list = state.purchases;
  const body = $('#purchase-body');
  applyHeaderSortMarkers($('#purchase-list-table'), state.purchasesSort);
  // Flatten to a row per line item. Each flat row inherits the bill's
  // supplier/invoice/date fields so sort works across line-level columns too.
  const flat = [];
  for (const p of list) {
    const lines = p.lines && p.lines.length ? p.lines : [{}];
    lines.forEach((l, lineIdx) => {
      flat.push({
        purchaseId: p.id,
        supplier: p.supplier || '',
        invoiceNo: p.invoiceNo || '',
        date: p.date || '',
        item: l.item || '',
        qty: l.qty === '' || l.qty == null ? null : Number(l.qty),
        purchasePrice: l.purchasePrice === '' || l.purchasePrice == null ? null : Number(l.purchasePrice),
        lineIdx,
      });
    });
  }
  // Default sort: newest date first + supplier A→Z. Overridden by click-to-sort.
  const sort = state.purchasesSort;
  if (sort.field) {
    flat.sort((a, b) => compareValues(a[sort.field], b[sort.field], sort.dir));
  } else {
    flat.sort((a, b) => String(b.date).localeCompare(String(a.date))
      || String(a.supplier).localeCompare(String(b.supplier))
      || a.lineIdx - b.lineIdx);
  }
  // Only show × on the first row of each bill — click any row to open the bill.
  const firstSeen = new Set();
  body.innerHTML = flat.map((r) => {
    const showDel = !firstSeen.has(r.purchaseId);
    firstSeen.add(r.purchaseId);
    return `<tr data-pur-id="${esc(r.purchaseId)}" class="inv-row">
      <td><div class="i-name">${esc(r.supplier) || '<span class="sub">(no supplier)</span>'}</div></td>
      <td data-label="Bill">${esc(r.invoiceNo || '—')}</td>
      <td data-label="Date">${esc(r.date || '—')}</td>
      <td data-label="Item">${esc(r.item || '—')}</td>
      <td class="c-num" data-label="Qty">${r.qty == null ? '—' : esc(r.qty)}</td>
      <td class="c-num" data-label="Rate ₹">${r.purchasePrice == null ? '—' : `₹${formatINR(r.purchasePrice)}`}</td>
      <td class="c-del">${showDel ? `<button class="icon-btn" data-delete-purchase title="Delete whole bill" aria-label="Delete bill">×</button>` : ''}</td>
    </tr>`;
  }).join('');
  $('#purchase-empty').hidden = list.length > 0;
  $('#pur-count').textContent = list.length ? `${list.length} bill${list.length === 1 ? '' : 's'}` : '';
}

function renderPurchaseEditor() {
  if (!state.purchaseDraft) { $('#purchase-editor').hidden = true; return; }
  $('#purchase-editor').hidden = false;
  const d = state.purchaseDraft;
  $('#purchase-editor-title').textContent = d.id ? `Edit bill ${d.invoiceNo || ''}` : 'New purchase bill';
  $('#pur-supplier').value = d.supplier;
  $('#pur-gstin').value = d.supplierGstin;
  $('#pur-invoice-no').value = d.invoiceNo;
  $('#pur-date').value = d.date;
  $('#pur-lines-body').innerHTML = d.lines.map((l, i) => purchaseLineRow(l, i)).join('');
  const t = purchaseTotals(d);
  $('#pur-subtotal').textContent = `₹${formatINR(t.subtotal)}`;
  $('#pur-gst').textContent = `₹${formatINR(t.gst)}`;
  $('#pur-grand').textContent = `₹${formatINR(t.total)}`;
}

function purchaseLineRow(l, i) {
  const amount = purchaseLineAmount(l);
  const badge = renderMatchBadge(inventoryMatchState(l.item));
  return `<tr data-line="${i}">
    <td>
      <input data-pl-f="item" value="${esc(l.item)}" placeholder="Item name" list="inventory-datalist">
      ${badge}
    </td>
    <td data-label="Category"><input data-pl-f="category" value="${esc(l.category || '')}" placeholder="e.g. ACE"></td>
    <td data-label="HSN"><input data-pl-f="hsn" value="${esc(l.hsn || '')}" placeholder="e.g. 3209"></td>
    <td class="c-num" data-label="Qty"><input data-pl-f="qty" class="num" type="number" min="0" step="any" value="${esc(l.qty)}"></td>
    <td class="c-num" data-label="Rate ₹"><input data-pl-f="purchasePrice" class="num" type="number" min="0" step="0.01" value="${esc(l.purchasePrice)}"></td>
    <td class="c-num" data-label="CGST %"><input data-pl-f="cgstRate" class="num" type="number" min="0" max="50" step="any" value="${esc(halfGst(l.gstRate))}"></td>
    <td class="c-num" data-label="SGST %"><input data-pl-f="sgstRate" class="num" type="number" min="0" max="50" step="any" value="${esc(halfGst(l.gstRate))}"></td>
    <td class="c-num" data-label="Amount">₹${formatINR(amount)}</td>
    <td class="c-del"><button class="icon-btn" data-delete-pl title="Delete line">×</button></td>
  </tr>`;
}

function openPurchaseEditor(draft) {
  state.purchaseDraft = draft || blankPurchaseDraft();
  // Populate inventory datalist for the item picker.
  let dl = $('#inventory-datalist');
  if (!dl) {
    dl = document.createElement('datalist');
    dl.id = 'inventory-datalist';
    document.body.appendChild(dl);
  }
  dl.innerHTML = state.inventory.map((i) => `<option value="${esc(i.name)}">`).join('');
  renderPurchaseEditor();
  $('#purchase-list-card').hidden = true;
  $('#purchase-editor').scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function closePurchaseEditor() {
  state.purchaseDraft = null;
  $('#purchase-editor').hidden = true;
  $('#purchase-list-card').hidden = false;
  renderPurchases();
}

$('#purchase-list-table thead').addEventListener('click', (e) => {
  const th = e.target.closest('th[data-sort]');
  if (!th) return;
  state.purchasesSort = cycleSort(state.purchasesSort, th.dataset.sort);
  renderPurchases();
});
$('#btn-add-purchase').addEventListener('click', () => openPurchaseEditor());
$('#btn-export-purchase').addEventListener('click', () => {
  const draft = state.purchaseDraft;
  if (!draft) return;
  exportCsv(`Purchase-${String(draft.invoiceNo || 'bill').replace(/[^A-Za-z0-9_-]/g, '_')}.csv`, Calc.purchaseExportRows(draft));
});
$('#btn-import-purchase').addEventListener('click', async () => {
  if (state.purchaseDraft && !confirm('Replace the open purchase draft with an imported bill? Unsaved changes will be lost.')) return;
  try {
    const text = await window.api.openCsv();
    if (text == null) return;
    const imported = Calc.parsePurchaseCsv(text);
    const existing = imported.supplier && imported.invoiceNo && state.purchases.find((p) =>
      norm(p.supplier) === norm(imported.supplier) && norm(p.invoiceNo) === norm(imported.invoiceNo));
    if (existing && !confirm('This supplier invoice already exists. Open the imported CSV as an edit to that bill?')) return;
    openPurchaseEditor({ ...blankPurchaseDraft(), ...(existing || {}), ...imported, date: imported.date || today() });
    toast(`Imported ${imported.lines.length} line(s) — review and save to update stock`);
  } catch (err) {
    toast(err.message, true);
  }
});
$('#btn-scan-bill').addEventListener('click', () => {
  if (!state.settings.claudeApiKey) {
    toast('Add your Claude API key in Settings → Scan supplier bills first', true);
    showTab('settings');
    return;
  }
  $('#scan-file').value = '';
  $('#scan-file').click();
});

$('#scan-file').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  toast('Scanning bill… this takes 3–8 seconds');
  try {
    const imageBase64 = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onerror = () => reject(new Error('Could not read the photo'));
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.readAsDataURL(file);
    });
    const { draft, usage, model } = await window.api.scanBill({ imageBase64, imageMediaType: file.type || 'image/jpeg' });
    const d = blankPurchaseDraft();
    d.supplier = draft.supplier || '';
    d.supplierGstin = draft.supplierGstin || '';
    d.invoiceNo = draft.invoiceNo || '';
    d.date = draft.date || today();
    d.lines = (draft.lines || []).map((l) => {
      const cgst = l.cgstRate != null ? Number(l.cgstRate) : null;
      const sgst = l.sgstRate != null ? Number(l.sgstRate) : null;
      const scannedGst = cgst != null && sgst != null ? Calc.round2(cgst + sgst) : null;
      const purchasePrice = l.purchasePrice != null ? l.purchasePrice : (l.rate != null ? l.rate : '');
      const line = {
        item: l.item || '', itemId: '',
        category: l.category || '',
        hsn: l.hsn || '',
        qty: l.qty ?? '',
        purchasePrice,
        gstRate: scannedGst != null ? scannedGst : 18,
        igstRate: l.igstRate ?? 0,
      };
      // Snap scanned names to existing inventory (case / spaces / "1LT" vs
      // "1 L" tolerated) and pull Category / HSN / GST across so the user
      // doesn't have to re-enter them. Bill rate stays authoritative.
      const match = findInventoryByFuzzyName(line.item);
      if (match) {
        line.item = match.name;
        line.itemId = match.id || '';
        if (!line.category && match.category) line.category = match.category;
        if (!line.hsn && match.hsn) line.hsn = match.hsn;
        if (scannedGst == null && match.gstRate != null && match.gstRate !== '') {
          line.gstRate = Number(match.gstRate);
        }
      }
      return line;
    });
    if (!d.lines.length) d.lines = [emptyPurchaseLine()];
    openPurchaseEditor(d);
    const cached = usage && usage.cache_read_input_tokens ? ` · cache hit ${usage.cache_read_input_tokens}` : '';
    toast(`Scanned ${d.lines.length} line${d.lines.length === 1 ? '' : 's'} via ${model}${cached} — review and save`);
  } catch (err) {
    toast(`Scan failed: ${err.message}`, true);
  }
});
$('#btn-purchase-cancel').addEventListener('click', closePurchaseEditor);

$('#pur-supplier').addEventListener('input', (e) => { if (state.purchaseDraft) state.purchaseDraft.supplier = e.target.value; });
$('#pur-gstin').addEventListener('input', (e) => { if (state.purchaseDraft) state.purchaseDraft.supplierGstin = e.target.value; });
$('#pur-invoice-no').addEventListener('input', (e) => { if (state.purchaseDraft) state.purchaseDraft.invoiceNo = e.target.value; });
$('#pur-date').addEventListener('input', (e) => { if (state.purchaseDraft) state.purchaseDraft.date = e.target.value; });

// When a purchase line is linked to an existing inventory row, copy the
// item's HSN / category / GST / purchase rate into the line so the user
// doesn't have to retype them. A new selection supplies the item's details;
// subsequent events for the same item preserve the user's edits.
function autofillPurchaseLineFromInventory(tr, line) {
  const match = findInventoryByFuzzyName(line.item);
  if (!match) return;
  const changedItem = !line.itemId || line.itemId !== match.id;
  // Snap the line's item text to the canonical inventory name so downstream
  // save logic matches it exactly (and future scans look identical).
  if (line.item !== match.name) {
    line.item = match.name;
    const input = tr && tr.querySelector('[data-pl-f="item"]');
    if (input) input.value = match.name;
  }
  line.itemId = match.id || '';
  const set = (field, value) => {
    if (!changedItem && (value == null || value === '')) return;
    if (!changedItem && line[field] !== '' && line[field] != null) return;
    line[field] = value ?? '';
    const input = tr.querySelector(`[data-pl-f="${field}"]`);
    if (input) input.value = line[field];
  };
  set('category', match.category || '');
  set('hsn', match.hsn || '');
  set('purchasePrice', match.purchasePrice !== '' && match.purchasePrice != null ? match.purchasePrice : match.dealerPrice);
  if ((changedItem || line.gstRate == null || line.gstRate === '' || line.gstRate === 18) && match.gstRate != null && match.gstRate !== '') {
    line.gstRate = Number(match.gstRate);
    const half = halfGst(line.gstRate);
    const c = tr.querySelector('[data-pl-f="cgstRate"]');
    const s = tr.querySelector('[data-pl-f="sgstRate"]');
    if (c) c.value = half;
    if (s) s.value = half;
  }
  if (changedItem || line.igstRate == null || line.igstRate === '' || line.igstRate === 0) {
    line.igstRate = match.igstRate ?? 0;
    const input = tr.querySelector('[data-pl-f="igstRate"]');
    if (input) input.value = line.igstRate;
  }
}

function handlePurchaseLineEvent(e) {
  const f = e.target.dataset.plF;
  if (!f || !state.purchaseDraft) return;
  const tr = e.target.closest('tr');
  const idx = Number(tr.dataset.line);
  const line = state.purchaseDraft.lines[idx];
  // CGST / SGST: mirror each other, store as full gstRate.
  if (TAX_FIELDS[f]) {
    line.gstRate = gstFromHalf(e.target.value);
    tr.querySelector(`[data-pl-f="${TAX_FIELDS[f]}"]`).value = e.target.value;
  } else if (f === 'igstRate') {
    line.igstRate = e.target.value === '' ? 0 : Number(e.target.value);
  } else {
    const numeric = ['qty', 'purchasePrice'];
    line[f] = numeric.includes(f) ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value;
    if (f === 'item') {
      autofillPurchaseLineFromInventory(tr, line);
      const slot = tr.querySelector('[data-match-slot]');
      if (slot) slot.outerHTML = renderMatchBadge(inventoryMatchState(line.item));
    }
  }
  tr.querySelector('[data-label="Amount"]').textContent = `₹${formatINR(purchaseLineAmount(line))}`;
  const t = purchaseTotals(state.purchaseDraft);
  $('#pur-subtotal').textContent = `₹${formatINR(t.subtotal)}`;
  $('#pur-gst').textContent = `₹${formatINR(t.gst)}`;
  $('#pur-grand').textContent = `₹${formatINR(t.total)}`;
}

// `input` fires on each keystroke and (in most browsers) on datalist pick;
// `change` is the one event that *always* fires when a datalist option is
// committed, even if the browser skipped `input`. Listen to both.
$('#pur-lines-body').addEventListener('input', handlePurchaseLineEvent);
$('#pur-lines-body').addEventListener('change', handlePurchaseLineEvent);
// Some native datalist pickers commit their value only as focus leaves.
$('#pur-lines-body').addEventListener('focusout', (e) => {
  if (e.target.dataset.plF === 'item') handlePurchaseLineEvent(e);
});

$('#pur-lines-body').addEventListener('click', (e) => {
  if (e.target.matches('[data-delete-pl]')) {
    const idx = Number(e.target.closest('tr').dataset.line);
    state.purchaseDraft.lines.splice(idx, 1);
    if (!state.purchaseDraft.lines.length) state.purchaseDraft.lines.push(emptyPurchaseLine());
    renderPurchaseEditor();
    return;
  }
  const mergeBtn = e.target.closest('[data-pl-merge]');
  if (mergeBtn && state.purchaseDraft) {
    const tr = mergeBtn.closest('tr');
    const idx = Number(tr.dataset.line);
    const line = state.purchaseDraft.lines[idx];
    line.item = mergeBtn.dataset.plMerge;
    tr.querySelector('[data-pl-f="item"]').value = line.item;
    autofillPurchaseLineFromInventory(tr, line);
    const slot = tr.querySelector('[data-match-slot]');
    if (slot) slot.outerHTML = renderMatchBadge(inventoryMatchState(line.item));
    tr.querySelector('[data-label="Amount"]').textContent = `₹${formatINR(purchaseLineAmount(line))}`;
    return;
  }
  const keepBtn = e.target.closest('[data-pl-keep]');
  if (keepBtn && state.purchaseDraft) {
    // Force "will add as new" by downgrading state.kind — we just re-render as
    // if nothing similar existed. The user can still type to change the name.
    const tr = keepBtn.closest('tr');
    const slot = tr.querySelector('[data-match-slot]');
    if (slot) slot.outerHTML = '<span class="match-badge match-new" data-match-slot title="Will be added to inventory on save">+ Will add to inventory</span>';
  }
});

$('#btn-add-pur-line').addEventListener('click', () => {
  if (!state.purchaseDraft) return;
  state.purchaseDraft.lines.push(emptyPurchaseLine());
  renderPurchaseEditor();
});

$('#purchase-body').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-pur-id]');
  if (!tr) return;
  const id = tr.dataset.purId;
  const p = state.purchases.find((x) => x.id === id);
  if (!p) return;
  if (e.target.matches('[data-delete-purchase]')) {
    if (!confirm(`Delete bill ${p.invoiceNo || '(no number)'}? This will also undo the stock added by it.`)) return;
    // Reverse stock
    for (const l of p.lines) {
      const idx = state.inventory.findIndex((i) => norm(i.name) === norm(l.item));
      if (idx >= 0) state.inventory[idx].stockQty = Calc.round2((Number(state.inventory[idx].stockQty) || 0) - (Number(l.qty) || 0));
    }
    state.purchases = state.purchases.filter((x) => x.id !== id);
    run(() => Promise.all([
      window.api.savePurchases(state.purchases),
      window.api.saveInventory(state.inventory),
    ])).then(() => { renderPurchases(); renderInventory(); toast('Purchase bill deleted and stock reversed'); });
    return;
  }
  openPurchaseEditor({ ...p, lines: p.lines.map((l) => ({ ...l })) });
});

$('#btn-save-purchase').addEventListener('click', async () => {
  const d = state.purchaseDraft;
  if (!d) return;
  // Validate
  d.lines = d.lines.filter((l) => l.item.trim() && Number(l.qty) > 0);
  if (!d.lines.length) return toast('Add at least one line (item + qty > 0)', true);
  if (!d.supplier.trim()) return toast('Supplier name is required', true);
  const isNew = !d.id;
  if (isNew) d.id = `pur-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  // Replace or add
  const idx = state.purchases.findIndex((x) => x.id === d.id);
  // When editing, reverse the old stock additions before applying the new ones.
  let old = idx >= 0 ? state.purchases[idx] : null;
  if (old) {
    for (const l of old.lines) {
      const i = state.inventory.findIndex((x) => norm(x.name) === norm(l.item));
      if (i >= 0) state.inventory[i].stockQty = Calc.round2((Number(state.inventory[i].stockQty) || 0) - (Number(l.qty) || 0));
    }
  }
  // Apply new additions — create new inventory rows for unmatched lines, then
  // add stock, sync HSN / tax / category uniformly on every matched row.
  const matched = [];
  const created = [];
  for (const l of d.lines) {
    let i = state.inventory.findIndex((x) => norm(x.name) === norm(l.item));
    if (i < 0) {
      const purchasePrice = Number(l.purchasePrice) || 0;
      const newItem = {
        id: `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: String(l.item || '').trim(),
        hsn: l.hsn || '',
        unit: inferUnitFromName(l.item),
        purchasePrice,
        price: purchasePrice,     // sell = purchase by default; user can edit later in Inventory
        mrp: '',
        gstRate: Number(l.gstRate) || 0,
        igstRate: Number(l.igstRate) || 0,
        stockQty: 0,
      };
      if (l.category) newItem.category = l.category;
      state.inventory.push(newItem);
      i = state.inventory.length - 1;
      created.push(newItem.name);
    }
    const inv = state.inventory[i];
    const before = Number(inv.stockQty) || 0;
    const after = Calc.round2(before + (Number(l.qty) || 0));
    inv.stockQty = after;
    // Sync HSN from purchase bill (authoritative on a GST invoice).
    if (l.hsn) inv.hsn = l.hsn;
    // Sync tax rates from the bill line.
    if (l.gstRate !== '' && l.gstRate != null) inv.gstRate = Number(l.gstRate);
    if (l.igstRate !== '' && l.igstRate != null) inv.igstRate = Number(l.igstRate);
    // Always overwrite the purchase price with the latest bill rate.
    if (l.purchasePrice !== '' && l.purchasePrice != null) inv.purchasePrice = Number(l.purchasePrice);
    // Category: fill if blank only (your categorisation stays).
    if (l.category && !inv.category) inv.category = l.category;
    matched.push(`${inv.name}: ${before}→${after}`);
  }
  d.updatedAt = new Date().toISOString();
  if (!d.createdAt) d.createdAt = d.updatedAt;
  if (idx >= 0) state.purchases[idx] = d;
  else state.purchases.push(d);
  await run(() => Promise.all([
    window.api.savePurchases(state.purchases),
    window.api.saveInventory(state.inventory),
  ]));
  const parts = [`${isNew ? 'Saved' : 'Updated'} bill from ${d.supplier}`];
  if (matched.length) parts.push(`stock: ${matched.join(' | ')}`);
  if (created.length) parts.push(`new inventory items: ${created.join(', ')}`);
  toast(parts.join(' · '));
  closePurchaseEditor();
  renderInventory();
});

// ---------- boot ----------
async function loadAll() {
  [state.settings, state.inventory, state.customers, state.purchases] = await Promise.all([
    window.api.getSettings(),
    window.api.getInventory(),
    window.api.getCustomers(),
    window.api.getPurchases ? window.api.getPurchases() : Promise.resolve([]),
  ]);
  // Migrate purchase lines from the old `rate` field to `purchasePrice`.
  state.purchases = (state.purchases || []).map((p) => ({
    ...p,
    lines: (p.lines || []).map((l) => {
      if (l.purchasePrice == null && l.rate != null) {
        const { rate, ...rest } = l;
        return { ...rest, purchasePrice: rate };
      }
      return l;
    }),
  }));
  state.invoice = blankInvoice();
  state.dirty = false;
  renderSettings();
  renderInventory();
  await Promise.all([refreshNextNumbers(), refreshInvoices()]);
  renderInvoice();
  await showDataDir();
}

run(loadAll);
