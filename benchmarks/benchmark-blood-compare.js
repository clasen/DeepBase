// Compares deepblood with deepbase-sqlite, both with the `balanced` guarantee.
// Every sample runs in a process of its own.
//
//   node benchmark-blood-compare.js [--sizes 1000,100000] [--runs 15]
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OPS = 1000;
const SMALL_OPS = 200;
const SUSTAINED_OPS = 50000;
// Queries on one field that are enough for deepblood to index it.
const INDEXING_OPS = 32;
const DRIVERS = {
  sqlite: { file: '../packages/driver-sqlite/src/index.js', name: 'SqliteDriver', extension: '.db', options: { pragma: 'balanced' } },
  blood: { file: '../packages/deepblood/src/index.js', name: 'BloodDriver', extension: '.dblood', options: { durability: 'balanced' } },
};

const CITIES = ['Rosario', 'Córdoba', 'Mendoza', 'Salta', 'Ushuaia', 'La Plata', 'Neuquén', 'Posadas'];

function record(i) {
  return {
    id: i,
    name: `User ${i}`,
    email: `user${i}@example.com`,
    age: 18 + (i * 7919) % 60,
    active: i % 3 === 0,
    city: CITIES[i % CITIES.length],
    score: (i * 104729 % 100000) / 100,
    createdAt: 1700000000000 + i * 1000,
  };
}

// Blocks in use, since both drivers can leave sparse or preallocated files.
function diskUsage(base) {
  return ['', '-wal', '-shm'].reduce((sum, suffix) => {
    const stat = fs.statSync(base + suffix, { throwIfNoEntry: false });
    return sum + (stat ? stat.blocks * 512 : 0);
  }, 0);
}

// Memory that belongs to this process alone, without file pages the system can drop.
function privateMemory() {
  if (process.platform === 'linux') {
    const text = fs.readFileSync('/proc/self/smaps_rollup', 'utf8');
    return [...text.matchAll(/^Private_\w+:\s+(\d+) kB/gm)].reduce((sum, match) => sum + Number(match[1]) * 1024, 0);
  }
  const text = execFileSync('/usr/bin/footprint', ['-p', String(process.pid), '-f', 'bytes'], { encoding: 'utf8' });
  return Number(text.match(/Footprint: (\d+) B/)[1]);
}

function memory() {
  return { peakRss: process.resourceUsage().maxRSS * 1024, privateMemory: privateMemory() };
}

async function open(driverName, dir) {
  const { DeepBase } = await import('../packages/core/src/index.js');
  const { file, name, extension, options } = DRIVERS[driverName];
  const Driver = (await import(file))[name];
  const db = new DeepBase(new Driver({ name: 'bench', path: dir, ...options }));
  await db.connect();
  return { db, file: path.join(dir, `bench${extension}`) };
}

async function rate(count, operation) {
  const start = performance.now();
  for (let i = 0; i < count; i++) await operation(i);
  return count / ((performance.now() - start) / 1000);
}

async function burst(count, operation) {
  const start = performance.now();
  await Promise.all(Array.from({ length: count }, (_, i) => operation(i)));
  return count / ((performance.now() - start) / 1000);
}

async function measureWrites(driverName, dir, size) {
  const { db, file } = await open(driverName, dir);
  const results = {};
  for (let from = 0; from < size; from += OPS) {
    await Promise.all(Array.from({ length: Math.min(OPS, size - from) }, (_, i) => db.set('users', `user_${from + i}`, record(from + i))));
  }
  const pick = i => `user_${(i * 7919) % size}`;
  results.write = await rate(OPS, i => db.set('fresh', `item_${i}`, record(i)));
  results.update = await rate(OPS, i => db.upd('users', pick(i), user => ({ ...user, age: user.age + 1 })));
  await db.set('counter', 0);
  results.increment = await rate(OPS, () => db.inc('counter', 1));
  results.concurrentWrite = await burst(OPS, i => db.set('burst', `item_${i}`, record(i)));
  results.concurrentIncrement = await burst(OPS, () => db.inc('counter', 1));
  results.mixed = await burst(OPS, i => (i % 4 === 0 ? db.set('users', pick(i), record(i)) : db.get('users', pick(i))));
  results.delete = await rate(SMALL_OPS, i => db.del('burst', `item_${i}`));
  results.diskOpen = diskUsage(file);
  Object.assign(results, memory());
  await db.disconnect();
  results.diskClosed = diskUsage(file);
  return results;
}

