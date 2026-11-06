# Maruti Paints

Offline billing and inventory for Maruti Paint — Windows + Mac (Electron) and
Android (Capacitor). One codebase, phone and computer share the same screens
and data rules. Runs entirely offline; sync is peer-to-peer over LAN.

Two folders in this repo, with intentionally similar names — keep them apart.

## Layout

| Folder | What's inside |
|---|---|
| [`maruti_paints/`](./maruti_paints) | **the app code.** Electron desktop + Capacitor Android. See [`maruti_paints/README.md`](./maruti_paints/README.md) for full feature list, build commands and sync. |
| [`Maruti Paints/`](./Maruti%20Paints) | **the business data.** `customers.json`, `inventory.json`, `settings.json`, generated `invoices/` and `PDFs/`. This is the live shop data — treat it as the master copy. |

The desktop app reads and writes `Maruti Paints/` as its data folder
(configurable in Settings → Data folder).

## What's excluded from this repo

See `.gitignore`.

- **`maruti_paints/keystore/`** — the Android release keystore
  (`maruti-release.jks` + `keystore.properties`). Losing it means you can
  never ship a signed update over an already-installed APK. **Back up
  separately** (password-manager attachment / encrypted iCloud).
- `node_modules/`, `dist/`, `build/`, Android build artefacts — all reproducible.
- `.DS_Store`, logs, `.bak`.

## Getting started on a fresh laptop

```bash
cd maruti_paints
npm install
npm run dev
```

Build desktop installers: `npm run dist`. Build Android APKs: `npm run apk`.
Full instructions in [`maruti_paints/README.md`](./maruti_paints/README.md).

To restore the keystore, drop `maruti-release.jks` + `keystore.properties`
back into `maruti_paints/keystore/` before running `npm run apk`.

## Data sensitivity

`Maruti Paints/` contains real customer names, phone numbers, addresses and
billing history. This repo is **private**. Do not make it public or add
collaborators without explicit consent.
