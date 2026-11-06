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
  invoice: null,
  dirty: false,
  nextNumbers: { invoice: '', estimate: '' },
  historyFilter: 'all',
};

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
  $('#pf-margin').textContent = `${margins().default}% default`;
}

$('#tab-profile').addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]')?.dataset.go;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (go === 'appearance') {
    openSubpage('settings');
    $('#appearance-card').scrollIntoView({ block: 'start' });
  } else if (go === 'categories') {
    showTab('inventory');
    $('#categories-card').open = true;
    $('#categories-card').scrollIntoView({ block: 'start' });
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

// The same product and shade in its other pack sizes, smallest first.
function packSizesOf(item) {
  if (!isCatalogueItem(item)) return [];
  return state.inventory
    .filter((i) => isCatalogueItem(i) && i.product === item.product && i.productCode === item.productCode
      && i.shadeCode === item.shadeCode && i.shades === item.shades)
    .sort((a, b) => packOrder(a.pack) - packOrder(b.pack));
}

function packSwitch(line) {
  const item = findInventoryItem(line.item);
  const sizes = packSizesOf(item);
  if (sizes.length < 2) return '';
  const options = sizes.map((s) => `<option value="${esc(s.name)}"${s === item ? ' selected' : ''}>${esc(s.pack)} · ₹${formatINR(s.price)}</option>`);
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
  const cats = categoriesOf(state.inventory.filter(isCatalogueItem)).map(([c]) => c);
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
  const inCat = state.inventory.filter((i) => isCatalogueItem(i) && norm(i.category) === key);
  if (!inCat.length) return null;
  const seen = new Set();
  return inCat
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    .filter((i) => {
      const group = [i.product, i.productCode, i.shadeCode, i.shades].join('|');
      return !seen.has(group) && seen.add(group);
    })
    .map((i) => ({ item: i, label: groupLabel(i) }));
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
  const sizes = isCatalogueItem(i) ? packSizesOf(i) : [];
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
    const cats = categoriesOf(state.inventory.filter(isCatalogueItem)).map(([c]) => c);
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
  renderInvoice();
  if (!quiet) toast(`${saved.type === 'estimate' ? 'Estimate' : 'Invoice'} ${saved.number} saved`);
  return saved;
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
  const m = margins();
  const cats = categoriesOf(state.inventory);
  $('#margin-default').value = m.default;
  $('#cat-summary').textContent = `${cats.length} categories · default margin ${m.default}%`;
  $('#category-body').innerHTML = cats.map(([cat, items]) => {
    const priced = items.some(isCatalogueItem);
    const own = m.byCategory[cat];
    return `<tr data-cat="${esc(cat)}">
      <td><strong>${esc(cat)}</strong></td>
      <td class="c-num" data-label="Items">${items.length}</td>
      <td data-label="Margin %">${priced ? `<input data-cat-f="margin" class="num" type="number" min="0" step="any" value="${own ?? ''}" placeholder="${m.default}">` : '<span class="sub">—</span>'}</td>
      <td data-label="HSN"><input data-cat-f="hsn" value="${esc(commonValue(items, 'hsn'))}" placeholder="${commonValue(items, 'hsn') === '' && items.some((i) => i.hsn) ? 'mixed' : ''}"></td>
      ${Object.keys(TAX_FIELDS).map((f) => `<td data-label="${f === 'cgstRate' ? 'CGST %' : 'SGST %'}"><input data-cat-f="${f}" class="num" type="number" min="0" max="50" step="any" value="${esc(halfGst(commonValue(items, 'gstRate')))}" placeholder="mixed"></td>`).join('')}
    </tr>`;
  }).join('');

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
  return out;
}

function priceNote(item) {
  if (!isCatalogueItem(item)) return '';
  return item.priceManual
    ? '<button class="link" data-reset-price title="Go back to dealer price + margin">custom · use margin</button>'
    : `<span class="sub">+${marginFor(item, margins())}% margin</span>`;
}

function inventoryRow(item, i, names) {
  // data-label names each cell when rows become cards on the phone.
  const gst = Object.keys(TAX_FIELDS).map((f) => `<td data-label="${f === 'cgstRate' ? 'CGST %' : 'SGST %'}"><input data-f="${f}" class="num" type="number" min="0" max="50" step="any" value="${esc(halfGst(item.gstRate))}"></td>`).join('');
  const hsn = `<td data-label="HSN"><input data-f="hsn" value="${esc(item.hsn)}" placeholder="e.g. 3209"></td>`;
  const del = '<td class="c-del"><button class="icon-btn" data-delete-item title="Delete item" aria-label="Delete item">×</button></td>';
  const price = `<td data-label="Selling ₹"><input data-f="price" class="num" type="number" min="0" step="0.01" value="${esc(money(item.price))}"><div class="price-note">${priceNote(item)}</div></td>`;
  if (isCatalogueItem(item)) {
    const shade = item.shades && !item.name.includes(item.shades) ? `${item.shadeCode ? `${item.shadeCode}: ` : ''}${item.shades}` : item.shadeCode;
    const detail = [shade, item.category, item.productCode && `Code ${item.productCode}`].filter(Boolean).join(' · ');
    return `<tr data-idx="${i}">
      <td><div class="i-name">${esc(item.name)}</div><div class="sub">${esc(detail)}</div></td>
      <td data-label="Pack">${esc(item.pack || '—')}</td>
      <td class="c-num" data-label="Dealer ₹">${formatINR(item.dealerPrice)}</td>
      ${price}${hsn}${gst}${del}
    </tr>`;
  }
  const dup = item.name.trim() && names.get(norm(item.name)) > 1;
  return `<tr data-idx="${i}">
    <td><input data-f="name" value="${esc(item.name)}" placeholder="Item name (include pack size)" class="${!item.name.trim() || dup ? 'invalid' : ''}" title="${dup ? 'Duplicate item name' : ''}">
      <input data-f="brand" class="sub-input" list="brand-list" value="${esc(item.brand || '')}" placeholder="Brand"></td>
    <td data-label="Unit">${unitSelect(item.unit)}</td>
    <td class="c-num" data-label="Dealer ₹"><span class="sub">—</span></td>
    ${price}${hsn}${gst}${del}
  </tr>`;
}

function renderInventory() {
  renderCategories();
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
}

function resetInventoryPage() {
  invLimit = INV_PAGE;
  renderInventory();
}

$('#inventory-search').addEventListener('input', resetInventoryPage);
$('#inventory-category').addEventListener('change', resetInventoryPage);
$('#btn-inventory-more').addEventListener('click', () => {
  invLimit += INV_PAGE * 2;
  renderInventory();
});

$('#inventory-body').addEventListener('input', (e) => {
  const f = e.target.dataset.f;
  if (!f) return;
  const item = state.inventory[Number(e.target.closest('tr').dataset.idx)];
  if (TAX_FIELDS[f]) {
    item.gstRate = gstFromHalf(e.target.value);
    e.target.closest('tr').querySelector(`[data-f="${TAX_FIELDS[f]}"]`).value = e.target.value;
    saveInventorySoon();
    return;
  }
  item[f] = f === 'price' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value;
  if (f === 'price' && isCatalogueItem(item) && !item.priceManual) {
    item.priceManual = true;
    e.target.closest('td').querySelector('.price-note').innerHTML = priceNote(item);
  }
  if (f === 'name') {
    const key = norm(item.name);
    const dup = state.inventory.filter((i) => norm(i.name) === key).length > 1;
    e.target.classList.toggle('invalid', !key || dup);
    e.target.title = dup ? 'Duplicate item name' : '';
  }
  saveInventorySoon();
});

$('#inventory-body').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-idx]');
  if (!tr) return;
  const idx = Number(tr.dataset.idx);
  const item = state.inventory[idx];
  if (e.target.matches('[data-reset-price]')) {
    item.priceManual = false;
    item.price = sellingPrice(item.dealerPrice, marginFor(item, margins()));
    tr.querySelector('[data-f="price"]').value = money(item.price);
    tr.querySelector('.price-note').innerHTML = priceNote(item);
    saveInventorySoon();
  } else if (e.target.matches('[data-delete-item]')) {
    if (!confirm(`Delete "${item.name || 'this item'}" from inventory?`)) return;
    state.inventory.splice(idx, 1);
    renderInventory();
    saveInventorySoon();
  }
});

