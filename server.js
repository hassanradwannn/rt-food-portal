'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { MAX_BODY_BYTES, normalizeMenu, orderInput, decodeScreenshot, readScreenshot, parsePayload } = require('./lib/portal');

const ROOT = __dirname;
const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const MENU = path.join(DATA, 'menu.json');
const ORDERS = path.join(DATA, 'orders.json');
const RECEIPTS = path.join(DATA, 'receipts');
const PUBLIC = path.join(ROOT, 'public');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8765);
const WINDOWS_ADMIN = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, 'RTFoodPortal', 'windows-admin.json')
  : null;
const localAdmin = (!process.env.ADMIN_USER || !process.env.ADMIN_PASSWORD) && WINDOWS_ADMIN && fs.existsSync(WINDOWS_ADMIN)
  ? loadJSON(WINDOWS_ADMIN)
  : {};
const ADMIN_USER = process.env.ADMIN_USER || localAdmin.username;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || localAdmin.password;
const SESSION_MS = 24 * 60 * 60 * 1000;
const sessions = new Map();
const loginAttempts = new Map();

fs.mkdirSync(RECEIPTS, { recursive: true });
if (!fs.existsSync(ORDERS)) fs.writeFileSync(ORDERS, '[]\n');

function loadJSON(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function saveJSON(file, value) {
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}
function send(res, status, obj, extra = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(JSON.stringify(obj));
}
function fail(res, status, error) { send(res, status, { error }); }
function secureEqual(a, b) {
  const ah = crypto.createHash('sha256').update(String(a)).digest();
  const bh = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ah, bh);
}
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(x => x.trim().split('=').map(decodeURIComponent)).filter(x => x.length === 2));
}
function isAdmin(req) {
  const token = cookies(req).rt_session;
  const expiry = sessions.get(token);
  if (!expiry) return false;
  if (expiry < Date.now()) { sessions.delete(token); return false; }
  return true;
}
function adminOnly(req, res) { if (!isAdmin(req)) { fail(res, 401, 'Admin login required'); return false; } return true; }
function parseBody(req) {
  if (/^multipart\/form-data\b/i.test(req.headers['content-type'] || '')) {
    return parsePayload(Readable.toWeb(req), req.headers['content-type'], req.headers['content-length']);
  }
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('Upload too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); } });
    req.on('error', reject);
  });
}
function publicMenu() { return normalizeMenu(loadJSON(MENU)); }
function serveFile(res, file, type) {
  fs.readFile(file, (err, data) => {
    if (err) return fail(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    res.end(data);
  });
}

const staticPaths = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/admin': ['admin.html', 'text/html; charset=utf-8'],
  '/admin/': ['admin.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/clean.css': ['clean.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/admin.js': ['admin.js', 'text/javascript; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/brand-logo.png': ['brand-logo.png', 'image/png'],
  '/brand-logo-v2.webp': ['brand-logo-v2.webp', 'image/webp']
};

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  if (req.method === 'GET' && staticPaths[pathname]) {
    const [filename, mime] = staticPaths[pathname]; return serveFile(res, path.join(PUBLIC, filename), mime);
  }
  if (req.method === 'GET' && pathname === '/health') return send(res, 200, { ok: true, app: 'RT Food Portal' });
  if (req.method === 'GET' && pathname === '/api/menu') return send(res, 200, publicMenu());
  if (req.method === 'POST' && pathname === '/api/orders') {
    const body = await parseBody(req);
    const validated = orderInput(body, publicMenu());
    // Requests from older storefronts default to online and still need proof.
    const paymentMethod = body.paymentMethod == null ? 'online' : body.paymentMethod;
    if (paymentMethod !== 'cash' && paymentMethod !== 'online') return fail(res, 400, 'Select cash or online payment');
    const proof = paymentMethod === 'online' ? await readScreenshot(body.paymentProof) : null;
    const proofBytes = proof?.data instanceof Blob ? Buffer.from(await proof.data.arrayBuffer()) : proof?.data;
    const order = { id: 'RT-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(3).toString('hex').toUpperCase(), createdAt: new Date().toISOString(), ...validated, paymentMethod, status: 'pending_review', proofFile: '', proofMime: proof?.mime || '' };
    if (proof) {
      order.proofFile = order.id + '.' + proof.extension;
      fs.writeFileSync(path.join(RECEIPTS, order.proofFile), proofBytes, { flag: 'wx', mode: 0o600 });
    }
    try { const orders = loadJSON(ORDERS); orders.unshift(order); saveJSON(ORDERS, orders); }
    catch (e) { if (proof) fs.unlinkSync(path.join(RECEIPTS, order.proofFile)); throw e; }
    return send(res, 201, { id: order.id, total: order.total, status: order.status, paymentMethod, message: paymentMethod === 'cash' ? 'Cash order submitted. Pay the organizer in cash.' : 'Order submitted. Awaiting online payment review.' });
  }
  if (req.method === 'POST' && pathname === '/api/admin/login') {
    if (!ADMIN_USER || !ADMIN_PASSWORD) return fail(res, 503, 'Admin sign-in is unavailable');
    const source = req.socket.remoteAddress || 'unknown';
    const attempts = (loginAttempts.get(source) || []).filter(t => Date.now() - t < 15 * 60 * 1000);
    if (attempts.length >= 20) return fail(res, 429, 'Too many login attempts; try again later');
    const body = await parseBody(req);
    if (!secureEqual(body.username, ADMIN_USER) || !secureEqual(body.password, ADMIN_PASSWORD)) {
      attempts.push(Date.now()); loginAttempts.set(source, attempts);
      return fail(res, 401, 'Incorrect username or password');
    }
    loginAttempts.delete(source);
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, Date.now() + SESSION_MS);
    return send(res, 200, { ok: true, username: ADMIN_USER }, { 'Set-Cookie': `rt_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400` });
  }
  if (req.method === 'POST' && pathname === '/api/admin/logout') {
    sessions.delete(cookies(req).rt_session);
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'rt_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  }
  if (pathname.startsWith('/api/admin/')) {
    if (!adminOnly(req, res)) return;
    if (req.method === 'GET' && pathname === '/api/admin/me') return send(res, 200, { username: ADMIN_USER });
    if (req.method === 'GET' && pathname === '/api/admin/orders') return send(res, 200, loadJSON(ORDERS));
    if (req.method === 'DELETE' && pathname === '/api/admin/orders') {
      const body = await parseBody(req);
      if (body.confirmation !== 'CLEAR ALL ORDERS') return fail(res, 400, 'Type CLEAR to confirm deleting all orders');
      const orders = loadJSON(ORDERS);
      // A new order may have arrived since the admin opened confirmation.
      if (body.expectedCount !== orders.length || body.expectedNewestId !== (orders[0]?.id ?? null)) {
        return fail(res, 409, 'Orders have changed. Refresh the list before clearing them');
      }
      const proofs = [...new Set(orders.map(order => order.proofFile).filter(Boolean))];
      // Clear the authoritative order list first. Only files belonging to the
      // cleared orders are removed, never other files in the receipts folder.
      saveJSON(ORDERS, []);
      let deletedProofs = 0;
      const failedProofs = [];
      for (const filename of proofs) {
        if (typeof filename !== 'string' || !/^RT-[A-Z0-9-]+\.(png|jpg|webp)$/.test(filename)) {
          failedProofs.push(String(filename)); continue;
        }
        try { fs.rmSync(path.join(RECEIPTS, filename), { force: true }); deletedProofs++; }
        catch (err) { console.error('Failed to delete payment screenshot:', filename, err.message); failedProofs.push(filename); }
      }
      return send(res, 200, { ok: true, deletedOrders: orders.length, deletedProofs, failedProofs: failedProofs.length });
    }
    if (req.method === 'GET' && pathname === '/api/admin/menu') return send(res, 200, publicMenu());
    if (req.method === 'PUT' && pathname === '/api/admin/menu') {
      const updated = normalizeMenu(await parseBody(req));
      saveJSON(MENU, updated); return send(res, 200, { ok: true, itemCount: updated.items.length });
    }
    const proofMatch = /^\/api\/admin\/orders\/([^/]+)\/proof$/.exec(pathname);
    if (req.method === 'GET' && proofMatch) {
      const order = loadJSON(ORDERS).find(o => o.id === proofMatch[1]);
      if (!order) return fail(res, 404, 'Order not found');
      if (!order.proofFile) return fail(res, 404, 'Cash order has no payment screenshot');
      const file = path.join(RECEIPTS, path.basename(order.proofFile));
      return serveFile(res, file, order.proofMime || 'application/octet-stream');
    }
    const statusMatch = /^\/api\/admin\/orders\/([^/]+)\/status$/.exec(pathname);
    if (req.method === 'PATCH' && statusMatch) {
      const body = await parseBody(req);
      if (!['pending_review', 'confirmed', 'rejected'].includes(body.status)) return fail(res, 400, 'Invalid status');
      const orders = loadJSON(ORDERS), order = orders.find(o => o.id === statusMatch[1]);
      if (!order) return fail(res, 404, 'Order not found');
      order.status = body.status; order.updatedAt = new Date().toISOString();
      saveJSON(ORDERS, orders); return send(res, 200, { ok: true, status: order.status });
    }
  }
  return fail(res, 404, 'Not found');
}

const server = http.createServer((req, res) => {
  Promise.resolve(route(req, res)).catch(err => {
    console.error('Request error:', err.message);
    if (!res.headersSent && !res.destroyed) fail(res, err.status || 500, err.status ? err.message : 'Server error');
  });
});
if (require.main === module) server.listen(PORT, HOST, () => console.log(`RT Food Portal listening on http://${HOST}:${PORT}`));
module.exports = { server, normalizeMenu, orderInput, decodeScreenshot, publicMenu };
