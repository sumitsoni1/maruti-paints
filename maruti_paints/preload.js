const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

contextBridge.exposeInMainWorld('api', {
  platform: 'desktop',
  syncStart: () => call('sync:start'),
  syncStop: () => call('sync:stop'),
  onSyncEvent: (cb) => ipcRenderer.on('sync:event', (_e, ev) => cb(ev)),
  dataInfo: () => call('data:info'),
  openDataFolder: () => call('data:openFolder'),
  changeDataFolder: () => call('data:changeFolder'),
  getSettings: () => call('settings:get'),
  saveSettings: (s) => call('settings:save', s),
  getInventory: () => call('inventory:get'),
  saveInventory: (items) => call('inventory:save', items),
  getCustomers: () => call('customers:get'),
  saveCustomers: (list) => call('customers:save', list),
  getPurchases: () => call('purchases:get'),
  savePurchases: (list) => call('purchases:save', list),
  scanPickImage: () => call('scan:pickImage'),
  scanBill: (opts) => call('scan:bill', opts),
  listInvoices: () => call('invoices:list'),
  getInvoice: (n) => call('invoices:get', n),
  saveInvoice: (inv) => call('invoices:save', inv),
  deleteInvoice: (n) => call('invoices:delete', n),
  nextInvoiceNumber: (type) => call('invoices:nextNumber', type),
  openCsv: () => call('csv:open'),
  saveCsv: (fileName, content) => call('csv:save', fileName, content),
  backup: () => call('data:backup'),
  print: (n) => call('print', n),
  savePdf: (n) => call('pdf:save', n),
  shareWhatsApp: (n, phone, message) => call('whatsapp:share', n, phone, message),
});