$('#btn-add-item').addEventListener('click', () => {
  $('#inventory-search').value = '';
  $('#inventory-category').value = '';
  state.inventory.unshift({ id: `item-${Date.now()}`, name: '', brand: '', hsn: '', unit: 'Litre', price: 0, gstRate: 18 });
  resetInventoryPage();
  const input = $('#inventory-body tr:first-child [data-f="name"]');
  input.scrollIntoView({ block: 'center' });
  input.focus();
  saveInventorySoon();
});

// ---- categories: margin, HSN and GST for a whole category ----
async function saveMargins(next) {
  state.settings = await run(() => window.api.saveSettings({ margins: next }));
}

async function saveInventoryNow() {
  state.inventory = await run(() => window.api.saveInventory(state.inventory));
}

$('#margin-default').addEventListener('change', async (e) => {
  const value = e.target.value === '' ? 0 : Number(e.target.value);
  if (!(value >= 0)) return toast('Margin cannot be negative', true);
  const next = { ...margins(), default: value };
  await saveMargins(next);
  state.inventory = applyMargins(state.inventory, next);
  await saveInventoryNow();
  renderInventory();
  toast(`Default margin set to ${value}% — selling prices updated`);
});

$('#category-body').addEventListener('change', async (e) => {
  const f = e.target.dataset.catF;
  const cat = e.target.closest('tr').dataset.cat;
  const raw = e.target.value.trim();
  const inCat = (i) => itemCategory(i) === cat;
  if (f === 'margin') {
    if (raw !== '' && !(Number(raw) >= 0)) return toast('Margin cannot be negative', true);
    const next = margins();
    next.byCategory = { ...next.byCategory };
    if (raw === '') delete next.byCategory[cat];
    else next.byCategory[cat] = Number(raw);
    await saveMargins(next);
    state.inventory = applyMargins(state.inventory, next, cat);
    toast(raw === '' ? `${cat} now uses the default margin` : `${cat}: ${raw}% margin — selling prices updated`);
  } else {
    const isTax = Boolean(TAX_FIELDS[f]);
    if (isTax && (raw === '' || !(Number(raw) >= 0 && Number(raw) <= 50))) return toast('Enter a CGST / SGST % between 0 and 50', true);
    const field = isTax ? 'gstRate' : f;
    const value = isTax ? gstFromHalf(raw) : raw;
    const count = state.inventory.filter(inCat).length;
    state.inventory = state.inventory.map((i) => (inCat(i) ? { ...i, [field]: value } : i));
    toast(`${isTax ? `CGST ${raw}% + SGST ${raw}%` : 'HSN'} set for ${count} item${count === 1 ? '' : 's'} in ${cat}`);
  }
  await saveInventoryNow();
  renderInventory();
});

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
const SETTING_FIELDS = ['shopName', 'shopAddress', 'gstin', 'phone', 'invoicePrefix', 'estimatePrefix', 'terms'];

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

// ---------- boot ----------
async function loadAll() {
  [state.settings, state.inventory, state.customers] = await Promise.all([
    window.api.getSettings(),
    window.api.getInventory(),
    window.api.getCustomers(),
  ]);
  state.invoice = blankInvoice();
  state.dirty = false;
  renderSettings();
  renderInventory();
  await Promise.all([refreshNextNumbers(), refreshInvoices()]);
  renderInvoice();
  await showDataDir();
}

run(loadAll);
