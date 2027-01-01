/**
 * Compares the drivers that run on Node.js with the same operations.
 * Every sample runs in its own process, and the table shows the median.
 *
 *   node benchmark-compare.js [--records 1000,10000] [--runs 7]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import DeepBase from '../packages/core/src/index.js';

const READS = 10_000;
const QUERIES = 5;

// JsonDriver rewrites its file on every write, so it gets fewer operations
const DRIVERS = {
  json: { label: 'JSON', operations: 100, load: async () => (await import('../packages/driver-json/src/index.js')).JsonDriver },
  sqlite: { label: 'SQLite', operations: 1000, load: async () => (await import('../packages/driver-sqlite/src/index.js')).SqliteDriver },
  deepblood: { label: 'deepblood', operations: 1000, load: async () => (await import('../packages/deepblood/src/index.js')).BloodDriver },
};

const MEASURES = {
  write: 'Sequential write',
  concurrentWrite: 'Concurrent write',
  read: 'Sequential read',
  increment: 'Increment',
  update: 'Update',
  delete: 'Delete',
  queue: 'Queue (add + shift)',
  query: 'query().where()',
  memory: 'Peak RSS (MB)',
};

const record = (i) => ({ id: i, name: `Item ${i}`, group: i % 100, tags: ['a', 'b'], meta: { version: 1 } });

async function measure(count, operation) {
  const start = performance.now();
  await operation();
  return count / ((performance.now() - start) / 1000);
}

async function sample(driverName, records, dir) {
  const { operations, load } = DRIVERS[driverName];
  const Driver = await load();
  const db = new DeepBase(new Driver({ path: dir, name: 'compare' }));
  await db.connect();
  const items = {};
  for (let i = 0; i < records; i++) items[`item_${i}`] = record(i);
  await db.set('items', items);
  await db.set('counter', 0);
  // The first nested write splits the loaded object into records, once
  await db.set('items', 'warmup', record(0));
  await db.del('items', 'warmup');

  const existing = (i) => `item_${(i * 7919) % records}`;
  const results = {};

  results.write = await measure(operations, async () => {
    for (let i = 0; i < operations; i++) await db.set('items', `new_${i}`, record(i));
  });
  results.concurrentWrite = await measure(operations, () => Promise.all(
    Array.from({ length: operations }, (_, i) => db.set('items', `burst_${i}`, record(i)))
  ));
  results.read = await measure(READS, async () => {
    for (let i = 0; i < READS; i++) await db.get('items', existing(i));
  });
  results.increment = await measure(operations, async () => {
    for (let i = 0; i < operations; i++) await db.inc('counter', 1);
  });
  results.update = await measure(operations, async () => {
    for (let i = 0; i < operations; i++) await db.upd('items', existing(i), (v) => ({ ...v, updated: true }));
  });
  results.delete = await measure(operations, async () => {
    for (let i = 0; i < operations; i++) await db.del('items', `new_${i}`);
  });
  results.queue = await measure(operations * 2, async () => {
    for (let i = 0; i < operations; i++) await db.add('queue', { id: i });
    for (let i = 0; i < operations; i++) await db.shift('queue');
  });
  results.query = await measure(QUERIES, async () => {
    for (let i = 0; i < QUERIES; i++) await db.query('items').where('group', '=', i).toArray();
  });

  if (await db.get('counter') !== operations) throw new Error(`${driverName}: wrong counter`);
  if (await db.query('items').count() !== records + operations) throw new Error(`${driverName}: wrong record count`);
  results.memory = process.resourceUsage().maxRSS / 1024;
  await db.disconnect();
  return results;
}

function runSample(driverName, records) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepbase-compare-'));
  try {
    const child = spawnSync(process.execPath, [
      '--no-warnings', fileURLToPath(import.meta.url), '--sample', driverName, '--records', String(records), '--dir', dir,
    ], { encoding: 'utf8' });
    if (child.status !== 0) throw new Error(`${driverName} failed:\n${child.stderr}`);
    return JSON.parse(child.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const format = (value) => value >= 100 ? Math.round(value).toLocaleString('en-US') : value.toFixed(1);

function compare(records, runs) {
  const names = Object.keys(DRIVERS);
  const samples = Object.fromEntries(names.map((name) => [name, []]));
  for (let run = 0; run < runs; run++) {
    // Rotate the order so that no driver always runs first
    for (let i = 0; i < names.length; i++) {
      const name = names[(run + i) % names.length];
      samples[name].push(runSample(name, records));
    }
  }

  console.log(`\n${records.toLocaleString('en-US')} records, median of ${runs} runs, operations per second\n`);
  console.log(`| Operation | ${names.map((name) => DRIVERS[name].label).join(' | ')} |`);
  console.log(`|---|${names.map(() => '---:').join('|')}|`);
  for (const [key, label] of Object.entries(MEASURES)) {
    const cells = names.map((name) => format(median(samples[name].map((s) => s[key]))));
    console.log(`| ${label} | ${cells.join(' | ')} |`);
  }
}

const { values } = parseArgs({
  options: {
    records: { type: 'string', default: '1000,10000' },
    runs: { type: 'string', default: '7' },
    sample: { type: 'string' },
    dir: { type: 'string' },
  },
});

if (values.sample) {
  console.log(JSON.stringify(await sample(values.sample, Number(values.records), values.dir)));
} else {
  for (const records of values.records.split(',')) compare(Number(records), Number(values.runs));
}
