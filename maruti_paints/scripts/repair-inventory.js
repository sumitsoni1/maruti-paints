// One-off repair: the old app imported catalogue.csv as a plain sheet, so
// items were named by their Item Key with price 0. Remove those and import
// the catalogue properly. Usage: node scripts/repair-inventory.js "$HOME/Documents/Maruti Paints" price_list/catalogue.csv
// Quit the app first (Cmd+Q) or it may save the old list back.
const fs = require('fs');
const path = require('path');
const Calc = require('../src/calc');

const [dataDir, csvFile] = process.argv.slice(2);
if (!dataDir || !csvFile) {
  console.error('Usage: node scripts/repair-inventory.js "$HOME/Documents/Maruti Paints" price_list/catalogue.csv');
  process.exit(1);
}
const invFile = path.join(dataDir, 'inventory.json');
const settings = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
const inventory = JSON.parse(fs.readFileSync(invFile, 'utf8'));
const rows = Calc.parseCatalogueCsv(fs.readFileSync(csvFile, 'utf8'));
const keys = new Set(rows.map((r) => r.itemKey));

const broken = inventory.filter((i) => !i.itemKey && keys.has(i.name));
const kept = inventory.filter((i) => !broken.includes(i));
const margins = { default: 0, byCategory: {}, ...(settings.margins || {}) };
const r = Calc.mergeCatalogue(kept, rows, margins);

const backup = path.join(dataDir, `inventory.before-repair-${Date.now()}.json`);
fs.copyFileSync(invFile, backup);
const now = new Date().toISOString();
fs.writeFileSync(invFile, JSON.stringify(r.items.map((i) => ({ ...i, updatedAt: i.updatedAt || now })), null, 2));

// The broken items were never synced anywhere useful; record them as deleted
// so a phone that got them drops them on the next sync.
const delFile = path.join(dataDir, 'deleted.json');
const deleted = JSON.parse(fs.readFileSync(delFile, 'utf8'));
deleted.inventory = deleted.inventory || {};
for (const i of broken) deleted.inventory[i.id] = now;
fs.writeFileSync(delFile, JSON.stringify(deleted, null, 2));

console.log(`backup: ${backup}`);
console.log(`removed ${broken.length} broken items, kept ${kept.length} own items, added ${r.added} catalogue items`);
console.log(`inventory now ${r.items.length} items; kept own items: ${kept.map((i) => i.name).join(', ')}`);
