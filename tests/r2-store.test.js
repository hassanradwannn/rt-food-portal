'use strict';

const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const test = require('node:test');
const { clearOrders, orderKey, resumeClears, saveOrder } = require('../lib/r2-store');

function testBucket() {
  const objects = new Map();
  return {
    async put(key, body, options = {}) {
      const current = objects.get(key);
      const condition = options.onlyIf;
      if (condition instanceof Headers && condition.get('If-None-Match') === '*' && current) return null;
      if (condition?.etagMatches && condition.etagMatches !== current?.etag) return null;
      const object = {
        key,
        etag: createHash('sha256').update(body).digest('hex'),
        customMetadata: options.customMetadata,
        json: async () => JSON.parse(body)
      };
      objects.set(key, object);
      return object;
    },
    async get(key) { return objects.get(key) || null; },
    async list({ prefix, limit }) {
      return {
        objects: [...objects.values()].filter(object => object.key.startsWith(prefix)).slice(0, limit),
        truncated: false
      };
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    }
  };
}

test('independent R2 creates keep all orders and reject replacements', async () => {
  const bucket = testBucket();
  const orders = Array.from({ length: 25 }, (_, i) => ({ id: 'RT-TEST-' + i, status: 'pending_review' }));
  const writes = await Promise.all(orders.map(order => saveOrder(bucket, order)));
  assert.ok(writes.every(Boolean));
  assert.equal((await bucket.list({ prefix: 'orders/' })).objects.length, orders.length);
  assert.equal(await saveOrder(bucket, { ...orders[0], status: 'confirmed' }), null);
  assert.deepEqual(await (await bucket.get(orderKey(orders[0].id))).json(), orders[0]);
});

test('a clear rejects stale IDs and can resume without touching a concurrent order', async () => {
  const bucket = testBucket();
  const first = { id: 'RT-FIRST', proofFile: 'RT-FIRST.png' };
  const second = { id: 'RT-SECOND' };
  const concurrent = { id: 'RT-CONCURRENT' };
  const receipt = 'receipts/' + first.proofFile;
  await bucket.put(receipt, 'synthetic');
  const saved = await saveOrder(bucket, first);
  await saveOrder(bucket, second);
  assert.equal(await clearOrders(bucket, [first.id]), null);

  const remove = bucket.delete;
  let receiptFailed = false;
  bucket.delete = async keys => {
    if (Array.isArray(keys) && keys.includes(orderKey(first.id))) await saveOrder(bucket, concurrent);
    if (Array.isArray(keys) && keys.includes(receipt) && !receiptFailed) {
      receiptFailed = true;
      throw new Error('Temporary receipt deletion failure');
    }
    return remove(keys);
  };
  await assert.rejects(clearOrders(bucket, [first.id, second.id]), /Temporary receipt deletion failure/);
  assert.equal(await bucket.get(orderKey(first.id)), null);
  assert.equal(await saveOrder(bucket, { ...first, status: 'confirmed' }, { etagMatches: saved.etag }), null);
  assert.ok(await bucket.get(receipt));
  await resumeClears(bucket);
  assert.equal(await bucket.get(receipt), null);
  assert.equal((await bucket.list({ prefix: 'clear/' })).objects.length, 0);
  assert.deepEqual(await (await bucket.get(orderKey(concurrent.id))).json(), concurrent);
});
