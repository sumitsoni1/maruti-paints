// Screenshot every tab of the desktop app, for design reviews.
// npx electron scripts/screen-tour.js  with env SHOTS=<out dir> TESTDATA=<test data folder, never the real one> APP_MAIN=$PWD/main.js TAG=before
const { app } = require('electron');
const fs = require('fs');
const OUT = process.env.SHOTS, TAG = process.env.TAG || 'before';
process.env.MARUTI_DATA_DIR = process.env.TESTDATA;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.on('browser-window-created', (_e, win) => {
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(`{ ${c} }`);
    try {
      await wait(1500);
      for (const [w, h] of [[1440, 900], [1366, 768]]) {
        win.setContentSize(w, h); await wait(400);
        for (const tab of ['invoice', 'history', 'customers', 'reports', 'inventory', 'settings']) {
          await js(`document.querySelector('[data-tab=${tab}]').click(); window.scrollTo(0,0)`); await wait(400);
          if (tab === 'invoice' && w === 1440) {
            await js(`openInvoice('MP-0001');`); await wait(500);
          }
          if (tab === 'reports') { await js(`const p=document.querySelector('#rep-period'); p.value='fy'; p.dispatchEvent(new Event('change'))`); await wait(300); }
          fs.writeFileSync(`${OUT}/${TAG}-${w}-${tab}.png`, (await win.webContents.capturePage()).toPNG());
        }
      }
      // Bill being typed: suggestions open
      win.setContentSize(1366, 768); await js(`document.querySelector('[data-tab=invoice]').click(); document.querySelector('#btn-new').click()`); await wait(300);
      await js(`document.querySelector('#lines-body [data-f=item]').focus()`); await win.webContents.insertText('ena whi'); await wait(400);
      fs.writeFileSync(`${OUT}/${TAG}-1366-typing.png`, (await win.webContents.capturePage()).toPNG());
      await js(`state.dirty=false`);
      await js(`openInvoice('MP-0001');`); await wait(400); await js(`renderPrint(state.invoice)`);
      win.setBackgroundColor('#ffffff');
      fs.writeFileSync(`${OUT}/${TAG}-invoice.pdf`, await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'none' } }));
    } catch (err) { fs.writeFileSync(`${OUT}/${TAG}-error.txt`, String(err.stack || err)); }
    app.exit(0);
  });
});
require(process.env.APP_MAIN);
