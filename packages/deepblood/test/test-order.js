import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeepBase } from '../../core/src/index.js';
import { JsonDriver } from '../../driver-json/src/index.js';
import { BloodDriver } from '../src/BloodDriver.js';
import { createRandom } from './random.js';

const testDataPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'test-data-order');
const SEEDS = 150;
const STEPS = 200;

// Numeric names are left out: JavaScript objects list them first, whatever their age.
const NAMES = ['b', 'a', 'd', 'c', 'e'];
const isObject = value => typeof value === 'object' && value !== null;

/** A plain object with the driver's rule that removing the last field removes the object. */
class Model {
  root = {};

  get(path) {
    return path.reduce((value, name) => (isObject(value) ? value[name] : undefined), this.root);
  }

  set(path, value) {
    let node = this.root;
    for (const name of path.slice(0, -1)) {
      if (!isObject(node[name])) node[name] = {};
      node = node[name];
    }
    node[path.at(-1)] = structuredClone(value);
  }

  del(path) {
    const parent = path.length > 1 ? this.get(path.slice(0, -1)) : this.root;
    if (!isObject(parent) || !Object.hasOwn(parent, path.at(-1))) return;
    delete parent[path.at(-1)];
    if (path.length > 1 && Object.keys(parent).length === 0) this.del(path.slice(0, -1));
  }

  boundary(path, index) {
    const value = path.length > 0 ? this.get(path) : this.root;
    return isObject(value) ? Object.keys(value).at(index) : undefined;
  }
}

function randomRecord(random, depth = 0) {
  if (depth > 0 && random(3)) return random(100);
  const record = {};
  for (let i = random(4); i > 0; i--) record[NAMES[random(NAMES.length)]] = randomRecord(random, depth + 1);
  return record;
}

describe('BloodDriver insertion order', function () {
  this.timeout(60000);

  afterEach(function () {
    fs.rmSync(testDataPath, { recursive: true, force: true });
  });

  const edits = {
    'adding a field': db => db.set('users', 'beto', 'city', 'Rosario'),
    'adding a field twice': async db => {
      await db.set('users', 'beto', 'city', 'Rosario');
      await db.set('users', 'beto', 'zip', 2000);
    },
    'adding a nested field': db => db.set('users', 'beto', 'address', 'city', 'Rosario'),
    'replacing a record edited by field': async db => {
      await db.set('users', 'beto', 'city', 'Rosario');
      await db.set('users', 'beto', { age: 31 });
    },
    'removing its oldest field': async db => {
      await db.set('users', 'beto', 'city', 'Rosario');
      await db.del('users', 'beto', 'age');
    },
    'updating a field': db => db.inc('users', 'beto', 'age', 1),
  };
  for (const [name, edit] of Object.entries(edits)) {
    it(`keeps the place of a record after ${name}, like JsonDriver`, async function () {
      const seen = [];
      for (const Driver of [JsonDriver, BloodDriver]) {
        const db = new DeepBase(new Driver({ name: name.replaceAll(' ', '-'), path: testDataPath }));
        await db.set('users', 'beto', { age: 30, active: true });
        await db.set('users', 'ana', { age: 25 });
        await db.set('users', 'caro', { age: 40 });
        await edit(db);
        const report = async () => ({
          stored: JSON.stringify(await db.get()),
          first: await db.first('users'),
          last: await db.last('users'),
        });
        const before = await report();
        assert.deepStrictEqual([before.first, before.last], ['beto', 'caro']);
        await db.disconnect();
        assert.deepStrictEqual(await report(), before, 'after reopening');
        seen.push({ ...before, taken: [await db.pop('users'), await db.shift('users')] });
        await db.disconnect();
      }
      assert.deepStrictEqual(seen[1], seen[0]);
    });
  }

  it('matches a JavaScript object after any sequence of edits', async function () {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const random = createRandom(seed);
      const driver = new BloodDriver({ name: `seed-${seed}`, path: testDataPath, durability: 'fast' });
      const model = new Model();
      for (let step = 0; step < STEPS; step++) {
        const target = Array.from({ length: 1 + random(4) }, () => NAMES[random(NAMES.length)]);
        const roll = random(12);
        if (roll < 5) {
          const value = random(2) ? random(100) : randomRecord(random);
          await driver.set(...target, value);
          model.set(target, value);
        } else if (roll < 9) {
          await driver.del(...target);
          model.del(target);
        } else if (roll === 9) {
          await driver.checkpoint();
        } else if (roll === 10 && random(4) === 0) {
          await driver.disconnect();
        }

        const label = `seed ${seed}, step ${step}, roll ${roll}, ${target.join('.')}`;
        assert.strictEqual(JSON.stringify(await driver.get()), JSON.stringify(model.root), label);
        for (let depth = 0; depth < target.length; depth++) {
          const parent = target.slice(0, depth);
          assert.strictEqual(await driver.first(...parent), model.boundary(parent, 0), `${label}: first(${parent})`);
          assert.strictEqual(await driver.last(...parent), model.boundary(parent, -1), `${label}: last(${parent})`);
        }
      }
      await driver.disconnect();
    }
  });
});
