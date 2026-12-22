// Phone implementation of `window.api` (the desktop one lives in preload.js).
// Bundled by scripts/build-mobile.js into www/mobile-api.js.
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';
import { CapacitorHttp, registerPlugin } from '@capacitor/core';
import jsQR from 'jsqr';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import { createStorage } from '../src/storage.js';

const ROOT = 'MarutiPaints';
const DATA = Directory.Data; // private app storage; the computer is the backup via sync
const full = (rel) => `${ROOT}/${rel}`;

async function exists(rel) {
  try {
    await Filesystem.stat({ path: full(rel), directory: DATA });
    return true;
  } catch {
    return false;
  }
}

const adapter = {
  async read(rel) {
    if (!(await exists(rel))) return null;
    const r = await Filesystem.readFile({ path: full(rel), directory: DATA, encoding: Encoding.UTF8 });
    return r.data;
  },
  async write(rel, text) {
    await Filesystem.writeFile({ path: full(rel), data: text, directory: DATA, encoding: Encoding.UTF8, recursive: true });
  },
  async list(dir) {
    try {
      const r = await Filesystem.readdir({ path: full(dir), directory: DATA });
      return r.files.map((f) => (typeof f === 'string' ? f : f.name));
    } catch {
      return [];
    }
  },
  async remove(rel) {
    try {
      await Filesystem.deleteFile({ path: full(rel), directory: DATA });
    } catch {
      // already gone
    }
  },
  exists,
  async mkdir(dir) {
    if (await exists(dir)) return;
    await Filesystem.mkdir({ path: full(dir), directory: DATA, recursive: true });
  },
};

// Phone bills get their own number series so they never clash with the computer's.
// Each phone app has its own bill series so bills never clash on sync:
// "Maruti Paint" MPM- / ESTM-, "Maruti Paint (New)" MPN- / ESTN-.
const PHONE_PREFIX = window.APP_FLAVOR === 'modern' ? 'N' : 'M';
const store = createStorage(adapter, { initialInventory: [], defaults: { invoicePrefix: `MP${PHONE_PREFIX}-`, estimatePrefix: `EST${PHONE_PREFIX}-` } });
// Initialize missing files only; APK updates preserve existing inventory.
const ready = store.init();
const when = (fn) => async (...args) => {
  await ready;
  return fn(...args);
};

const WhatsAppShare = registerPlugin('WhatsAppShare'); // native code in MainActivity's package

const safeName = (s) => String(s).replace(/[^A-Za-z0-9_ -]/g, '_');

async function writeShareFile(fileName, base64OrText, text = false) {
  return Filesystem.writeFile({
    path: `share/${fileName}`,
    data: base64OrText,
    directory: Directory.Cache,
    recursive: true,
    ...(text ? { encoding: Encoding.UTF8 } : {}),
  });
}

async function shareFile(fileName, base64OrText, { text = false, title }) {
  const res = await writeShareFile(fileName, base64OrText, text);
  try {
    await Share.share({ title, url: res.uri, dialogTitle: title });
  } catch (err) {
    if (!/cancel/i.test(err.message || '')) throw err;
  }
  return res.uri;
}

// Render the filled-in invoice (#print-area) to an A4 PDF; returns base64.
// Pages are laid out from whole bill rows (never cut through a row): column
// headings on every page, a "continued" line on pages 2+, the totals and
// signature at the end with at least one row, and "Page x of y" at the foot.
const A4 = { w: 794, h: 1123, pad: 45, foot: 26 }; // CSS px at 96 dpi

function offstage(className) {
  const el = document.createElement('div');
  el.className = className;
  document.body.appendChild(el);
  return el;
}