async function measureReads(driverName, dir, size) {
  const { db } = await open(driverName, dir);
  const results = {};
  const pick = i => `user_${(i * 7919) % size}`;
  results.read = await rate(OPS, i => db.get('users', pick(i)));
  results.readField = await rate(OPS, i => db.get('users', pick(i), 'name'));
  results.concurrentRead = await burst(OPS, i => db.get('users', pick(i)));
  Object.assign(results, memory());
  // The reads above include the start of the process, while the runtime still
  // interprets the driver. This is the speed a long-running process settles at.
  await rate(SUSTAINED_OPS, i => db.get('users', pick(i)));
  results.sustainedRead = await rate(SUSTAINED_OPS, i => db.get('users', pick(i)));
  return results;
}

function queryRounds(size) {
  return size > 100000 ? 3 : 10;
}

async function measureQueries(driverName, dir, size) {
  const { db } = await open(driverName, dir);
  const results = {};
  const rounds = queryRounds(size);
  const users = () => db.query('users');
  results.where = await rate(rounds, i => users().where('id', '=', i * 97 % size).toArray());
  results.whereRange = await rate(rounds, () => users().where('age', '>', 70).where('city', '=', 'Salta').toArray());
  results.orderBy = await rate(rounds, () => users().orderBy('score', 'desc').take(10).toArray());
  results.page = await rate(rounds, i => users().skip(i * 10).take(10).toArray());
  Object.assign(results, memory());
  results.readAll = await rate(1, () => db.get('users'));
  return results;
}

// The speed of queries that a process keeps making. deepbase-sqlite reads the
// whole collection every time, so a few rounds are enough to measure it.
async function measureRepeatedQueries(driverName, dir, size) {
  const { db, file } = await open(driverName, dir);
  const results = {};
  const queries = {
    where: i => db.query('users').where('id', '=', i * 97 % size).toArray(),
    orderBy: () => db.query('users').orderBy('score', 'desc').take(10).toArray(),
  };
  for (const [name, query] of Object.entries(queries)) {
    if (driverName === 'blood') {
      await rate(INDEXING_OPS, query);
      // Waits for the index, which is built between writes.
      await db.getDriver(0).checkpoint();
    }
    results[name] = await rate(driverName === 'blood' ? SUSTAINED_OPS : queryRounds(size), query);
  }
  await db.disconnect();
  results.diskClosed = diskUsage(file);
  return results;
}

const PHASES = { writes: measureWrites, reads: measureReads, queries: measureQueries, repeated: measureRepeatedQueries };

