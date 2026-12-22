# Windows installation test checklist

Run top to bottom after extracting the zip and launching `Maruti Paint Billing.exe`.
A ✓ means it works as expected. A ✗ means screenshot it + tell Sumit.

Test data folder lives at: `C:\Users\<name>\Documents\Maruti Paints\`
Downloads land at: `C:\Users\<name>\Downloads\`

---

## 1. First launch (clean install)

- [ ] 1.1 Windows SmartScreen says "Windows protected your PC" on first run — click **More info** → **Run anyway**
- [ ] 1.2 App window opens, title bar reads **Maruti Paint Billing**
- [ ] 1.3 Default data folder created at `C:\Users\<name>\Documents\Maruti Paints\` with `settings.json`, `inventory.json`, `invoices\`, `PDFs\` inside

## 2. Settings

- [ ] 2.1 Settings tab → Shop Name, Phone, Address, GSTIN, prefixes all editable. Save Settings → toast confirms
- [ ] 2.2 Terms & conditions field starts blank (not "Goods once sold…")
- [ ] 2.3 Scan supplier bills section → paste a Claude API key (`sk-ant-...`) → Save → key persists after reopening app
- [ ] 2.4 Model select defaults to Haiku 4.5

## 3. Inventory — basics

- [ ] 3.1 Inventory tab loads. Column headers: **Item · Unit · Dealer ₹ · HSN · CGST % · SGST % · Balance · ✎×**
- [ ] 3.2 Import price list… → pick `Inventory_cleaned.csv` (or `catalogue_inventory.csv`) → confirmation shows "N added, N updated"
- [ ] 3.3 Search box narrows results; category dropdown narrows further
- [ ] 3.4 Click any column header → sort arrow (↑) appears; click again → (↓); click third time → clears
- [ ] 3.5 Click ✎ on a row → cells become inputs; change Dealer ₹; click ✓ → change persists
- [ ] 3.6 Click ↶ (cancel) during edit → change discarded
- [ ] 3.7 + Add item → new blank row at top in edit mode → fill in → ✓ → row persists
- [ ] 3.8 Click × on a row → confirm dialog → item deleted
- [ ] 3.9 Type a search term → red **Delete filtered (N)…** button appears → click → confirm → all matching rows gone

## 4. Inventory — Balance column

- [ ] 4.1 For an item with no transactions: shows `0` (no sub-text)
- [ ] 4.2 After a purchase bill is saved (step 6.3), the Balance shows the qty + "N in · 0 out" sub-text
- [ ] 4.3 After a sale invoice (step 5.3), Balance drops accordingly + "N in · M out" shows
- [ ] 4.4 Balance can go negative — badge turns red

## 5. Billing — create invoice

- [ ] 5.1 Billing tab → Customer name + phone fields work
- [ ] 5.2 Click + Add item → click Item cell → dropdown shows recent searches + category chips (Enamels, Apex, Royale, …). Click a category → items in that category
- [ ] 5.3 Pick any item → HSN / Unit / Rate / CGST / SGST auto-fill; cursor jumps to Qty
- [ ] 5.4 Items with multiple pack sizes (search "apcolite premium gloss") → pack dropdown below the name shows **100 ml · ₹41**, **1 L · ₹279**, etc. → picking a different pack swaps the whole line
- [ ] 5.5 Change the Rate manually → wait 1.2 seconds → toast says "Inventory updated: <item name>"
- [ ] 5.6 Open Inventory and verify the same item's Dealer ₹ now matches what you typed in Billing
- [ ] 5.7 Total row at bottom computes Subtotal + CGST + SGST + Grand total correctly
- [ ] 5.8 Save button → bill persists, invoice number assigned (e.g. `MP-0001`)

## 6. Billing — Download + WhatsApp

- [ ] 6.1 Click **Download** → PDF file appears at `C:\Users\<name>\Downloads\Invoice MP-0001.pdf` and opens in default viewer
- [ ] 6.2 PDF contents: shop name/GSTIN at top, customer below, lines in table, totals, no "Goods once sold" line at bottom (should be blank)
- [ ] 6.3 Click **WhatsApp** → Windows share sheet opens or WhatsApp web link with the PDF attached
- [ ] 6.4 Click **New** → form clears; next invoice gets the next number (`MP-0002`)

## 7. Purchases

- [ ] 7.1 Purchases tab → + Add purchase bill → form opens
- [ ] 7.2 Fill Supplier, Invoice No, Date, add 1 line with Item name, Qty, Rate. Save → bill appears in list, flattened to one row per line
- [ ] 7.3 Open the saved bill → Item row shows **✓ Matched** (green) if name matches inventory, **⚠ Similar** (orange) with suggestions if close, **+ Will add** (blue) if new
- [ ] 7.4 For an "⚠ Similar" case, click a suggestion → name swaps to the inventory name → badge turns green
- [ ] 7.5 Save purchase bill → toast confirms stock added; new inventory items created for unmatched lines
- [ ] 7.6 Inventory → the matched/created items show updated Balance
- [ ] 7.7 Delete a purchase bill → confirm → stock reverses on the matched items

## 8. Purchases — Scan bill (requires Claude API key set in step 2.3)

- [ ] 8.1 Click 📷 Scan bill → Windows file picker opens → pick a JPG of a supplier invoice
- [ ] 8.2 Toast "Scanning bill… this takes 3–8 seconds"
- [ ] 8.3 Editor opens pre-filled with supplier, invoice no, date, line items. Review and fix any OCR errors
- [ ] 8.4 Save → stock additions happen; inventory sync as in 7.5

## 9. CSV imports

- [ ] 9.1 Inventory → Import price list → pick a CSV with columns `Item, Category, HSN, Unit, Dealer Price, CGST%, SGST%, Stock` → merges by Item name
- [ ] 9.2 Blank cells in CSV → old values preserved (not wiped)
- [ ] 9.3 Purchases → Import CSV → pick a single-bill CSV → opens as draft → Save → stock added

## 10. Data folder (survives reinstall)

- [ ] 10.1 Close the app. Reopen. All inventory, bills, settings are still there.
- [ ] 10.2 Uninstall the app from "Add or Remove Programs" (if NSIS installer) OR delete the extracted folder (if zip install). Reopen the data folder at `C:\Users\<name>\Documents\Maruti Paints\` — JSON files still present.
- [ ] 10.3 Re-extract / reinstall the app → it picks up the same data folder automatically

## 11. Sync with the Android app (optional — only if phone APK is installed)

- [ ] 11.1 On desktop: Sync phone button → QR code appears with a sync code
- [ ] 11.2 On phone: Sync screen → scan QR → "Exchanging bills…" → "Saving on phone…"
- [ ] 11.3 Bills / inventory / purchases on both devices now identical (newest-wins merge)

---

## Known cosmetic limitations

- Invoice column header on Billing says **Rate (₹)** (was Unit Price)
- Save button present but most users won't need it (Download auto-saves)
- The "Save & Print" button is hidden on this build (Download is the Windows-friendly way)
- Scan on Windows uses a file picker (no camera). Camera scan is Android-only.

## When something fails

Take a screenshot showing the error AND the Windows DevTools console if possible:
1. Open DevTools: `Ctrl+Shift+I`
2. Click the **Console** tab
3. Screenshot the red errors

Send both the screenshot and a short "what I was doing when it broke" line.
