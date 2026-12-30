import assert from 'node:assert';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateQuery } from '../../core/src/index.js';
import { BloodDriver } from '../src/BloodDriver.js';
import { BLOOD_CONFIG } from '../src/config.js';
import { native } from '../src/native.js';
import { createRandom } from './random.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDataPath = path.join(__dirname, 'test-data-index');
const { minRecords, afterScans, maxPerCollection } = BLOOD_CONFIG.index;
const RECORDS = minRecords + 2000;

const where = (field, operator, value) => ({ type: 'where', field: [field].flat(), operator, value });
const orderBy = (field, direction = 'asc') => ({ type: 'orderBy', field: [field].flat(), direction });
const take = count => ({ type: 'take', count });
const indexCount = driver => native.stats(driver._handle)[4];
const settled = driver => driver._runExclusive(async () => {});

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fill(driver, count, record) {
  await Promise.all(Array.from({ length: count }, (_, i) => driver.set('records', `r${i}`, record(i))));
}

// Queries until the driver decides to build an index, and waits for it.
async function scanUntilIndexed(driver, ...steps) {
  const before = indexCount(driver);
  for (let i = 0; i < afterScans * 2 && indexCount(driver) === before; i += 1) {
    await driver.query(['records'], steps);
    await settled(driver);
  }
  assert.strictEqual(indexCount(driver), before + 1);
}