function paginate(src) {
  const box = offstage('pdf-measure');
  const pi = box.appendChild(src.cloneNode(true));
  const table = pi.querySelector('table.pi-lines');
  const rect = (el) => el.getBoundingClientRect();
  const headH = rect(table).top - rect(pi).top;
  const theadH = rect(table.tHead).height;
  const rows = [...table.tBodies[0].rows].map((r) => rect(r).height);
  const tailH = rect(pi).bottom - rect(table).bottom + (table.tFoot ? rect(table.tFoot).height : 0);
  const cont = pi.insertBefore(continuationLine(src), pi.firstChild);
  const contH = rect(cont).height + parseFloat(getComputedStyle(cont).marginBottom);
  box.remove();

  const usable = A4.h - 2 * A4.pad - A4.foot;
  const pages = [];
  let page = [];
  let room = usable - headH - theadH;
  rows.forEach((rowH, i) => {
    if (rowH > room && page.length) {
      pages.push(page);
      page = [];
      room = usable - contH - theadH;
    }
    page.push(i);
    room -= rowH;
  });
  if (room < tailH && page.length > 1) { // totals don't fit: carry the last row over with them
    const last = page.pop();
    pages.push(page);
    page = [last];
  }
  pages.push(page);
  return pages;
}

function continuationLine(src) {
  const line = document.createElement('div');
  line.className = 'pi-cont';
  const title = src.querySelector('.pi-title .t')?.textContent || 'Invoice';
  line.textContent = `${src.querySelector('.pi-shop')?.textContent || ''} · ${title} ${src.dataset.number || ''} (continued)`;
  return line;
}

async function renderPdf() {
  const src = document.querySelector('#print-area .pi');
  const pages = paginate(src);
  const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  for (let p = 0; p < pages.length; p += 1) {
    const box = offstage('pdf-page');
    const pi = box.appendChild(src.cloneNode(true));
    const keep = new Set(pages[p]);
    [...pi.querySelector('table.pi-lines').tBodies[0].rows].forEach((row, i) => { if (!keep.has(i)) row.remove(); });
    if (p > 0) {
      pi.querySelectorAll('.pi-head, .pi-meta').forEach((el) => el.remove());
      pi.insertBefore(continuationLine(src), pi.firstChild);
    }
    if (p < pages.length - 1) {
      pi.querySelectorAll('table.pi-lines tfoot, .pi-bottom, .pi-foot').forEach((el) => el.remove());
    }
    const footer = box.appendChild(document.createElement('div'));
    footer.className = 'pi-pageno';
    footer.textContent = `${src.dataset.number || ''} · Page ${p + 1} of ${pages.length}`;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    try {
      const canvas = await html2canvas(box, { scale: 2, backgroundColor: '#ffffff', width: A4.w, height: A4.h, windowWidth: 884, logging: false });
      if (p) pdf.addPage();
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, pageW, pageH);
    } finally {
      box.remove();
    }
  }
  return pdf.output('datauristring').split(',')[1];
}

async function makePdf(number) {
  return shareFile(`${safeName(number)}.pdf`, await renderPdf(), { title: `Invoice ${number}` });
}

// Straight to WhatsApp (customer's chat if we have the number); share sheet if WhatsApp is missing.
async function shareWhatsApp(number, phone, message) {
  const file = await writeShareFile(`${safeName(number)}.pdf`, await renderPdf());
  try {
    await WhatsAppShare.share({ url: file.uri, phone: phone || '', text: message || '' });
    return { whatsapp: true };
  } catch (err) {
    await Share.share({ title: `Invoice ${number}`, text: message, url: file.uri, dialogTitle: 'Share invoice' }).catch(() => {});
    return { whatsapp: false, reason: err.message };
  }
}

function pickTextFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv,text/plain';
    input.addEventListener('change', async () => resolve(input.files[0] ? await input.files[0].text() : null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

// ---- QR scanning with the camera ----
async function startScan(video, onPayload) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let stopped = false;
  const stop = () => {
    stopped = true;
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  // Look for a QR code a few times a second; scanning every frame would
  // starve the rest of the app on slower phones.
  const tick = () => {
    if (stopped) return;
    if (video.readyState >= 2 && video.videoWidth) {
      const scale = Math.min(1, 480 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (found) {
        try {
          const payload = JSON.parse(found.data);
          if (payload.app === 'maruti-sync' && payload.code && payload.urls?.length) {
            stop();
            onPayload(payload);
            return;
          }
        } catch {
          // some other QR code; keep looking
        }
      }
    }
    setTimeout(tick, 250);
  };
  setTimeout(tick, 250);
  return stop;
}

// ---- sync with a computer ----
async function request(method, url, code, data, timeout) {
  return CapacitorHttp.request({
    method,
    url,
    headers: { 'Content-Type': 'application/json', 'X-Sync-Code': code },
    data,
    responseType: 'json',
    connectTimeout: timeout,
    readTimeout: timeout,
  });
}

// System prompt + schema kept in sync with lib/claude-scan.js. Keep both in lockstep.
const SCAN_SYSTEM = `You are an extraction assistant for Indian GST supplier purchase invoices sold to a paint shop called Maruti Paint.

The input is a photograph (often at an angle, with glare or handwriting) of a tax invoice from a paint company such as Asian Paints, Berger, Nerolac, Indigo, JK, Birla Opus, or a local supplier. Extract the structured fields. Follow these rules exactly:

Supplier
- supplier: seller/supplier company name as printed at the top (not Maruti Paint).
- supplierGstin: 15-char GSTIN of the seller; null if not clearly visible.
- invoiceNo: supplier's invoice / bill number as printed.
- date: strict YYYY-MM-DD; convert DD.MM.YYYY / DD-MM-YYYY / DD/MM/YYYY.

Line items (one per product row)
- item: full product name verbatim, including pack size if in the row.
- category: short category/brand if explicit (e.g. ACE, APEX WP, ENAMEL, PRIMER); null if not.
- hsn: HSN/SAC code.
- qty: the Qty column (pack count). Do NOT multiply by volume per pack.
- purchasePrice: per-unit purchase price in INR (Rate column on the supplier bill).
- cgstRate / sgstRate: percentages; null if the bill uses IGST.
- igstRate: percentage; null if CGST+SGST applies.
- amount: taxable value before tax; null if not clearly separate.

If a field is unreadable, set it to null — never invent. Return JSON only, matching the schema. No commentary.`;

const SCAN_TOOL = {
  name: 'extract_bill',
  description: 'Return extracted fields from the supplier invoice.',
  input_schema: {
    type: 'object',
    properties: {
      supplier: { type: 'string' },
      supplierGstin: { type: ['string', 'null'] },
      invoiceNo: { type: ['string', 'null'] },
      date: { type: ['string', 'null'] },
      lines: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            item: { type: 'string' },
            category: { type: ['string', 'null'] },
            hsn: { type: ['string', 'null'] },
            qty: { type: 'number' },
            purchasePrice: { type: 'number' },
            cgstRate: { type: ['number', 'null'] },
            sgstRate: { type: ['number', 'null'] },
            igstRate: { type: ['number', 'null'] },
            amount: { type: ['number', 'null'] },
          },
          required: ['item', 'qty', 'purchasePrice'],
        },
      },
    },
    required: ['supplier', 'lines'],
  },
};

