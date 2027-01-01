import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { evaluateQuery } from '../../core/src/index.js';
import { SQLITE_CONFIG } from '../src/config.js';
import { ROOT_RANGE, compileFilter, listIndexes } from '../src/filter.js';
import { SqliteDriver } from '../src/SqliteDriver.js';

const testDataPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'test_filter_data');
const INDEXED_RECORDS = SQLITE_CONFIG.index.minRows;

const user = index => ({
  id: index,
  score: (index * 7919) % 10007,
  ratio: index / 7,
  active: index % 2 === 0,
  address: { zip: `z${index % 500}` },
});

const where = (field, operator, value) => ({ type: 'where', field: field.split('.'), operator, value });
const nested = depth => Array.from({ length: depth }).reduce(inner => [inner], 1);

describe('SqliteDriver query() filters', function () {
  this.timeout(30000);
  let opened;

  function open(options = {}) {
    const driver = new SqliteDriver({ name: 'filter', path: testDataPath, ...options });
    opened.push(driver);
    return driver;
  }

  async function seed(driver, count) {
    await Promise.all(Array.from({ length: count }, (_, index) => driver.set('users', `u${index}`, user(index))));
  }

  /** Every query has to return what reading the whole collection returns. */
  async function assertSameAsFullRead(driver, collection, steps) {
    const expected = evaluateQuery(driver._getSync(collection), steps);
    const actual = await driver.query(collection, steps);
    // As text: deepStrictEqual() overflows the stack on deeply nested values.
    assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected), JSON.stringify({ collection, steps }));
    return expected.length;
  }

  /** Run a query and tell whether it avoided reading the whole collection. */
  async function avoidsFullRead(driver, steps) {
    let fullReads = 0;
    driver._getSync = function (...args) {
      fullReads += 1;
      return SqliteDriver.prototype._getSync.apply(this, args);
    };
    try {
      await driver.query(['users'], steps);
    } finally {
      delete driver._getSync;
    }
    return fullReads === 0;
  }

  async function search(driver, times, steps) {
    for (let index = 0; index < times; index++) await driver.query(['users'], steps(index));
    // An index is built in the write queue, which an empty exclusive task drains.
    await driver._runExclusive(async () => {});
  }

  beforeEach(function () {
    opened = [];
    fs.rmSync(testDataPath, { recursive: true, force: true });
  });

  afterEach(async function () {
    for (const driver of opened) await driver.disconnect();
    fs.rmSync(testDataPath, { recursive: true, force: true });
  });

  it('reads only the candidates of a large collection', async function () {
    const driver = open();
    await seed(driver, SQLITE_CONFIG.filter.minRows);
    for (const steps of [
      [where('id', '=', 7)],
      [where('id', 'in', [7, 8, 'x'])],
      [where('address.zip', '=', 'z3')],
      [where('score', '<', 100), { type: 'orderBy', field: ['score'], direction: 'desc' }, { type: 'take', count: 3 }],
      [where('active', '=', true), where('id', '=', 8)],
      [where('active', '!=', true), where('id', '=', 7)],
    ]) {
      assert.ok(await assertSameAsFullRead(driver, ['users'], steps) > 0);
      assert.ok(await avoidsFullRead(driver, steps), JSON.stringify(steps));
    }
  });

  it('filters records stored field by field', async function () {
    const driver = open();
    await seed(driver, SQLITE_CONFIG.filter.minRows);
    await driver.set(await driver.get());
    await driver.set('users', 'u7', 'address', 'zip', 'moved');
    for (const steps of [[where('address.zip', '=', 'moved')], [where('active', '=', false), where('score', '<', 50)]]) {
      assert.ok(await assertSameAsFullRead(driver, ['users'], steps) > 0);
      assert.ok(await avoidsFullRead(driver, steps), JSON.stringify(steps));
    }
  });

  it('reads the whole collection when it is small or the filter keeps most of it', async function () {
    const driver = open();
    await seed(driver, 10);
    assert.strictEqual(await avoidsFullRead(driver, [where('id', '=', 7)]), false);
    await seed(driver, SQLITE_CONFIG.filter.minRows);
    assert.strictEqual(await avoidsFullRead(driver, [where('id', '>=', 0)]), false);
  });

  it('matches a full read where SQLite and JavaScript compare differently', async function () {
    const cases = [
      // SQLite sorts strings by code point, JavaScript by UTF-16 unit.
      { values: ['\uffff', '😀'], step: where('value', '<', '\uffff'), matches: 1 },
      { values: ['\uffff', '😀'], step: where('value', '>', '😀'), matches: 1 },
      { values: [12.5, 12.25, -12.5, -12.25], step: where('value', '>', 12.25), matches: 1 },
      { values: [12.5, 12.25, -12.5, -12.25], step: where('value', '<', -12.25), matches: 1 },
      { values: [1e-7, 2e-7, 1e21], step: where('value', '>', 1e-7), matches: 2 },
      { values: [['a', 'b'], ['a'], 'ab'], step: where('value.length', '=', 2), matches: 1 },
      { values: [['a', 'b'], ['b'], { 0: 'a' }], step: where('value.0', '=', 'a'), matches: 2 },
      { values: [1, true, '1', null], step: where('value', '=', true), matches: 1 },
      { values: [1, true, '1', null, 'missing'], step: where('value', 'in', [null]), matches: 1 },
    ];
    const driver = open();
    driver._filterLimits = { ...SQLITE_CONFIG.filter, minRows: 1, maxKeptRatio: 1 };
    for (const [index, { values, step, matches }] of cases.entries()) {
      const collection = [`case-${index}`];
      for (const [id, value] of values.entries()) await driver.set(...collection, `r${id}`, { value });
      assert.strictEqual(await assertSameAsFullRead(driver, collection, [step]), matches);

      const filter = compileFilter([step], driver._childRange(collection[0]), name => name);
      if (!filter) continue;
      driver.db.exec(filter.createIndex(filter._conditions[0]));
      assert.strictEqual(await assertSameAsFullRead(driver, collection, [step]), matches);
    }
  });

  it('matches a full read for any data, operator and index', async function () {
    let state = 7;
    const random = () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
    const pick = list => list[Math.floor(random() * list.length)];

    const scalars = [
      0, -0, 1, 5, 5.5, 0.1, 0.3, 0.30000000000000004, -0.5, -0.0005, 1e-7, 5e-324, 1e21, -1e21, 2 ** 53, 2 ** 63,
      1.7976931348623157e308, 1700000000000.5, '', 'a', 'ab', 'a\0b', 'ñ', '5', 'true', '\ud800', '\uffff', '😀',
      "it's", 'q"q', 'b\\s', 'line\nbreak', 'x'.repeat(64), `${'x'.repeat(64)}a`, `${'x'.repeat(64)}b`, true, false, null,
    ];
    const names = ['a', 'b', 'a.b', 'x\\', '.', "q'q", 'q"q', '0', 'length', 'ñ', '😀'];
    const ids = [...names, '', 'u1', 'u1!', 'u1.a', 'u1\\.a', 'x.a', 'x\\.a'];
    const scalar = () => (random() < 0.3 ? (random() - 0.5) * 10 ** Math.floor(random() * 20 - 8) : pick(scalars));
    const value = (depth = 0) => {
      const kind = random();
      if (kind < 0.5 || depth > 3) return scalar();
      if (kind < 0.6) return [value(depth + 1), value(depth + 1)];
      if (kind < 0.605) return nested(1200);
      return Object.fromEntries(Array.from({ length: 4 }, () => [pick(names), value(depth + 1)]));
    };
    const leaves = (object, field = []) => Object.entries(object).flatMap(([name, item]) => (
      item !== null && typeof item === 'object' ? leaves(item, [...field, name]) : [[[...field, name], item]]
    ));
    const randomStep = stored => {
      const [field, current] = stored.length > 0 && random() < 0.8 ? pick(stored) : [[pick(names)], scalar()];
      const operator = pick(['=', '!=', '>', '>=', '<', '<=', 'in']);
      const expected = random() < 0.7 ? current : pick([scalar(), undefined, NaN, Infinity, {}]);
      return { type: 'where', field, operator, value: operator === 'in' ? [expected, scalar()] : expected };
    };
    // Names of old versions aside, "length" and indexes of an array cannot be written one by one.
    const write = async (driver, collection) => {
      for (let index = 0; index < 25; index++) {
        const target = [...collection, pick(ids)];
        while (random() < 0.3) target.push(pick(['a', 'b', 'a.b', 'ñ']));
        await driver.set(...target, value());
      }
    };

    let matched = 0;
    for (let round = 0; round < 120; round++) {
      const driver = open({ name: `random-${round}`, pragma: pick(['none', 'fast']) });
      driver._filterLimits = { ...SQLITE_CONFIG.filter, minRows: 1, sampleRows: pick([1, 4]), maxKeptRatio: 1 };
      const collection = pick([[], ['c'], ['c.x', 'd'], ["q'q", '\\']]);
      await write(driver, collection);
      // Old versions could leave the rows of a record and of its fields side by side.
      if (round % 3 === 0) {
        for (let index = 0; index < 8; index++) {
          driver.setStmt.run(driver._pathToKey([...collection, pick(ids), pick(names)]), JSON.stringify(value()));
        }
      }

      const records = Object.values(driver._getSync(collection)).filter(record => record !== null && typeof record === 'object');
      const stored = records.flatMap(record => leaves(record)).filter(([field]) => field.length < 9);
      const steps = Array.from({ length: 10 }, () => randomStep(stored));
      if (round % 2 === 0) {
        const range = collection.length === 0 ? ROOT_RANGE : driver._childRange(driver._pathToKey(collection));
        for (const step of steps.slice(0, 5)) {
          const filter = compileFilter([step], range, name => driver._escapeDots(name));
          if (filter) driver.db.exec(filter.createIndex(filter._conditions[0]));
        }
        await write(driver, collection);
        await driver.del(...collection, pick(ids));
      }

      for (let index = 0; index < 20; index++) {
        const chain = Array.from({ length: pick([1, 1, 2, 3]) }, () => pick(steps));
        matched += await assertSameAsFullRead(driver, collection, chain);
      }
      assert.strictEqual(await driver.checkIntegrity(), 'ok');
      await driver.disconnect();
    }
    assert.ok(matched > 500, `only ${matched} records matched`);
  });

  describe('autoIndex', function () {
    const byId = index => [where('id', '=', index)];
    const { afterScans, maxPerCollection } = SQLITE_CONFIG.index;

    it('is off by default and only takes a boolean', function () {
      assert.strictEqual(open().autoIndex, false);
      assert.throws(() => open({ autoIndex: 'yes' }), /autoIndex must be a boolean/);
    });

    it('indexes a field after enough searches, and keeps it up to date', async function () {
      const driver = open({ autoIndex: true });
      await seed(driver, INDEXED_RECORDS);
      await search(driver, afterScans - 1, byId);
      assert.strictEqual(listIndexes(driver.db).length, 0);
      await search(driver, 1, byId);
      assert.strictEqual(listIndexes(driver.db).length, 1);

      const plan = driver._planFilter(
        driver._childRange('users'),
        compileFilter(byId(7), driver._childRange('users'), name => name),
      );
      assert.match(plan, /INDEXED BY/);

      await driver.set('users', 'u7', 'id', 'renamed');
      await driver.del('users', 'u8');
      await driver.set('users', 'u9', { id: 7, bio: nested(1200) });
      for (const value of [7, 8, 9, 'renamed']) await assertSameAsFullRead(driver, ['users'], [where('id', '=', value)]);
      assert.strictEqual(await driver.checkIntegrity(), 'ok');
    });

    it('indexes the field that narrows the records the most', async function () {
      const driver = open({ autoIndex: true });
      await seed(driver, INDEXED_RECORDS);
      const steps = index => [where('active', '=', true), where('id', '=', index)];
      await search(driver, afterScans, steps);
      const filter = compileFilter(steps(0), driver._childRange('users'), name => name);
      assert.deepStrictEqual(listIndexes(driver.db), [filter._conditions[1].index]);
    });

    it('builds none for small collections, wide filters or without the option', async function () {
      const driver = open({ autoIndex: true });
      await seed(driver, SQLITE_CONFIG.filter.minRows);
      await search(driver, afterScans, byId);
      await seed(driver, INDEXED_RECORDS);
      await search(driver, afterScans, () => [where('score', '<', 3000)]);
      assert.deepStrictEqual(listIndexes(driver.db), []);

      const plain = open();
      await search(plain, afterScans * 2, byId);
      assert.deepStrictEqual(listIndexes(plain.db), []);
    });

    it('caps the indexes of a collection', async function () {
      const driver = open({ autoIndex: true });
      await seed(driver, INDEXED_RECORDS);
      for (const field of ['id', 'score', 'ratio', 'address.zip', 'missing']) {
        await search(driver, afterScans, () => [where(field, '=', 7)]);
      }
      assert.strictEqual(listIndexes(driver.db).length, maxPerCollection);
    });

    it('shares the indexes with other connections, until one without the option vacuums', async function () {
      const driver = open({ autoIndex: true });
      await seed(driver, INDEXED_RECORDS);
      await search(driver, afterScans, byId);

      const plain = open();
      await plain.set('users', 'u7', { id: 'from plain' });
      assert.strictEqual((await driver.query(['users'], [where('id', '=', 'from plain')]))[0].id, 'u7');

      await driver.vacuum();
      assert.strictEqual(listIndexes(driver.db).length, 1);
      await plain.vacuum();
      assert.strictEqual(listIndexes(driver.db).length, 0);
      assert.strictEqual((await driver.query(['users'], [where('id', '=', 'from plain')]))[0].id, 'u7');
    });
  });
});
