# Maruti Paints current work

Updated 14 December 2026.

The user means the desktop software, specifically Purchase → add purchase details. Selecting an inventory item does not autofill the related fields. This is not a request to explain or import the PDF price list.

Changes in this turn:
- Exact inventory names take priority over normalized fuzzy matches.
- First item selection fills category, HSN, purchase/dealer rate and GST even if the draft already contains values; subsequent events for the same item preserve edits.
- Added item-field focusout fallback for native datalist selection.
- Added a regression test for first selection replacing prefilled details.

All 36 Node tests passed. Desktop rebuild started for dist/mac-arm64/Maruti Paint Billing.app. Verify build completion and archive before reporting done. Native UI inspection timed out, so interactive reproduction remains unverified.

Preserve existing unrelated working-tree changes and shop data.

Desktop rebuild completed successfully; archived src/app.js verified to match the updated source. User can quit and reopen the app from dist/mac-arm64.
