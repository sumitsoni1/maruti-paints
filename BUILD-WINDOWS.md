# Building Maruti Paint for Windows

The Mac can't cleanly cross-build a Windows installer, so do this on a Windows PC once.
Result: `Maruti Paint Billing Setup 1.0.0.exe` (an installer the shop can double-click).

---

## One-time setup (5 min)

1. Install **Node 20** (LTS) from <https://nodejs.org> — just use the default options.
2. Unzip `maruti-paint-src-windows.zip` anywhere (e.g. `C:\build\maruti_paints\`).

## Build (3 min)

Open **Command Prompt** or **PowerShell** in the unzipped folder and run:

```
cd C:\build\maruti_paints
npm install
npm run dist:win
```

The first run downloads Electron (~100 MB) and takes 2–3 minutes. Subsequent builds are faster.

## Done

The installer appears at:

```
C:\build\maruti_paints\dist\Maruti Paint Billing Setup 1.0.0.exe
```

Double-click to install on the paint shop's Windows PC. It installs to:
`C:\Users\<name>\AppData\Local\Programs\Maruti Paint Billing\`
and stores data at:
`C:\Users\<name>\Documents\Maruti Paints\`

---

## Features in this build

- Billing + Sales history (existing)
- Customers + Reports (existing)
- **Purchases tab** with 📷 Scan bill button
- **Inventory** with column view + pencil edit + click-to-sort
- **Settings → Scan supplier bills with Claude** (paste API key once per machine)
- Full sync with the Android app

## Troubleshooting

- `npm install` errors about `node-gyp` → not applicable (this project has no native deps). If it still fails, try `npm install --no-optional`.
- Antivirus flagging the built `.exe` → it's unsigned. Either whitelist it, or sign with a code-signing certificate (not required for the shop's own PC).
- Build says "wine required" → you're on Mac/Linux, not Windows. Run on Windows.
