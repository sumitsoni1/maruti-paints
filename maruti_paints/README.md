# Maruti Paint Billing

Offline billing and inventory app for Maruti Paint: Windows + Mac (Electron) and Android (Capacitor), sharing the same screens and data rules.

## Tabs
- **Billing**: tax invoices and estimates (quotations). Per line: item search, shade/colour code, GST %. Totals are exact to the paisa (no round off). Estimates convert to invoices in one click. Save & Print opens the PDF instead when no printer is set up.
- **History**: all invoices and estimates; search, open, edit, reprint, delete.
- **Customers**: saved customer list (name, phone, address) with bill count, total purchases, last bill; "New bill" pre-fills the customer.
- **Reports**: sales, taxable value, GST by rate, HSN summary (GSTR-1), item-wise sales; CSV export of HSN summary and sales register.
- **Inventory**: the Asian Paints price list as a structured catalogue — category → product → shade → pack size, with dealer price, selling price, HSN and GST %. Selling price = dealer price + margin % (a default margin plus an optional margin per category, under **Categories, margins & tax**); a price typed by hand is kept. HSN / GST can be set for a whole category at once. Your own items (name, brand, unit, price) live alongside. Filter by category, search by product, shade or code; export/import CSV (Excel).
- **Billing search**: type product, shade, colour or code (e.g. `royale sn 2`, `enamel bus green`). Each colour inside a shade group is listed on its own and fills the Shade box when picked; switch the pack size from the chip under the name.
- **Settings**: shop details, number prefixes, terms, data folder, one-click backup.

## Two phone apps (for comparing layouts)
`npm run apk` builds two apps that install side by side on the same phone:
- `dist/Maruti Paint-1.0.0.apk`: **Maruti Paint**, the classic layout (tabs along the top). Bills MPM- / ESTM-.
- `dist/Maruti Paint New-1.0.0.apk`: **Maruti Paint (New)**, with a bottom bar (Billing | Inventory), a Profile page (shop card, sync status, Bills history, Customers, Reports, price list, settings, appearance) and a "Past bills" button on Billing. Bills MPN- / ESTN-.

Both come from the same code (Android product flavors `classic` / `modern`; the New app swaps in `android/app/src/modern/assets/public/flavor.js`). Each keeps its own data on the phone.

## Appearance
Light by default on the computer and both phone apps. Settings → Appearance switches between Light, Dark and System (follow the device). The choice is saved per device.

## Phone app (Android) and sync
- Install `dist/Maruti Paint-1.0.0.apk` on the phone (copy it over by WhatsApp/USB/Drive and tap it; allow "Install unknown apps" when Android asks).
- Fresh APK installations start with an empty inventory. Add items manually, import a CSV, or sync with the computer. Updating an existing installation preserves its inventory.
- The phone works on its own, offline. Phone bills are numbered **MPM-0001** (estimates **ESTM-0001**) so they never clash with the computer's **MP-** numbers.
- **Share PDF** on the phone opens the share sheet (WhatsApp, Print, Drive…).
- **WhatsApp** button (phone and computer): sends the invoice PDF with a ready-made message to the customer's number on the bill. On the phone it opens WhatsApp (or WhatsApp Business) straight in the customer's chat with the PDF attached. On a computer it saves the PDF, shows it in its folder and opens the customer's WhatsApp chat — drag the PDF into the chat (WhatsApp on a computer doesn't accept files from other apps).
- **Sync**: on the computer click **Sync phone** (top right) → on the phone tap **Sync** and scan the QR code. Both must be on the same Wi-Fi, or connect the computer to the phone's hotspot. No internet needed. If the camera can't scan, type the address and code shown under the QR code.
- Sync is two-way: new and edited bills, customers and inventory go both ways; deletions too; the latest edit wins. Shop details (name, GSTIN…) always come from the computer.
- Any computer can be used. If two computers sync with the same phone, give each its own invoice prefix (e.g. MP- and MPL-) — otherwise sync stops rather than mixing two different bills with the same number.
- Windows: the first time, Windows Firewall asks whether to allow Maruti Paint Billing on the network — choose **Allow** (private networks).

## Updating prices from a new Asian Paints price list
1. Put the new PDFs in `price_list/` (remove the old ones).
2. Run `python3 scripts/parse-price-lists.py price_list/ price_list/catalogue.csv` (needs `pip install pdfplumber`). It prints how many prices it read from each list and any rows it could not place — check those by hand.
3. In the app: **Inventory → Import price list…** → choose `catalogue.csv`. A summary (new items, price increases / decreases) is shown before anything is saved. Items are matched by their Item Key (product code / shade code / pack), so your custom prices, HSN and GST stay.

## Install
- **Windows (shop PC):** run `dist/Maruti Paint Billing Setup 1.0.0.exe`. Windows may show "Windows protected your PC" because the installer is not code-signed: click **More info → Run anyway**.
- **Mac (Apple Silicon laptop):** open `dist/Maruti Paint Billing-1.0.0-arm64.dmg` and drag the app to Applications. The first time, right-click the app → **Open** (it is not notarised).

## Where data is saved
`Documents/Maruti Paints/` (changeable in Settings):

```
inventory.json        item list with brand, HSN, unit, price, GST %
customers.json        customer list
settings.json         shop name, address, GSTIN, phone, invoice prefix, terms
invoices/MP-0001.json one file per invoice
invoices/EST-0001.json  estimates
PDFs/MP-0001.pdf      PDFs created with "Save as PDF"
Reports/              CSV exports
```

Uninstalling does not touch this folder. Reinstalling picks it up automatically. To back up, copy the folder.
To move data between the shop PC and the laptop, copy the folder across. Each computer otherwise keeps its own data.

## Develop
```
npm install
npm start          # run the app
npm test           # GST maths + storage tests
npm run dist:win   # build Windows installer
npm run dist:mac   # build Mac installer (Apple Silicon)
node scripts/repair-inventory.js "$HOME/Documents/Maruti Paints" price_list/catalogue.csv   # fix an inventory imported by an old build (quit the app first)
npx electron scripts/screen-tour.js   # screenshots of every tab for design review (env SHOTS, TESTDATA = a test copy, APP_MAIN, TAG)
npm run apk        # build the signed Android APK into dist/ (needs Android Studio's Java + Android SDK 34)
```
The APK signing key is in `keystore/` — **back it up**. Android only installs an update over the existing app if it is signed with the same key.
```
```

## Purchase bill CSV
In Purchases, use **Import CSV…** to open one bill for review, then save it to update stock. Open a bill and choose **Export CSV** to export it. Matching supplier and invoice numbers can be imported as edits to avoid adding stock twice.

Columns: `Supplier, Supplier GSTIN, Invoice No, Date, Item, Category, HSN, Qty, Purchase Price, CGST%, SGST%, IGST%`. Use `YYYY-MM-DD` dates. Item, Qty and Purchase Price columns are required; Supplier must be filled before saving.
