'use strict';

const { Buffer } = require('node:buffer');

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_BODY_BYTES = 12 * 1024 * 1024;

function validText(v, max = 120) { return typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max; }
function cleanText(v, max = 120) { return String(v || '').trim().slice(0, max); }
function badRequest(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

async function parsePayload(stream, type, length) {
  if (!stream) throw badRequest('Invalid JSON');
  if (Number(length) > MAX_BODY_BYTES) throw badRequest('Upload too large', 413);
  let bytes = 0;
  const limited = stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        controller.error(badRequest('Upload too large', 413));
        return;
      }
      controller.enqueue(chunk);
    }
  }));
  const response = new Response(limited, { headers: { 'Content-Type': type || 'application/json' } });
  const multipart = /^multipart\/form-data\b/i.test(type || '');
  try {
    const form = multipart ? await response.formData() : null;
    const value = form ? JSON.parse(form.get('order')) : await response.json();
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('Invalid JSON');
    if (form) value.paymentProof = form.get('paymentProof');
    return value;
  } catch (err) {
    if (err.status === 413 || bytes > MAX_BODY_BYTES) throw badRequest('Upload too large', 413);
    throw badRequest(multipart ? 'Invalid order upload' : 'Invalid JSON');
  }
}

function decodeScreenshot(s) {
  if (typeof s !== 'string') throw Object.assign(new Error('Payment screenshot is required'), { status: 400 });
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(s);
  if (!match) throw Object.assign(new Error('Use a PNG, JPG or WebP screenshot'), { status: 400 });
  const buf = Buffer.from(match[2], 'base64');
  return { buffer: buf, ...screenshotFormat('image/' + match[1], buf.length, buf) };
}

function screenshotFormat(mime, size, firstBytes) {
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mime];
  if (!extension) throw badRequest('Use a PNG, JPG or WebP screenshot');
  if (!size || size > MAX_UPLOAD_BYTES) throw badRequest('Screenshot must be 8 MB or less');
  const png = firstBytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const jpeg = firstBytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
  const webp = firstBytes.toString('ascii', 0, 4) === 'RIFF' && firstBytes.toString('ascii', 8, 12) === 'WEBP';
  if (!((extension === 'png' && png) || (extension === 'jpg' && jpeg) || (extension === 'webp' && webp))) {
    throw badRequest('Invalid screenshot file');
  }
  return { extension, mime };
}

async function readScreenshot(value) {
  if (value instanceof Blob) {
    const firstBytes = Buffer.from(await value.slice(0, 12).arrayBuffer());
    return { data: value, ...screenshotFormat(value.type, value.size, firstBytes) };
  }
  const { buffer, ...format } = decodeScreenshot(value);
  return { data: buffer, ...format };
}
function normalizeMenu(raw) {
  if (!raw || !Array.isArray(raw.categories) || !Array.isArray(raw.items)) throw new Error('Menu must have categories and items arrays');
  if (raw.categories.length > 100 || raw.items.length > 1500) throw new Error('Menu too large');
  const cats = raw.categories.map(c => {
    if (!validText(c.id, 80) || !validText(c.name, 100)) throw new Error('Category ID and name required');
    return { id: c.id, name: cleanText(c.name, 100) };
  });
  const catIds = new Set(cats.map(c => c.id));
  if (catIds.size !== cats.length) throw new Error('Duplicate category ID');
  const items = raw.items.map(it => {
    if (!validText(it.id, 80) || !validText(it.name, 180) || !catIds.has(it.categoryId) || typeof it.price !== 'number' || !Number.isFinite(it.price) || it.price < 0 || it.price > 100000) throw new Error('Invalid item, category or price');
    return { id: it.id, categoryId: it.categoryId, name: cleanText(it.name, 180), description: cleanText(it.description, 400), price: Math.round(it.price * 100) / 100, available: it.available !== false };
  });
  if (new Set(items.map(it => it.id)).size !== items.length) throw new Error('Duplicate item ID');
  return { portalTitle: cleanText(raw.portalTitle, 80) || 'RT Food Portal', restaurantName: cleanText(raw.restaurantName, 120), currency: 'EGP', paymentInstructions: cleanText(raw.paymentInstructions, 600), sourceUrl: cleanText(raw.sourceUrl, 500), originalRestaurantUrl: cleanText(raw.originalRestaurantUrl, 500), importedAt: cleanText(raw.importedAt, 30), categories: cats, items };
}
function orderInput(body, menu) {
  if (!validText(body.customerName, 100)) throw Object.assign(new Error('Your name is required (max 100 characters)'), { status: 400 });
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100) throw Object.assign(new Error('Please add items to your cart'), { status: 400 });
  const available = new Map(menu.items.filter(it => it.available).map(it => [it.id, it]));
  const quantities = new Map();
  for (const it of body.items) {
    if (!it || typeof it.id !== 'string' || !Number.isInteger(it.quantity) || it.quantity < 1 || it.quantity > 50 || !available.has(it.id)) throw Object.assign(new Error('Cart contains an unavailable item or invalid quantity'), { status: 400 });
    quantities.set(it.id, (quantities.get(it.id) || 0) + it.quantity);
    if (quantities.get(it.id) > 50) throw Object.assign(new Error('Maximum 50 of each item'), { status: 400 });
  }
  const lines = [...quantities].map(([id, quantity]) => { const it = available.get(id); return { id, name: it.name, quantity, unitPrice: it.price, lineTotal: Math.round(it.price * quantity * 100) / 100 }; });
  return { customerName: cleanText(body.customerName, 100), note: cleanText(body.note, 400), items: lines, total: Math.round(lines.reduce((sum, it) => sum + it.lineTotal, 0) * 100) / 100 };
}

module.exports = { MAX_BODY_BYTES, normalizeMenu, orderInput, decodeScreenshot, readScreenshot, parsePayload };
