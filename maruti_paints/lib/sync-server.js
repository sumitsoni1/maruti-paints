// Local sync server for the phone app. It runs only while the "Sync with
// phone" window is open on the computer, listens on the local network (Wi-Fi
// or phone hotspot — no internet), and accepts only requests carrying the
// one-time code shown next to the QR code.
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const { mergeSnapshots } = require('../src/sync');

const PREFERRED_PORT = 47800;
const MAX_BODY = 100 * 1024 * 1024;
const MAX_BAD_CODES = 10;
const LIFETIME_MS = 15 * 60 * 1000;

function localAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  // Typical home/shop Wi-Fi and Android hotspot ranges first.
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}

// Short code that is easy to read out and type (no 0/O, 1/I).
function makeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.randomBytes(6), (b) => alphabet[b % alphabet.length]).join('');
}

function send(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Code',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('Too much data'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function startSyncServer({ getStorage, onEvent }) {
  const code = makeCode();
  let badCodes = 0;
  let queue = Promise.resolve(); // one sync at a time

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    if (req.headers['x-sync-code'] !== code) {
      badCodes += 1;
      if (badCodes >= MAX_BAD_CODES) stop();
      return send(res, 403, { error: 'Wrong sync code. Scan the QR code again.' });
    }
    try {
      if (req.method === 'GET' && req.url === '/ping') {
        const s = await getStorage().getSettings();
        return send(res, 200, { ok: true, shopName: s.shopName });
      }
      if (req.method === 'POST' && req.url === '/sync') {
        const phone = JSON.parse(await readBody(req));
        const run = queue.then(async () => {
          const storage = getStorage();
          const { merged, conflicts, stats } = mergeSnapshots(await storage.snapshot(), phone);
          if (conflicts.length) return { status: 409, body: { error: 'conflict', conflicts } };
          await storage.applySnapshot(merged);
          onEvent({ type: 'synced', stats, device: phone.device || 'Phone' });
          return { status: 200, body: { merged, stats } };
        });
        queue = run.catch(() => {});
        const { status, body } = await run;
        if (status === 409) onEvent({ type: 'conflict', conflicts: body.conflicts });
        return send(res, status, body);
      }
      return send(res, 404, { error: 'Not found' });
    } catch (err) {
      onEvent({ type: 'error', message: err.message });
      return send(res, 500, { error: err.message });
    }
  });

  const timer = setTimeout(() => stop(), LIFETIME_MS);
  function stop() {
    clearTimeout(timer);
    if (server.listening) server.close();
    server.closeAllConnections?.();
    onEvent({ type: 'stopped' });
  }

  return new Promise((resolve, reject) => {
    const listen = (port) => server.listen(port, '0.0.0.0');
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        server.once('error', reject);
        listen(0); // any free port
      } else reject(err);
    });
    server.once('listening', () => {
      const { port } = server.address();
      const urls = localAddresses().map((ip) => `http://${ip}:${port}`);
      resolve({ code, urls, port, stop });
    });
    listen(PREFERRED_PORT);
  });
}

module.exports = { startSyncServer };
