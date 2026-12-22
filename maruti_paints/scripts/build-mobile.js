// Builds the phone app's web files into www/ (used by Capacitor):
// the same screens as the desktop app plus the phone version of window.api.
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const src = path.join(root, 'src');
const out = path.join(root, 'www');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const f of ['index.html', 'styles.css', 'theme.js', 'calc.js', 'app.js']) {
  fs.copyFileSync(path.join(src, f), path.join(out, f));
}

esbuild.buildSync({
  entryPoints: [path.join(root, 'mobile', 'mobile-api.js')],
  bundle: true,
  format: 'iife',
  target: ['chrome90'],
  minify: true,
  outfile: path.join(out, 'mobile-api.js'),
  logLevel: 'warning',
});

let html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
// Capacitor injects its bridge as an inline script, so the desktop CSP
// (scripts from files only) cannot be used as-is on the phone.
html = html.replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
html = html.replace('<script src="calc.js"></script>', '<script src="flavor.js"></script>\n  <script src="mobile-api.js"></script>\n  <script src="calc.js"></script>');
// Which phone app this is. The "Maruti Paint (New)" build replaces this file
// (android/app/src/modern/assets/public/flavor.js).
fs.writeFileSync(path.join(out, 'flavor.js'), "window.APP_FLAVOR = 'classic';\n");
fs.writeFileSync(path.join(out, 'index.html'), html);

// Fresh installs start empty. Existing device inventory stays in private storage.
fs.writeFileSync(path.join(out, 'seed.json'), JSON.stringify({ inventory: [] }));

console.log('Built www/ for the phone app');
