'use strict';

const { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { normalizeMenu, orderInput, parsePayload, readScreenshot } = require('./portal');
const {
  MENU_KEY, RECEIPTS, CREATE_ONLY, validOrderId, proofType, orderKey, writeJson, saveOrder,
  listOrderPage, clearOrders, resumeClears
} = require('./r2-store');

const SESSION_MS = 86400000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const STATUSES = ['pending_review', 'confirmed', 'rejected'];

function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }
  });
}

function fail(status, error) {
  return json({ error }, status);
}

function readBody(request) {
  return parsePayload(request.body, request.headers.get('Content-Type'), request.headers.get('Content-Length'));
}

function equal(actual, expected) {
  if (typeof actual !== 'string') return false;
  return timingSafeEqual(createHash('sha256').update(actual).digest(), createHash('sha256').update(expected).digest());
}

function keyedHash(key, value) {
  return createHmac('sha256', key).update(value).digest('hex');
}

function sessionKey(request, password) {
  const match = /(?:^|;\s*)rt_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get('Cookie') || '');
  return match ? 'auth/sessions/' + keyedHash(password, match[1]) : null;
}

function sessionCookie(request, token, expiresIn) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return 'rt_session=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + expiresIn + secure;
}

async function login(request, env) {
  const { PORTAL_DATA: bucket, ADMIN_USER: username, ADMIN_PASSWORD: password } = env;
  const source = request.headers.get('CF-Connecting-IP') || 'unknown';
  const window = Math.floor(Date.now() / LOGIN_WINDOW_MS);
  const limitKey = 'auth/attempts/' + window + '/' + keyedHash(password, source);
  const attempts = await bucket.get(limitKey);
  const count = attempts ? await attempts.json() : 0;
  const limitExceeded = () => fail(429, 'Too many login attempts; try again later');
  if (count >= 20) return limitExceeded();

  const body = await readBody(request);
  if (!equal(body.username, username) || !equal(body.password, password)) {
    const onlyIf = attempts ? { etagMatches: attempts.etag } : CREATE_ONLY;
    try {
      const saved = await writeJson(bucket, limitKey, count + 1, { onlyIf });
      return saved ? fail(401, 'Incorrect username or password') : limitExceeded();
    } catch (err) {
      if (err.status === 429 || /\b429\b/.test(err.message)) return limitExceeded();
      throw err;
    }
  }

  if (attempts) await bucket.delete(limitKey);
  const token = randomBytes(32).toString('hex');
  const key = 'auth/sessions/' + keyedHash(password, token);
  const saved = await writeJson(bucket, key, { expires: Date.now() + SESSION_MS }, { onlyIf: CREATE_ONLY });
  if (!saved) return fail(503, 'Could not start a session. Try again.');
  return json({ ok: true, username }, 200, { 'Set-Cookie': sessionCookie(request, token, SESSION_MS / 1000) });
}

async function readMenu(bucket) {
  const object = await bucket.get(MENU_KEY);
  if (!object) throw Object.assign(new Error('Ordering is unavailable until the menu is loaded'), { status: 503 });
  return normalizeMenu(await object.json());
}

async function placeOrder(request, bucket) {
  const body = await readBody(request);
  const validated = orderInput(body, await readMenu(bucket));
  const paymentMethod = body.paymentMethod ?? 'online';
  if (paymentMethod !== 'cash' && paymentMethod !== 'online') return fail(400, 'Select cash or online payment');
  const proof = paymentMethod === 'online' ? await readScreenshot(body.paymentProof) : null;
  const now = new Date();
  const id = 'RT-' + now.getTime().toString(36).toUpperCase() + '-' + randomUUID().replaceAll('-', '').toUpperCase();
  const order = {
    id, createdAt: now.toISOString(), ...validated, paymentMethod, status: 'pending_review',
    proofFile: proof ? id + '.' + proof.extension : '', proofMime: proof?.mime || ''
  };
  if (proof) {
    const saved = await bucket.put(RECEIPTS + order.proofFile, proof.data, {
      onlyIf: CREATE_ONLY, httpMetadata: { contentType: proof.mime }
    });
    if (!saved) return fail(503, 'Could not save the payment screenshot. Try again.');
  }
  // A failed response from R2 can leave the outcome unknown. Keep the private
  // proof in that case so a committed order cannot lose its image.
  let saved;
  try {
    saved = await saveOrder(bucket, order);
  } catch (err) {
    const committed = await bucket.get(orderKey(order.id)).catch(() => null);
    if (!committed || JSON.stringify(await committed.json()) !== JSON.stringify(order)) throw err;
    saved = committed;
  }
  if (!saved) return fail(503, 'Could not save the order. Try again.');
  return json({
    id, total: order.total, status: order.status, paymentMethod,
    message: paymentMethod === 'cash' ? 'Cash order submitted. Pay the organizer in cash.' : 'Order submitted. Awaiting online payment review.'
  }, 201);
}

