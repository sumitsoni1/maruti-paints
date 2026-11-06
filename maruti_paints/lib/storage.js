// Desktop storage: the shared rules in src/storage.js on top of a plain
// folder (default: Documents\Maruti Paints) that the uninstaller never
// touches, so a reinstall picks the same data up again automatically.
const fs = require('fs');
const path = require('path');
const shared = require('../src/storage');

function nodeAdapter(dataDir) {
  const abs = (rel) => path.join(dataDir, ...rel.split('/'));
  return {
    async read(rel) {
      try {
        return fs.readFileSync(abs(rel), 'utf8');
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    },
    // Write to a temp file then rename, so a crash or power cut mid-write
    // never leaves a half-written file behind.
    async write(rel, text) {
      const file = abs(rel);
      fs.writeFileSync(`${file}.tmp`, text, 'utf8');
      fs.renameSync(`${file}.tmp`, file);
    },
    async list(dir) {
      try {
        return fs.readdirSync(abs(dir));
      } catch (err) {
        if (err.code === 'ENOENT') return [];
        throw err;
      }
    },
    async remove(rel) {
      fs.rmSync(abs(rel), { force: true });
    },
    async exists(rel) {
      return fs.existsSync(abs(rel));
    },
    async mkdir(dir) {
      fs.mkdirSync(abs(dir), { recursive: true });
    },
  };
}

function createStorage(dataDir) {
  const store = shared.createStorage(nodeAdapter(dataDir));
  const pdfDir = path.join(dataDir, 'PDFs');

  return {
    ...store,
    dataDir,
    async init() {
      fs.mkdirSync(pdfDir, { recursive: true });
      await store.init();
    },

    // Copy the whole data folder into `parentDir` as a dated backup folder.
    backup(parentDir) {
      const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '');
      const dest = path.join(parentDir, `Maruti Paints Backup ${stamp}`);
      if (path.resolve(dest).startsWith(path.resolve(dataDir) + path.sep)) {
        throw new Error('Choose a folder outside the data folder for the backup');
      }
      fs.cpSync(dataDir, dest, { recursive: true, filter: (src) => !src.endsWith('.tmp') });
      return dest;
    },

    pdfPath(number) {
      return path.join(pdfDir, `${String(number).replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`);
    },
  };
}

module.exports = { createStorage, DEFAULT_INVENTORY: shared.DEFAULT_INVENTORY, DEFAULT_SETTINGS: shared.DEFAULT_SETTINGS };