const ROWS = [
  ['writes', 'write', 'Sequential write', 'rate', 2],
  ['writes', 'update', 'upd()', 'rate', 2],
  ['writes', 'increment', 'inc()', 'rate', 2],
  ['writes', 'delete', 'del()', 'rate'],
  ['writes', 'concurrentWrite', 'Concurrent write (1,000 at once)', 'rate', 1.5],
  ['writes', 'concurrentIncrement', 'Concurrent inc() (1,000 at once)', 'rate'],
  ['writes', 'mixed', 'Mixed, 75% reads', 'rate'],
  ['reads', 'read', 'Sequential read, first 1,000', 'rate', 1.3],
  ['reads', 'sustainedRead', 'Sequential read, sustained', 'rate'],
  ['reads', 'readField', 'Read of one field', 'rate'],
  ['reads', 'concurrentRead', 'Concurrent read', 'rate'],
  ['queries', 'where', 'query().where(id =)', 'rate', 5],
  ['queries', 'whereRange', 'query().where(range).where(=)', 'rate', 5],
  ['queries', 'orderBy', 'query().orderBy().take(10)', 'rate', 5],
  ['repeated', 'where', 'query().where(id =), repeated', 'rate'],
  ['repeated', 'orderBy', 'query().orderBy().take(10), repeated', 'rate'],
  ['queries', 'page', 'query().skip().take(10)', 'rate'],
  ['queries', 'readAll', 'get() of every record', 'rate'],
  ['writes', 'diskClosed', 'Disk, closed', 'bytes', 2],
  ['repeated', 'diskClosed', 'Disk, closed, after the repeated queries', 'bytes'],
  ['writes', 'diskOpen', 'Disk, open after writes', 'bytes', 2],
  ['writes', 'peakRss', 'Peak RSS, writing', 'bytes', 1],
  ['reads', 'peakRss', 'Peak RSS, reading', 'bytes', 1],
  ['queries', 'peakRss', 'Peak RSS, querying', 'bytes', 1],
  ['writes', 'privateMemory', 'Private memory, writing', 'bytes', 1],
  ['reads', 'privateMemory', 'Private memory, reading', 'bytes', 1],
  ['queries', 'privateMemory', 'Private memory, querying', 'bytes', 1],
];

function median(values) {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
}

function format(value, kind) {
  if (kind === 'bytes') return `${(value / 2 ** 20).toFixed(value < 2 ** 20 * 10 ? 2 : 1)} MB`;
  return value >= 10000 ? `${(value / 1000).toFixed(0)}k/s` : `${value.toFixed(value < 100 ? 1 : 0)}/s`;
}

function sample(driver, phase, dir, size) {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child', driver, phase, dir, size], {
    encoding: 'utf8',
    maxBuffer: 2 ** 24,
  });
  if (child.status !== 0) throw new Error(`${driver} ${phase} failed: ${child.stderr}`);
  return JSON.parse(child.stdout);
}

function compare(size, runs) {
  const samples = { sqlite: [], blood: [] };
  for (let run = 0; run < runs; run++) {
    // Alternating the order spreads thermal and background noise over both.
    const order = run % 2 ? ['blood', 'sqlite'] : ['sqlite', 'blood'];
    for (const driver of order) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepblood-bench-'));
      try {
        samples[driver].push(Object.fromEntries(
          Object.keys(PHASES).map(phase => [phase, sample(driver, phase, dir, size)]),
        ));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }

  console.log(`\n### ${size.toLocaleString('en-US')} records, median of ${runs}\n`);
  console.log('| Measure | deepbase-sqlite | deepblood | Advantage | Goal |');
  console.log('|---|---:|---:|---:|---:|');
  for (const [phase, key, label, kind, goal] of ROWS) {
    const [sqlite, blood] = ['sqlite', 'blood'].map(driver => median(samples[driver].map(result => result[phase][key])));
    const advantage = kind === 'bytes' ? sqlite / blood : blood / sqlite;
    const goalText = goal === undefined ? '' : `${goal}x ${advantage >= goal ? 'met' : 'MISSED'}`;
    console.log(`| ${label} | ${format(sqlite, kind)} | ${format(blood, kind)} | ${advantage.toFixed(2)}x | ${goalText} |`);
  }
}

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

if (process.argv[2] === '--child') {
  const [driver, phase, dir, size] = process.argv.slice(3);
  process.stdout.write(JSON.stringify(await PHASES[phase](driver, dir, Number(size))));
} else {
  const runs = Number(option('--runs', '15'));
  console.log(`${os.cpus()[0].model}, ${process.platform} ${process.arch}, ${process.versions.bun ? `Bun ${process.versions.bun}` : `Node.js ${process.version}`}`);
  for (const size of option('--sizes', '1000,100000').split(',').map(Number)) compare(size, runs);
}