describe('BloodDriver automatic indexes', function () {
  this.timeout(60000);

  beforeEach(function () {
    fs.rmSync(testDataPath, { recursive: true, force: true });
  });

  afterEach(function () {
    fs.rmSync(testDataPath, { recursive: true, force: true });
  });

  it('validates autoIndex eagerly', function () {
    assert.throws(() => new BloodDriver({ path: testDataPath, autoIndex: 'yes' }), /autoIndex must be a boolean/);
  });

  it('indexes a field once scans for it add up, and keeps the index across reopenings', async function () {
    const driver = new BloodDriver({ path: testDataPath });
    await fill(driver, RECORDS, i => ({ code: i }));
    await driver.checkpoint();

    await driver.query(['records'], [where('code', '=', 7)]);
    await settled(driver);
    assert.strictEqual(indexCount(driver), 0);
    await scanUntilIndexed(driver, where('code', '=', 7));
    await driver.disconnect();

    await driver.connect();
    assert.strictEqual(indexCount(driver), 1);
    assert.deepStrictEqual(await driver.query(['records'], [where('code', '=', 7)]), [{ id: 'r7', value: { code: 7 } }]);
    assert.strictEqual(await driver.checkIntegrity(), 'ok');
    await driver.disconnect();
  });

  it('leaves small collections and filters that match a lot without an index', async function () {
    const driver = new BloodDriver({ path: testDataPath });
    await fill(driver, RECORDS, i => ({ code: i, half: i % 2 }));
    for (let i = 0; i < minRecords / 2; i += 1) driver.set('few', `r${i}`, { code: i });
    await driver.checkpoint();
    for (let i = 0; i < afterScans * 3; i += 1) {
      await driver.query(['few'], [where('code', '=', i)]);
      await driver.query(['records'], [where('half', '=', 1)]);
    }
    await settled(driver);
    assert.strictEqual(indexCount(driver), 0);
    await driver.disconnect();
  });

  it('indexes the field that sorted queries take the first records by', async function () {
    const driver = new BloodDriver({ path: testDataPath });
    await fill(driver, RECORDS, i => ({ code: i, half: i % 2 }));
    await driver.checkpoint();
    // Sorting everything gains nothing from an index.
    for (let i = 0; i < afterScans * 2; i += 1) await driver.query(['records'], [orderBy('code')]);
    await settled(driver);
    assert.strictEqual(indexCount(driver), 0);

    await scanUntilIndexed(driver, orderBy('code', 'desc'), take(2));
    const last = [RECORDS - 1, RECORDS - 2].map(i => ({ id: `r${i}`, value: { code: i, half: i % 2 } }));
    assert.deepStrictEqual(await driver.query(['records'], [orderBy('code', 'desc'), take(2)]), last);
    assert.deepStrictEqual(await driver.query(['records'], [where('half', '=', 1), orderBy('code', 'desc'), take(1)]), last.slice(0, 1));

    // Records without the field come first when the order is descending, and the log counts at once.
    await driver.set('records', 'r5', { half: 1 });
    await driver.set('records', 'r6', { code: -1, half: 0 });
    const ids = async (...steps) => (await driver.query(['records'], steps)).map(record => record.id);
    for (const folded of [false, true]) {
      assert.deepStrictEqual(await ids(orderBy('code', 'desc'), take(2)), ['r5', `r${RECORDS - 1}`], `folded: ${folded}`);
      assert.deepStrictEqual(await ids(orderBy('code'), take(3)), ['r6', 'r0', 'r1'], `folded: ${folded}`);
      await driver.checkpoint();
    }
    await driver.disconnect();
  });

  it('stops at the limit of indexes per collection', async function () {
    const driver = new BloodDriver({ path: testDataPath });
    const fields = Array.from({ length: maxPerCollection + 1 }, (_, i) => `f${i}`);
    await fill(driver, RECORDS, i => Object.fromEntries(fields.map(field => [field, i])));
    await driver.checkpoint();
    for (const field of fields.slice(0, maxPerCollection)) await scanUntilIndexed(driver, where(field, '=', 7));
    for (let i = 0; i < afterScans * 3; i += 1) await driver.query(['records'], [where(fields.at(-1), '=', i)]);
    await settled(driver);
    assert.strictEqual(indexCount(driver), maxPerCollection);
    await driver.disconnect();
  });

  it('builds nothing with autoIndex: false, and vacuum() then removes what the file has', async function () {
    const indexed = new BloodDriver({ path: testDataPath });
    await fill(indexed, RECORDS, i => ({ code: i, other: i }));
    await indexed.checkpoint();
    await scanUntilIndexed(indexed, where('code', '=', 7));
    await indexed.disconnect();

    const plain = new BloodDriver({ path: testDataPath, autoIndex: false });
    for (let i = 0; i < afterScans * 3; i += 1) await plain.query(['records'], [where('other', '=', i)]);
    await settled(plain);
    assert.strictEqual(indexCount(plain), 1);
    await plain.vacuum();
    assert.strictEqual(indexCount(plain), 0);
    assert.deepStrictEqual(await plain.query(['records'], [where('code', '=', 7)]), [{ id: 'r7', value: { code: 7, other: 7 } }]);
    await plain.disconnect();
  });

  it('gives what evaluateQuery() gives, while the collection changes', async function () {
    const FIELDS = ['rank', 'number', 'mixed', ['nested', 'code'], 'text'];
    const OPERATORS = ['=', '=', '=', 'in', '>', '>=', '<', '<='];
    const ODD = [null, true, false, 0, -0, -1.5, 5e-324, 1e21, '', 'a', 'ñ', '🩸', '\ud800', '\uffff', 'a\u0000', 'a\u0001'];

    for (let seed = 1; seed <= 2; seed += 1) {
      const random = createRandom(seed);
      const pick = list => list[random(list.length)];
      const values = {
        // Of one type but for a short while, and with many ties.
        rank: () => (odd && random(300) === 0 ? pick(['a', true]) : random(400)),
        number: () => (random(3000) - 1500) / 4,
        text: () => `${pick(['', 'a', 'ñ', '🩸'])}${random(3000)}`,
        mixed: () => (random(3) ? random(3000) : pick(ODD)),
        nested: () => random(3000),
      };
      const valueOf = field => values[Array.isArray(field) ? field[0] : field]();
      // A scan that meets an array on the way to the field is left to JavaScript, which asks for no index.
      let arrays = false;
      let odd = false;
      const record = () => {
        if (random(200) === 0) return pick([5, 'text', null, {}, ...(arrays ? [[], [{ number: 1 }]] : [])]);
        const made = {};
        if (random(100)) made.rank = random(100) ? values.rank() : null;
        for (const field of ['number', 'text', 'mixed']) if (random(20)) made[field] = random(200) ? values[field]() : pick([[], [1], {}, { a: 1 }]);
        if (random(20)) made.nested = random(100) ? { code: values.nested() } : pick([null, 7, ...(arrays ? [[1]] : [])]);
        return made;
      };

      const driver = new BloodDriver({ name: `seed-${seed}`, path: testDataPath, durability: 'fast' });
      await fill(driver, RECORDS, record);
      await driver.checkpoint();
      for (const field of FIELDS.slice(0, maxPerCollection)) await scanUntilIndexed(driver, where(field, '=', 7));
      arrays = true;

      for (let round = 0; round < 12; round += 1) {
        odd = round === 5;
        if (round === 7) {
          for (const { id } of evaluateQuery(await driver.get('records'), [where('rank', 'in', ['a', true])])) driver.del('records', id);
        }
        for (let i = random(400); i > 0; i -= 1) {
          const id = `r${random(RECORDS + 500)}`;
          switch (random(6)) {
            case 0: driver.del('records', id); break;
            case 1: driver.set('records', id, 'number', values.number()); break;
            case 2: driver.del('records', id, 'text'); break;
            default: driver.set('records', id, record());
          }
        }
        await settled(driver);
        if (random(3) === 0) await driver.checkpoint();
        if (random(4) === 0) await driver.disconnect();
        if (random(6) === 0) await driver.vacuum();

        const stored = await driver.get('records');
        for (let i = 0; i < 20; i += 1) {
          const steps = Array.from({ length: random(3) }, () => {
            const field = pick(FIELDS);
            const operator = pick(OPERATORS);
            return where(field, operator, operator === 'in' ? [valueOf(field), pick(ODD), valueOf(field)] : random(6) ? valueOf(field) : pick(ODD));
          });
          if (random(2)) steps.push(orderBy(random(2) ? 'rank' : pick(FIELDS), pick(['asc', 'desc'])));
          if (random(4) === 0) steps.push({ type: 'skip', count: random(40) });
          if (steps.length === 0 || random(4)) steps.push(take(random(20)));
          assert.strictEqual(
            JSON.stringify(await driver.query(['records'], steps)),
            JSON.stringify(evaluateQuery(stored, steps)),
            `seed ${seed}, round ${round}, steps ${JSON.stringify(steps)}`,
          );
        }
        assert.strictEqual(await driver.checkIntegrity(), 'ok');
      }
      assert.ok(indexCount(driver) > 0);
      await driver.disconnect();
    }
  });

  it('answers reads and keeps every write while an index is built', async function () {
    const driver = new BloodDriver({ path: testDataPath });
    await fill(driver, RECORDS * 4, i => ({ code: i }));
    await driver.checkpoint();
    while (!driver._indexing) await driver.query(['records'], [where('code', '=', 7)]);

    const writes = Array.from({ length: 100 }, (_, i) => driver.set('records', `late${i}`, { code: -1 - i }));
    assert.deepStrictEqual(await driver.get('records', 'r9'), { code: 9 });
    assert.strictEqual((await driver.query(['records'], [where('code', '=', 9)])).length, 1);
    await Promise.all(writes);
    assert.strictEqual(indexCount(driver), 1);
    assert.strictEqual((await driver.query(['records'], [where('code', '<', 0)])).length, 100);
    await driver.disconnect();
  });

  it('closes cleanly when disconnected while an index is built', async function () {
    const driver = new BloodDriver({ path: testDataPath });
    await fill(driver, RECORDS, i => ({ code: i }));
    await driver.checkpoint();
    while (!driver._indexing) await driver.query(['records'], [where('code', '=', 7)]);
    await driver.disconnect();
    assert.deepStrictEqual(fs.readdirSync(testDataPath), ['default.dblood']);
    assert.strictEqual(await driver.checkIntegrity(), 'ok');
    await driver.disconnect();
  });

  it('gives up quietly while another process writes', async function () {
    const options = { path: testDataPath, busyTimeoutMs: 1 };
    const driver = new BloodDriver(options);
    await fill(driver, RECORDS, i => ({ code: i }));
    await driver.checkpoint();
    const holder = new BloodDriver(options);
    await holder.connect();
    native.begin(holder._handle);
    while (!driver._indexing) await driver.query(['records'], [where('code', '=', 7)]);
    await settled(driver);
    assert.strictEqual(indexCount(driver), 0);
    native.rollback(holder._handle);
    await scanUntilIndexed(driver, where('code', '=', 7));
    await holder.disconnect();
    await driver.disconnect();
  });

  describe('with several processes', function () {
    const running = new Set();

    function start(args) {
      const child = fork(path.join(__dirname, 'worker.js'), [JSON.stringify({ path: testDataPath, name: 'shared', busyTimeoutMs: 5000, ...args })], {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      const worker = { child, committed: null, stderr: '' };
      child.stderr.on('data', data => { worker.stderr += data; });
      child.on('message', message => { worker.committed = message.value; });
      worker.exited = new Promise(resolve => child.on('exit', (code, signal) => {
        running.delete(child);
        resolve({ code, signal });
      }));
      running.add(child);
      return worker;
    }

    async function untilCommitted(worker, value) {
      while (worker.committed === null || worker.committed < value) {
        assert.ok(running.has(worker.child), worker.stderr);
        await wait(5);
      }
    }

    afterEach(function () {
      for (const child of running) child.kill('SIGKILL');
    });

    async function prepare() {
      const driver = new BloodDriver({ name: 'shared', path: testDataPath });
      await fill(driver, RECORDS, i => ({ code: `base:${i}` }));
      await driver.checkpoint();
      return driver;
    }

    it('finds what each process wrote, through indexes that any of them builds', async function () {
      const driver = await prepare();
      const workers = [0, 1, 2].map(workerId => start({ task: 'indexed-moves', workerId, ids: 50, from: 0 }));
      await Promise.all(workers.map(worker => untilCommitted(worker, 1500)));
      await driver.checkpoint();
      await Promise.all(workers.map(worker => untilCommitted(worker, 3000)));
      for (const worker of workers) worker.child.kill('SIGKILL');
      await Promise.all(workers.map(worker => worker.exited));
      await driver.get('records', 'r0');
      assert.strictEqual(indexCount(driver), 1);
      assert.strictEqual(await driver.checkIntegrity(), 'ok');
      await driver.disconnect();
    });

    it('survives processes that leave or are killed while they build an index', async function () {
      await (await prepare()).disconnect();
      for (let round = 0; round < 12; round += 1) {
        const worker = start({ task: 'exit-indexing', delayMs: round % 2 ? 1000 : round / 4 });
        if (round % 2) {
          const shared = path.join(testDataPath, 'shared.dblood-shm');
          while (!fs.existsSync(shared)) await wait(1);
          await wait(round * 3);
          worker.child.kill('SIGKILL');
        }
        const { code, signal } = await worker.exited;
        assert.ok(code === 0 || signal === 'SIGKILL', `left with ${signal ?? code}: ${worker.stderr}`);

        const driver = new BloodDriver({ name: 'shared', path: testDataPath, autoIndex: false });
        assert.strictEqual(await driver.checkIntegrity(), 'ok');
        const found = await driver.query(['records'], [where('code', '=', 'base:77')]);
        assert.deepStrictEqual(found, [{ id: 'r77', value: { code: 'base:77' } }]);
        await driver.vacuum();
        assert.strictEqual(indexCount(driver), 0);
        await driver.disconnect();
      }
    });
  });
});
