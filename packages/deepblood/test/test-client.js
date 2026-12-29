import assert from 'node:assert';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeepBase } from '../../core/src/index.js';
import DefaultExport, { BloodDriver, DeepBlood } from '../src/index.js';

const testDataPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'test-data-client');

describe('DeepBlood', function () {
  afterEach(function () {
    fs.rmSync(testDataPath, { recursive: true, force: true });
  });

  it('stores, queries and reopens a database with nothing else to set up', async function () {
    const db = new DeepBlood({ path: testDataPath, name: 'app' });
    await db.set('users', 'ana', { age: 25 });
    await db.set('users', 'beto', { age: 17 });
    assert.deepStrictEqual(
      await db.query('users').where('age', '>', 18).toArray(),
      [{ id: 'ana', value: { age: 25 } }],
    );
    await db.disconnect();
    assert.deepStrictEqual(fs.readdirSync(testDataPath), ['app.dblood']);

    const again = new DeepBlood({ path: testDataPath, name: 'app' });
    assert.strictEqual(await again.get('users', 'ana', 'age'), 25);
    await again.disconnect();
  });

  it('passes storage options to the driver and the rest to DeepBase', async function () {
    const schema = { entities: { users: { path: ['users', ':id'], additionalFields: false, fields: { age: { type: 'number' } } } } };
    const db = new DeepBlood({ path: testDataPath, durability: 'safe', nidLength: 4 }, { schema, timeout: 5000 });
    assert.strictEqual(db.getDriver(0).durability, 'safe');
    assert.strictEqual(db.opts.timeout, 5000);
    const [, id] = await db.add('users', { age: 30 });
    assert.strictEqual(id.length, 4);
    await assert.rejects(db.set('users', id, 'age', 'thirty'), { name: 'DeepBaseSchemaError' });
    await db.disconnect();
  });

  it('is a DeepBase whose driver can be combined with others', async function () {
    const source = new DeepBlood({ path: testDataPath, name: 'source' });
    assert.ok(source instanceof DeepBase);
    await source.set('key', { a: 1 });

    const both = new DeepBase([source.getDriver(0), new BloodDriver({ path: testDataPath, name: 'target' })]);
    await both.connect();
    await both.migrate(0, 1);
    assert.deepStrictEqual(await both.getDriver(1).get(), { key: { a: 1 } });
    await both.disconnect();
  });

  it('requires an absolute path', function () {
    assert.throws(() => new DeepBlood({ path: './data' }), /absolute "path"/);
    assert.throws(() => new DeepBlood(), /absolute "path"/);
  });

  it('exports the same classes to import and require', function () {
    const required = createRequire(import.meta.url)('../src/index.cjs');
    assert.strictEqual(DefaultExport, DeepBlood);
    assert.strictEqual(required, DeepBlood);
    assert.strictEqual(required.DeepBlood, DeepBlood);
    assert.strictEqual(required.BloodDriver, BloodDriver);
  });
});
