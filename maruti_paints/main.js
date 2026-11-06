const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { createStorage } = require('./lib/storage');
const { startSyncServer } = require('./lib/sync-server');

// The data folder location is remembered in a tiny pointer file. If that
// pointer is lost (e.g. app data wiped on reinstall) we fall back to
// Documents/Maruti Paints, which is where the data lives by default.
const configFile = () => path.join(app.getPath('userData'), 'config.json');
const defaultDataDir = () => path.join(app.getPath('documents'), 'Maruti Paints');

function resolveDataDir() {
  if (process.env.MARUTI_DATA_DIR) return process.env.MARUTI_DATA_DIR; // for testing
  try {
    const { dataDir } = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    if (dataDir && fs.existsSync(dataDir)) return dataDir;
  } catch {}
  return defaultDataDir();
}

let storage;
let win;
let syncSession = null;

async function openStorage(dir) {
  const next = createStorage(dir);
  await next.init();
  storage = next;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'Maruti Paint Billing',
    backgroundColor: '#f5f5f7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));

  // The window blocks closing while an invoice has unsaved changes; ask the user.
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Close without saving', 'Go back'],
      defaultId: 1,
      cancelId: 1,
      message: 'This invoice has unsaved changes.',
      detail: 'If you close now, the changes will be lost.',
    });
    if (choice === 0) event.preventDefault();
  });
}

// Wrap handlers so errors reach the window as a readable message.
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

handle('data:info', () => ({ dataDir: storage.dataDir }));
handle('settings:get', () => storage.getSettings());
handle('settings:save', (s) => storage.saveSettings(s));
handle('inventory:get', () => storage.getInventory());
handle('inventory:save', (items) => storage.saveInventory(items));
handle('customers:get', () => storage.getCustomers());
handle('customers:save', (list) => storage.saveCustomers(list));
handle('invoices:list', () => storage.listInvoices());
handle('invoices:get', (n) => storage.getInvoice(n));
handle('invoices:save', (inv) => storage.saveInvoice(inv));
handle('invoices:delete', (n) => storage.deleteInvoice(n));
handle('invoices:nextNumber', (type) => storage.peekNextNumber(type));

handle('csv:save', async (fileName, content) => {
  const dir = path.join(storage.dataDir, 'Reports');
  fs.mkdirSync(dir, { recursive: true });
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Save report',
    defaultPath: path.join(dir, fileName),
    filters: [{ name: 'CSV (opens in Excel)', extensions: ['csv'] }],
  });
  if (canceled || !filePath) return null;
  // BOM so Excel reads ₹ and Hindi names correctly.
  fs.writeFileSync(filePath, '\ufeff' + content, 'utf8');
  shell.showItemInFolder(filePath);
  return filePath;
});

handle('csv:open', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose the inventory CSV file',
    filters: [{ name: 'CSV', extensions: ['csv', 'txt'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths[0]) return null;
  return fs.readFileSync(filePaths[0], 'utf8');
});

handle('data:backup', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose where to save the backup (e.g. a pen drive)',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled || !filePaths[0]) return null;
  const dest = storage.backup(filePaths[0]);
  shell.showItemInFolder(dest);
  return dest;
});

// A4 with a small footer on every page ("MP-0001 · Page 2 of 3"), so the
// pages of a long bill can always be matched up.
const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function pdfOptions(number) {
  return {
    pageSize: 'A4',
    printBackground: true,
    margins: { top: 0.47, bottom: 0.6, left: 0.47, right: 0.47 }, // inches (12 mm, bottom leaves room for the footer)
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: `<div style="width:100%;font:8px system-ui,Arial,sans-serif;color:#666;text-align:center;">${escapeHtml(number)} · Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`,
  };
}

async function savePdf(number, { open = true } = {}) {
  // The window background shows through the PDF page margins; make it white.
  win.setBackgroundColor('#ffffff');
  let pdf;
  try {
    pdf = await win.webContents.printToPDF(pdfOptions(number));
  } finally {
    win.setBackgroundColor('#f5f5f7');
  }
  const file = storage.pdfPath(number);
  fs.writeFileSync(file, pdf);
  if (open) shell.openPath(file);
  return file;
}

handle('pdf:save', (number) => savePdf(number));

// WhatsApp on a computer cannot be handed a file by another app, so save the
// PDF, show it in its folder (to drag into the chat) and open the chat.
handle('whatsapp:share', async (number, phone, message) => {
  const file = await savePdf(number, { open: false });
  shell.showItemInFolder(file);
  const query = `text=${encodeURIComponent(message)}`;
  await shell.openExternal(phone ? `https://wa.me/${phone}?${query}` : `https://wa.me/?${query}`);
  return { file, whatsapp: false };
});

// With no printer set up (common on a laptop), save and open the PDF
// instead, so it can still be printed or shared from the PDF viewer.
handle('print', async (number) => {
  const printers = await win.webContents.getPrintersAsync();
  if (!printers.length) return { pdf: await savePdf(number) };
  return new Promise((resolve, reject) => {
    win.webContents.print({ printBackground: true }, (success, reason) => {
      if (success || reason === 'cancelled') resolve({ printed: success });
      else reject(new Error(`Printing failed: ${reason}`));
    });
  });
});

handle('data:openFolder', () => shell.openPath(storage.dataDir));

// ---- phone sync ----
handle('sync:start', async () => {
  if (syncSession) syncSession.stop();
  syncSession = await startSyncServer({
    getStorage: () => storage,
    onEvent: (ev) => {
      if (ev.type === 'stopped') syncSession = null;
      if (win && !win.isDestroyed()) win.webContents.send('sync:event', ev);
    },
  });
  if (!syncSession.urls.length) {
    syncSession.stop();
    throw new Error('This computer is not connected to any Wi-Fi or hotspot. Connect it to the same network as the phone.');
  }
  const { code, urls } = syncSession;
  const qr = await QRCode.toDataURL(JSON.stringify({ app: 'maruti-sync', v: 1, urls, code }), { margin: 1, width: 320 });
  return { qr, code, urls };
});

handle('sync:stop', () => {
  if (syncSession) syncSession.stop();
});

handle('data:changeFolder', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose folder for Maruti Paint data',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled || !filePaths[0]) return null;
  const dir = filePaths[0];
  await openStorage(dir);
  fs.writeFileSync(configFile(), JSON.stringify({ dataDir: dir }, null, 2));
  return dir;
});

app.whenReady().then(async () => {
  try {
    await openStorage(resolveDataDir());
  } catch (err) {
    dialog.showErrorBox('Cannot open data folder', err.message);
    app.quit();
    return;
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
