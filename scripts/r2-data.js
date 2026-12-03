'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const {
  S3Client, GetObjectCommand, PutObjectCommand, paginateListObjectsV2
} = require('@aws-sdk/client-s3');
const { normalizeMenu, readScreenshot } = require('../lib/portal');
const { MENU_KEY, ORDERS, RECEIPTS, validOrderId, proofType, orderKey } = require('../lib/r2-store');

function readJson(bytes) {
  return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
}

function receiptMime(filename) {
  return proofType(path.parse(filename).name, filename);
}

async function snapshot(directory) {
  const menu = await fs.readFile(path.join(directory, MENU_KEY));
  normalizeMenu(readJson(menu));
  const orders = readJson(await fs.readFile(path.join(directory, 'orders.json')));
  if (!Array.isArray(orders)) throw new Error('orders.json must contain a JSON array');
  const objects = new Map([[MENU_KEY, { bytes: menu, type: 'application/json' }]]);
  const receipts = await fs.readdir(path.join(directory, 'receipts'), { withFileTypes: true });
  for (const receipt of receipts) {
    const mime = receiptMime(receipt.name);
    if (!receipt.isFile() || !mime || !validOrderId(path.parse(receipt.name).name)) {
      throw new Error('Unexpected entry in the receipts directory');
    }
    const bytes = await fs.readFile(path.join(directory, 'receipts', receipt.name));
    await readScreenshot(new Blob([bytes], { type: mime }));
    objects.set(RECEIPTS + receipt.name, { bytes, type: mime });
  }
  for (const order of orders) {
    if (!order || !validOrderId(order.id) || objects.has(orderKey(order.id)) || !Number.isFinite(Date.parse(order.createdAt))) {
      throw new Error('An order has an invalid or duplicate ID or creation date');
    }
    const proof = order.proofFile || '';
    if (proof && (!proofType(order.id, proof) || !objects.has(RECEIPTS + proof))) {
      throw new Error('An order references a missing or invalid payment screenshot');
    }
    if ((order.paymentMethod === 'cash' && proof) || ((order.paymentMethod ?? 'online') === 'online' && !proof)) {
      throw new Error('An order has an unexpected payment screenshot reference');
    }
    objects.set(orderKey(order.id), {
      bytes: Buffer.from(JSON.stringify(order)),
      type: 'application/json',
      metadata: proof ? { proof } : undefined
    });
  }
  return objects;
}

async function getObject(client, bucket, key) {
  const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return { bytes: Buffer.from(await result.Body.transformToByteArray()), metadata: result.Metadata };
}

function identical(key, source, stored) {
  const bodyMatches = key.startsWith(ORDERS)
    ? isDeepStrictEqual(readJson(source.bytes), readJson(stored.bytes))
    : source.bytes.equals(stored.bytes);
  return bodyMatches && (source.metadata?.proof || '') === (stored.metadata?.proof || '');
}

async function listKeys(client, bucket, prefix) {
  const keys = [];
  for await (const page of paginateListObjectsV2({ client }, { Bucket: bucket, Prefix: prefix })) {
    keys.push(...(page.Contents || []).map(object => object.Key));
  }
  return keys;
}

async function importObjects(client, bucket, objects) {
  // The snapshot inserts the menu and receipts before the orders that reference them.
  for (const [key, { bytes, type, metadata }] of objects) {
    try {
      await client.send(new PutObjectCommand({
        Bucket: bucket, Key: key, Body: bytes, ContentType: type, Metadata: metadata, IfNoneMatch: '*'
      }));
    } catch (err) {
      if (err.$metadata?.httpStatusCode !== 412) throw err;
      if (!identical(key, objects.get(key), await getObject(client, bucket, key))) {
        throw new Error('An existing R2 object differs from the snapshot. Import stopped before overwriting it.');
      }
    }
  }
}

async function verifyObjects(client, bucket, objects) {
  const keys = [...await listKeys(client, bucket, ORDERS), ...await listKeys(client, bucket, RECEIPTS)];
  if (keys.length !== objects.size - 1 || keys.some(key => !objects.has(key))) {
    throw new Error('R2 order or receipt counts or IDs differ from the snapshot');
  }
  for (const [key, source] of objects) {
    if (!identical(key, source, await getObject(client, bucket, key))) {
      throw new Error('An R2 object differs from the local snapshot');
    }
  }
}

async function exportObjects(client, bucket, directory) {
  if ((await listKeys(client, bucket, 'clear/')).length) throw new Error('Refresh Admin → Orders to finish pending clears before exporting');
  const receiptKeys = await listKeys(client, bucket, RECEIPTS);
  const orderKeys = await listKeys(client, bucket, ORDERS);
  const menu = await getObject(client, bucket, MENU_KEY);
  const orders = [];
  for (const key of orderKeys) {
    const order = readJson((await getObject(client, bucket, key)).bytes);
    if (!validOrderId(order.id) || orderKey(order.id) !== key) throw new Error('Invalid order in R2');
    orders.push(order);
  }
  orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // Use a new directory so an export cannot overwrite the Windows installation.
  await fs.mkdir(directory);
  await fs.mkdir(path.join(directory, 'receipts'));
  for (const key of receiptKeys) {
    const filename = key.slice(RECEIPTS.length);
    if (!validOrderId(path.parse(filename).name) || !receiptMime(filename)) {
      throw new Error('Invalid receipt filename in R2');
    }
    const { bytes } = await getObject(client, bucket, key);
    await fs.writeFile(path.join(directory, 'receipts', filename), bytes, { flag: 'wx' });
  }
  await fs.writeFile(path.join(directory, MENU_KEY), menu.bytes, { flag: 'wx' });
  await fs.writeFile(path.join(directory, 'orders.json'), JSON.stringify(orders, null, 2) + '\n', { flag: 'wx' });
  const exported = await snapshot(directory);
  await verifyObjects(client, bucket, exported);
  return exported;
}

function connect() {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = process.env;
  if (!/^[a-f0-9]{32}$/i.test(R2_ACCOUNT_ID || '') || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    throw new Error('Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY in this shell');
  }
  return new S3Client({
    region: 'auto',
    endpoint: 'https://' + R2_ACCOUNT_ID + '.r2.cloudflarestorage.com',
    forcePathStyle: true,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED'
  });
}

async function main() {
  const [operation, directory, bucket = 'rt-food-portal-data'] = process.argv.slice(2);
  if (!['check', 'import', 'verify', 'export'].includes(operation) || !directory) {
    throw new Error('Usage: npm run data:r2 -- check|import|verify|export <directory> [bucket]');
  }
  let objects;
  if (operation === 'check') {
    objects = await snapshot(directory);
  } else {
    const client = connect();
    try {
      if (operation === 'export') {
        objects = await exportObjects(client, bucket, directory);
      } else {
        objects = await snapshot(directory);
        if (operation === 'import') await importObjects(client, bucket, objects);
        await verifyObjects(client, bucket, objects);
      }
    } finally {
      client.destroy();
    }
  }
  const keys = [...objects.keys()];
  const orders = keys.filter(key => key.startsWith(ORDERS)).length;
  const receipts = keys.filter(key => key.startsWith(RECEIPTS)).length;
  console.log(operation + ' complete: 1 menu, ' + orders + ' orders, ' + receipts + ' screenshots');
}

if (require.main === module) {
  main().catch(err => {
    console.error('R2 data transfer failed:', err.message);
    process.exitCode = 1;
  });
}

module.exports = { snapshot, importObjects, verifyObjects, exportObjects };