async function scanBill({ imageBase64, imageMediaType, model }) {
  const settings = await store.getSettings();
  const apiKey = settings.claudeApiKey;
  if (!apiKey) throw new Error('Claude API key is not set. Add it in Settings → Scan on the computer, then sync.');
  if (!imageBase64) throw new Error('No image to scan.');
  const chosenModel = model || settings.claudeModel || 'claude-haiku-4-5';
  const body = {
    model: chosenModel,
    max_tokens: 4096,
    system: [{ type: 'text', text: SCAN_SYSTEM, cache_control: { type: 'ephemeral' } }],
    tools: [SCAN_TOOL],
    tool_choice: { type: 'tool', name: 'extract_bill' },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: imageMediaType || 'image/jpeg', data: imageBase64 } },
        { type: 'text', text: 'Extract per the schema. Dates must be YYYY-MM-DD. Qty = pack count, not volume.' },
      ],
    }],
  };
  const r = await CapacitorHttp.request({
    method: 'POST',
    url: 'https://api.anthropic.com/v1/messages',
    headers: {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': apiKey,
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    data: body,
    responseType: 'json',
    connectTimeout: 30000,
    readTimeout: 60000,
  });
  if (r.status !== 200) {
    const msg = r.data && r.data.error && r.data.error.message ? r.data.error.message : `HTTP ${r.status}`;
    throw new Error(msg);
  }
  const toolUse = (r.data.content || []).find((b) => b.type === 'tool_use' && b.name === 'extract_bill');
  if (!toolUse) throw new Error('Claude did not return a structured extraction.');
  return { draft: toolUse.input, usage: r.data.usage || {}, model: r.data.model || chosenModel };
}

async function syncWith({ urls, code }, progress = () => {}) {
  let base = null;
  for (const url of urls) {
    try {
      const r = await request('GET', `${url}/ping`, code, undefined, 4000);
      if (r.status === 200) { base = url; break; }
      if (r.status === 403) throw new Error('The code did not match. Scan the QR code again.');
    } catch (err) {
      if (/code did not match/.test(err.message)) throw err;
    }
  }
  if (!base) {
    throw new Error('Could not reach the computer. Check that the phone and computer are on the same Wi-Fi (or the computer is connected to this phone\'s hotspot), and that the Sync window is open on the computer. On Windows, allow Maruti Paint through the firewall when asked.');
  }
  progress('Exchanging bills…');
  const snap = await store.snapshot();
  const r = await request('POST', `${base}/sync`, code, { ...snap, device: 'Phone' }, 60000);
  if (r.status === 409) {
    const err = new Error('conflict');
    err.conflicts = r.data.conflicts || [];
    throw err;
  }
  if (r.status !== 200) throw new Error((r.data && r.data.error) || `Sync failed (${r.status})`);
  progress('Saving on the phone…');
  await store.applySnapshot(r.data.merged, { takeShop: true });
  return { stats: r.data.stats, shopName: r.data.merged.shop?.shopName };
}

// Android back button: the page closes its own overlays first (returns true);
// otherwise the app goes to the background, as Android apps normally do.
let backHandler = () => false;
App.addListener('backButton', () => {
  if (!backHandler()) App.minimizeApp();
});

window.api = {
  platform: 'android',
  renderPdf, // base64 of the current #print-area as a PDF (used by tests)
  onBack: (handler) => { backHandler = handler; },
  dataInfo: async () => ({ dataDir: 'Stored on this phone' }),
  openDataFolder: async () => {},
  changeDataFolder: async () => null,
  backup: async () => null,
  getSettings: when(store.getSettings),
  saveSettings: when(store.saveSettings),
  getInventory: when(store.getInventory),
  saveInventory: when(store.saveInventory),
  getCustomers: when(store.getCustomers),
  saveCustomers: when(store.saveCustomers),
  getPurchases: when(store.getPurchases),
  savePurchases: when(store.savePurchases),
  scanBill: when(scanBill),
  listInvoices: when(store.listInvoices),
  getInvoice: when(store.getInvoice),
  saveInvoice: when(store.saveInvoice),
  deleteInvoice: when(store.deleteInvoice),
  nextInvoiceNumber: when(store.peekNextNumber),
  openCsv: pickTextFile,
  saveCsv: async (fileName, content) => shareFile(safeName(fileName), `﻿${content}`, { text: true, title: fileName }),
  savePdf: makePdf,
  print: async (number) => ({ pdf: await makePdf(number) }),
  shareWhatsApp,
  startScan,
  syncWith: when(syncWith),
};
