import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeepBase, evaluateQuery } from '../../core/src/index.js';
import { SqliteDriver } from '../../driver-sqlite/src/SqliteDriver.js';
import { BloodDriver } from '../src/BloodDriver.js';
import { createRandom } from './random.js';

const testDataPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'test-data-differential');
const SEEDS = 60;
const STEPS = 250;
const QUERY_SEEDS = 300;

const NAMES = ['a', 'b', 'c', 'a.b', 'a!', '', '0', '1', '2', 'length', 'ñ', '🩸', 'a\\b', 'z/9', '10'];
const SCALARS = [
  null, true, false, 0, 1, -1, 63, 64, 127, 128, -300, 1.5, -0.25, 1e21, 5e-324, 2 ** 53, -(2 ** 53),
  '', 'x', 'ñandú', '🩸🩸', 'a "quoted"\n\t\\ value', '\ud800', 'y'.repeat(200),
];

function randomValue(random, depth = 0) {
  const kind = random(depth > 2 ? 4 : 7);
  if (kind < 4) return SCALARS[random(SCALARS.length)];
  if (kind === 4) return Array.from({ length: random(4) }, () => randomValue(random, depth + 1));
  const object = {};
  for (let i = random(4); i > 0; i--) object[NAMES[random(NAMES.length)]] = randomValue(random, depth + 1);
  return object;
}

function randomPath(random, min) {
  // A few names over a few levels, so writes often land above and below each other.
  const path = Array.from({ length: min + random(3) }, () => NAMES[random(random(2) ? 3 : NAMES.length)]);
  // SqliteDriver cannot tell a top-level "" from the root.
  if (path[0] === '') path[0] = 'a';
  return path;
}

function snapshot(value) {
  return value === undefined ? 'undefined' : JSON.stringify(value);
}

// SqliteDriver moves a record to the end when it gains a field; test-order.js covers order.
function sortFields(value) {
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map(sortFields);
  return Object.fromEntries(Object.keys(value).sort().map(name => [name, sortFields(value[name])]));
}

async function outcome(operation) {
  try {
    return snapshot(sortFields(await operation()));
  } catch (error) {
    return `throws ${error.constructor.name}`;
  }
}

function randomOperation(random) {
  const target = randomPath(random, 1);
  const value = randomValue(random);
  switch (random(11)) {
    case 0: case 1: case 2: case 3: return ['set', ...target, value];
    case 4: return ['del', ...target];
    case 5: return ['inc', ...target, 1 + random(5)];
    case 6: return ['upd', ...target, current => (current === null ? value : [current])];
    case 7: return random(12) === 0 ? ['set', { [target[0]]: value }] : ['get', ...target];
    case 8: return ['len', ...target];
    default: return ['get', ...target];
  }
}

describe('BloodDriver matches SqliteDriver', function () {
  this.timeout(60000);

  afterEach(function () {
    fs.rmSync(testDataPath, { recursive: true, force: true });
  });

  it('after any sequence of operations, across reopenings', async function () {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const random = createRandom(seed);
      const options = { name: `seed-${seed}`, path: testDataPath };
      const blood = new DeepBase(new BloodDriver({ ...options, durability: 'fast' }));
      const sqlite = new DeepBase(new SqliteDriver({ ...options, pragma: 'fast' }));

      for (let step = 0; step < STEPS; step++) {
        const [method, ...args] = randomOperation(random);
        const label = `seed ${seed}, step ${step}: ${method}(${args.map(snapshot).join(', ')})`;
        assert.strictEqual(
          await outcome(() => blood[method](...args)),
          await outcome(() => sqlite[method](...args)),
          label,
        );
        assert.strictEqual(await outcome(() => blood.get()), await outcome(() => sqlite.get()), `${label}, then get()`);
        if (random(60) === 0) await blood.disconnect();
      }
      await blood.disconnect();
      await sqlite.disconnect();
    }
  });

  it('for any query, over records stored whole, by field or inside one value', async function () {
    const FIELDS = ['a', 'b', 'c', 'n', 'ñ', ''];
    const FIELD_VALUES = [...SCALARS, 2, 3, 4, 5, 'a', 'b', '\uffff', [], [1], {}, { a: 1 }];
    const OPERATORS = ['=', '==', '!=', '<>', '>', '>=', '<', '<=', 'in'];
    let answeredNatively = 0;
    let total = 0;

    for (let seed = 1; seed <= QUERY_SEEDS; seed++) {
      const random = createRandom(seed);
      const pick = list => list[random(list.length)];
      // Most collections keep one type per field, as real ones do, so that orderBy() can run natively.
      const typed = random(4) > 0;
      const fieldValue = field => {
        if (!typed) return pick(FIELD_VALUES);
        if (random(6) === 0) return null;
        return field === 'a' || field === 'n' ? pick([0, 1, 2, 2.5, -7, 63, 64, 1e21]) : pick(['', 'a', 'b', 'ñ', '🩸', '\uffff', '\ud800']);
      };
      const fieldPath = () => (random(4) === 0 ? ['nested', pick(FIELDS.slice(0, 5))] : [pick(FIELDS.slice(0, 5))]);

      const collection = {};
      for (let i = random(random(4) ? 60 : 500); i > 0; i--) {
        const record = {};
        for (const field of FIELDS) if (random(5)) record[field] = fieldValue(field);
        if (random(3)) record.nested = { a: fieldValue('a'), c: fieldValue('c') };
        collection[`${pick(NAMES)}${random(1000)}`] = random(20) ? record : pick(FIELD_VALUES);
      }

      const driver = new BloodDriver({ name: `query-${seed}`, path: testDataPath, durability: 'fast' });
      const layout = random(3);
      if (layout === 0) await driver.set('records', collection);
      if (layout === 1) for (const [id, record] of Object.entries(collection)) await driver.set('records', id, record);
      if (layout === 2) await driver.set({ records: collection, other: { x: 1 } });
      if (random(2)) await driver.disconnect();
      if (layout === 1 && random(2)) {
        await driver.set('records', 'late', { a: 1, b: 'late' });
        await driver.set('records', 'late', 'n', 5);
      }

      const runNative = driver._queryNative;
      driver._queryNative = (...args) => {
        const records = runNative.apply(driver, args);
        if (records !== null) answeredNatively += 1;
        return records;
      };

      const stored = await driver.get('records');
      for (let round = 0; round < 25; round++) {
        const steps = Array.from({ length: random(5) }, () => {
          switch (random(7)) {
            case 0: case 1: {
              const operator = pick(OPERATORS);
              const field = fieldPath();
              const expected = () => (random(8) ? fieldValue(field.at(-1)) : pick([undefined, NaN, Infinity, -0, {}]));
              return { type: 'where', field, operator, value: operator === 'in' ? [expected(), expected()] : expected() };
            }
            case 2: case 3: return { type: 'orderBy', field: fieldPath(), direction: pick(['asc', 'desc']) };
            case 4: return { type: 'skip', count: random(10) };
            case 5: return { type: 'take', count: random(20) };
            default: return { type: 'select', fields: [fieldPath(), fieldPath()] };
          }
        });
        assert.strictEqual(
          snapshot(await driver.query(['records'], steps)),
          snapshot(evaluateQuery(stored, steps)),
          `seed ${seed}, layout ${layout}, steps ${JSON.stringify(steps)}`,
        );
        total += 1;
      }
      await driver.disconnect();
    }
    assert.ok(answeredNatively > total * 0.6, `only ${answeredNatively} of ${total} queries ran in the engine`);
  });
});
