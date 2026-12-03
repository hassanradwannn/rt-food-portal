'use strict';

const MENU_KEY = 'menu.json';
const ORDERS = 'orders/';
const RECEIPTS = 'receipts/';
const CLEAR_JOBS = 'clear/';
const CREATE_ONLY = new Headers({ 'If-None-Match': '*' });
const PROOF_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function validOrderId(id) {
  return typeof id === 'string' && /^RT-[A-Z0-9-]{1,96}$/.test(id);
}

function proofType(id, filename) {
  if (typeof filename !== 'string' || !filename.startsWith(id + '.')) return undefined;
  const extension = filename.slice(id.length + 1);
  return Object.hasOwn(PROOF_TYPES, extension) ? PROOF_TYPES[extension] : undefined;
}

function orderKey(id) {
  return ORDERS + id + '.json';
}

async function writeJson(bucket, key, data, options = {}) {
  return bucket.put(key, JSON.stringify(data), {
    ...options,
    httpMetadata: { contentType: 'application/json' }
  });
}

async function saveOrder(bucket, order, onlyIf = CREATE_ONLY) {
  return writeJson(bucket, orderKey(order.id), order, {
    onlyIf, customMetadata: { proof: order.proofFile || '' }
  });
}

async function listOrderPage(bucket, cursor) {
  const page = await bucket.list({ prefix: ORDERS, cursor, limit: 100 });
  const orders = [];
  for (let start = 0; start < page.objects.length; start += 6) {
    const group = await Promise.all(page.objects.slice(start, start + 6).map(async ({ key }) => {
      const object = await bucket.get(key);
      return object ? object.json() : null;
    }));
    orders.push(...group.filter(Boolean));
  }
  return { orders, cursor: page.truncated ? page.cursor : undefined };
}

async function listOrderObjects(bucket) {
  const objects = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix: ORDERS, cursor, include: ['customMetadata'] });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return objects;
}

async function deleteKeys(bucket, keys) {
  for (let start = 0; start < keys.length; start += 1000) {
    await bucket.delete(keys.slice(start, start + 1000));
  }
}

async function finishClear(bucket, key, job) {
  await deleteKeys(bucket, job.orders);
  await deleteKeys(bucket, job.proofs);
  await bucket.delete(key);
  return { ok: true, deletedOrders: job.orders.length, deletedProofs: job.proofs.length, failedProofs: 0 };
}

async function resumeClears(bucket) {
  // Process a bounded set of pending clears on each admin refresh.
  const pending = await bucket.list({ prefix: CLEAR_JOBS, limit: 5 });
  for (const { key } of pending.objects) {
    const object = await bucket.get(key);
    if (object) await finishClear(bucket, key, await object.json());
  }
}

async function clearOrders(bucket, ids) {
  const keys = ids.map(orderKey).sort();
  const bytes = new TextEncoder().encode(JSON.stringify(keys));
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
  const key = CLEAR_JOBS + digest + '.json';
  const pending = await bucket.get(key);
  if (pending) return finishClear(bucket, key, await pending.json());

  const objects = await listOrderObjects(bucket);
  const current = new Set(objects.map(object => object.key));
  if (current.size !== keys.length || keys.some(order => !current.has(order))) return null;

  const proofs = objects.flatMap(object => {
    const id = object.key.slice(ORDERS.length, -'.json'.length);
    const filename = object.customMetadata?.proof;
    return proofType(id, filename) ? [RECEIPTS + filename] : [];
  });
  const job = { orders: keys, proofs };
  await writeJson(bucket, key, job, { onlyIf: CREATE_ONLY });
  return finishClear(bucket, key, job);
}

module.exports = {
  MENU_KEY, ORDERS, RECEIPTS, CREATE_ONLY, validOrderId, proofType, orderKey, writeJson, saveOrder,
  listOrderPage, clearOrders, resumeClears
};