async function adminOrders(request, bucket, url) {
  if (request.method === 'GET') {
    const cursor = url.searchParams.get('cursor') || undefined;
    if (!cursor) await resumeClears(bucket);
    const page = await listOrderPage(bucket, cursor);
    return json(page.orders, 200, page.cursor ? { 'X-Next-Cursor': page.cursor } : {});
  }
  if (request.method !== 'DELETE') return fail(404, 'Not found');
  const body = await readBody(request);
  if (body.confirmation !== 'CLEAR ALL ORDERS') return fail(400, 'Type CLEAR to confirm deleting all orders');
  const ids = body.expectedOrderIds;
  if (!Array.isArray(ids) || !ids.length || !ids.every(validOrderId) || new Set(ids).size !== ids.length) {
    return fail(409, 'Refresh the order list before clearing');
  }
  try {
    const result = await clearOrders(bucket, ids);
    return result ? json(result) : fail(409, 'Orders have changed. Refresh the list before clearing them');
  } catch {
    return fail(503, 'Could not finish clearing orders. Try again or refresh orders to resume.');
  }
}

async function adminOrder(request, bucket, id, action) {
  if (!validOrderId(id)) return fail(404, 'Order not found');
  const object = await bucket.get(orderKey(id));
  if (!object) return fail(404, 'Order not found');
  const order = await object.json();
  if (request.method === 'GET' && action === 'proof') {
    const mime = proofType(id, order.proofFile);
    if (!mime) return fail(404, 'Payment screenshot not found');
    const proof = await bucket.get(RECEIPTS + order.proofFile);
    if (!proof) return fail(404, 'Payment screenshot not found');
    return new Response(proof.body, {
      headers: {
        'Content-Type': mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer'
      }
    });
  }
  if (request.method === 'PATCH' && action === 'status') {
    const { status } = await readBody(request);
    if (!STATUSES.includes(status)) return fail(400, 'Invalid status');
    const saved = await saveOrder(bucket, { ...order, status, updatedAt: new Date().toISOString() }, { etagMatches: object.etag });
    return saved ? json({ ok: true, status }) : fail(409, 'Order has changed. Refresh the order list.');
  }
  return fail(404, 'Not found');
}

async function route(request, env) {
  const url = new URL(request.url);
  const { pathname } = url;
  const { PORTAL_DATA: bucket, ADMIN_USER: username, ADMIN_PASSWORD: password } = env;
  if (!bucket) return fail(503, 'Portal storage is unavailable');
  if (request.method === 'GET' && pathname === '/api/menu') {
    return json(await readMenu(bucket), 200, { 'X-Payment-Upload': 'multipart' });
  }
  if (request.method === 'POST' && pathname === '/api/orders') {
    if (env.PORTAL_READ_ONLY === 'true') return fail(503, 'Ordering is temporarily paused');
    return placeOrder(request, bucket);
  }
  if (!pathname.startsWith('/api/admin/')) return fail(404, 'Not found');
  if (!username || typeof password !== 'string' || password.length < 16) return fail(503, 'Admin sign-in is unavailable');
  if (request.method === 'POST' && pathname === '/api/admin/login') return login(request, env);

  const key = sessionKey(request, password);
  if (request.method === 'POST' && pathname === '/api/admin/logout') {
    if (key) await bucket.delete(key);
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(request, '', 0) });
  }
  const session = key ? await bucket.get(key) : null;
  if (!session || (await session.json()).expires <= Date.now()) return fail(401, 'Admin login required');
  if (env.PORTAL_READ_ONLY === 'true' && ['DELETE', 'PATCH', 'PUT'].includes(request.method)) {
    return fail(503, 'Portal changes are temporarily paused');
  }
  if (request.method === 'GET' && pathname === '/api/admin/me') return json({ username });
  if (pathname === '/api/admin/orders') return adminOrders(request, bucket, url);
  if (pathname === '/api/admin/menu') {
    if (request.method === 'GET') return json(await readMenu(bucket));
    if (request.method === 'PUT') {
      const body = await readBody(request);
      let menu;
      try { menu = normalizeMenu(body); }
      catch (err) { return fail(400, err.message); }
      await writeJson(bucket, MENU_KEY, menu);
      return json({ ok: true, itemCount: menu.items.length });
    }
  }
  const match = /^\/api\/admin\/orders\/([^/]+)\/(proof|status)$/.exec(pathname);
  return match ? adminOrder(request, bucket, match[1], match[2]) : fail(404, 'Not found');
}

async function handleRequest(request, env) {
  try {
    return await route(request, env);
  } catch (err) {
    if ((err.status >= 400 && err.status < 500) || err.status === 503) return fail(err.status, err.message);
    console.error('Portal request failed', request.method, err.name);
    return fail(500, 'Server error');
  }
}

module.exports = { handleRequest };
