import assert from 'assert';
import { createRequire } from 'module';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { DeepBase, DeepBaseDriver, DeepBaseSchemaError } from '../src/index.js';
import { resolvePath } from '../src/path.js';

const require = createRequire(import.meta.url);

describe('Operation timeouts', function() {
  it('releases timers on success and rejection', async function() {
    const driver = new MockDriver();
    const db = new DeepBase(driver, { timeout: 1000 });
    const timers = () => process.getActiveResourcesInfo().filter(type => type === 'Timeout').length;
    await db.connect();
    const before = timers();
    await db.set('key', 'value');
    await db.get('key');
    driver.get = async () => { throw new Error('read failed'); };
    await assert.rejects(db.get('key'), /read failed/);
    assert.strictEqual(timers(), before);
  });
});

describe('resolvePath', function() {
  it('resolves a path from the application module instead of process.cwd()', function() {
    const expected = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
    assert.strictEqual(resolvePath(import.meta.url, './data'), expected);
    assert.ok(path.isAbsolute(resolvePath(import.meta.url, './data')));

    const commonjs = require('../src/path.cjs');
    assert.strictEqual(commonjs.resolvePath(import.meta.url, './data'), expected);
  });

  it('rejects a missing module URL or path', function() {
    assert.throws(() => resolvePath(undefined, './data'), /moduleUrl must be a file URL/);
    assert.throws(() => resolvePath(import.meta.url, ''), /path must be a non-empty string/);
  });
});

// Mock driver for testing
class MockDriver extends DeepBaseDriver {
  constructor({name, ...opts} = {}) {
    super(opts);
    this.data = {};
    this.connected = false;
    this.name = name || 'mock';
  }

  async connect() {
    this.connected = true;
    await super.connect(); // Set _connected flag
  }

  async disconnect() {
    this.connected = false;
    this._connected = false;
  }

  async get(...args) {
    if (!this.connected) throw new Error('Not connected');
    if (args.length === 0) return { ...this.data };
    
    let current = this.data;
    for (const key of args) {
      if (!current || typeof current !== 'object') return null;
      current = current[key];
    }
    return current === undefined ? null : current;
  }

  async set(...args) {
    if (!this.connected) throw new Error('Not connected');
    if (args.length < 2) {
      this.data = args[0] || {};
      return [];
    }
    
    const keys = args.slice(0, -1);
    const value = args[args.length - 1];
    
    let current = this.data;
    for (let i = 0; i < keys.length - 1; i++) {
      if (!current[keys[i]]) current[keys[i]] = {};
      current = current[keys[i]];
    }
    current[keys[keys.length - 1]] = value;
    return keys;
  }

  async del(...keys) {
    if (!this.connected) throw new Error('Not connected');
    if (keys.length === 0) {
      this.data = {};
      return;
    }
    
    const key = keys.pop();
    let current = this.data;
    for (const k of keys) {
      if (!current[k]) return;
      current = current[k];
    }
    delete current[key];
  }

  async inc(...args) {
    const i = args.pop();
    const current = await this.get(...args) || 0;
    return this.set(...args, current + i);
  }

  async dec(...args) {
    const i = args.pop();
    return this.inc(...args, -i);
  }

  async add(...keys) {
    const value = keys.pop();
    const id = Math.random().toString(36).substr(2, 10);
    await this.set(...keys, id, value);
    return [...keys, id];
  }

  async upd(...args) {
    const func = args.pop();
    return this.set(...args, func(await this.get(...args)));
  }
}

class SyncMockDriver extends MockDriver {
  getSync(...args) {
    if (args.length === 0) return { ...this.data };
    let current = this.data;
    for (const key of args) {
      if (!current || typeof current !== 'object') return null;
      current = current[key];
    }
    return current === undefined ? null : current;
  }
}

const relationalSchema = {
  entities: {
    users: {
      path: ['users', ':id'],
      additionalFields: false,
      fields: {
        name: { type: 'string', required: true },
        email: { type: ['string', 'null'] },
        profile: {
          type: 'object',
          properties: {
            active: { type: 'boolean', required: true },
          },
        },
        tags: { type: 'array', items: { type: 'string' } },
      },
    },
    posts: {
      path: ['posts', ':id'],
      additionalFields: true,
      fields: {
        title: { type: 'string', required: true },
        authorId: { type: 'string', required: true, ref: 'users' },
      },
    },
  },
};

describe('DeepBase Core', function() {
  describe('Constructor', function() {
    it('should accept single driver', function() {
      const driver = new MockDriver();
      const db = new DeepBase(driver);
      
      assert.strictEqual(db.drivers.length, 1);
      assert.strictEqual(db.drivers[0], driver);
    });

    it('should accept array of drivers', function() {
      const driver1 = new MockDriver({ name: 'd1' });
      const driver2 = new MockDriver({ name: 'd2' });
      const db = new DeepBase([driver1, driver2]);
      
      assert.strictEqual(db.drivers.length, 2);
      assert.strictEqual(db.drivers[0], driver1);
      assert.strictEqual(db.drivers[1], driver2);
    });

    it('should require path when a plain object creates the JSON driver', async function() {
      const defaultDb = new DeepBase();
      await assert.rejects(
        defaultDb._initializeDrivers(),
        /requires an absolute "path" option/,
      );

      const db = new DeepBase({ name: 'test-db' });
      await assert.rejects(
        db._initializeDrivers(),
        /requires an absolute "path" option/,
      );

      const relativeDb = new DeepBase({ name: 'test-db', path: './data' });
      await assert.rejects(
        relativeDb._initializeDrivers(),
        /requires an absolute "path" option/,
      );
    });

    it('should set default options', function() {
      const db = new DeepBase(new MockDriver());
      
      assert.strictEqual(db.opts.writeAll, true);
      assert.strictEqual(db.opts.readFirst, true);
      assert.strictEqual(db.opts.failOnPrimaryError, true);
    });

    it('should override default options', function() {
      const db = new DeepBase(new MockDriver(), {
        writeAll: false,
        readFirst: false,
        failOnPrimaryError: false
      });
      
      assert.strictEqual(db.opts.writeAll, false);
      assert.strictEqual(db.opts.readFirst, false);
      assert.strictEqual(db.opts.failOnPrimaryError, false);
    });

    it('should export schema errors from ESM and CommonJS', function() {
      const commonjs = require('../src/index.cjs');
      assert.strictEqual(commonjs.DeepBaseSchemaError, DeepBaseSchemaError);
      assert.strictEqual(commonjs.DeepBase, DeepBase);
    });
  });

  describe('Optional Schema', function() {
    it('should reject invalid schema definitions before connecting', function() {
      assert.throws(
        () => new DeepBase(new MockDriver(), {
          schema: {
            entities: {
              users: { path: ['users', ':id'], fields: {}, additionalFields: 'no' },
            },
          },
        }),
        (error) => error instanceof DeepBaseSchemaError && error.code === 'INVALID_SCHEMA',
      );

      assert.throws(
        () => new DeepBase(new MockDriver(), {
          schema: {
            entities: {
              posts: {
                path: ['posts', ':id'],
                additionalFields: false,
                fields: { userId: { type: 'string', ref: 'missing' } },
              },
            },
          },
        }),
        /targets unknown entity missing/,
      );
    });

    it('should add no read or validation cost without a schema', async function() {
      const driver = new MockDriver();
      let reads = 0;
      const get = driver.get.bind(driver);
      driver.get = async (...args) => {
        reads++;
        return get(...args);
      };
      const db = new DeepBase(driver);

      await db.set('free', 'shape', { anything: true });
      assert.strictEqual(reads, 0);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(db, '_schemaMutationQueue'), false);
    });

    it('should validate types, required fields, nested objects, arrays and additional fields', async function() {
      const driver = new MockDriver();
      const db = new DeepBase(driver, { schema: relationalSchema });

      await db.set('users', 'u1', {
        name: 'Alice',
        email: null,
        profile: { active: true },
        tags: ['admin'],
      });

      await assert.rejects(
        db.set('users', 'u2', { profile: { active: true } }),
        (error) => error instanceof DeepBaseSchemaError
          && error.issues.some((item) => item.code === 'REQUIRED_FIELD'),
      );
      await assert.rejects(
        db.set('users', 'u2', { name: 'Bob', profile: { active: 'yes' } }),
        (error) => error.issues.some((item) => item.code === 'TYPE_MISMATCH'),
      );
      await assert.rejects(
        db.set('users', 'u2', { name: 'Bob', unknown: true }),
        (error) => error.issues.some((item) => item.code === 'UNKNOWN_FIELD'),
      );
      await assert.rejects(
        db.set('users', 'u2', { name: 'Bob', tags: ['ok', 2] }),
        (error) => error.issues.some((item) => item.code === 'TYPE_MISMATCH'),
      );
      await assert.rejects(
        db.set('users', 'u2', { name: 'Bob', email: 42 }),
        (error) => error.issues.some((item) => item.code === 'TYPE_MISMATCH'),
      );

      assert.strictEqual(await db.get('users', 'u2'), null);
      await db.set('posts', 'p1', { title: 'Open shape', authorId: 'u1', extra: 1 });
      assert.strictEqual((await db.get('posts', 'p1')).extra, 1);
    });

    it('should enforce references and restrictive deletes against proposed state', async function() {
      const driver = new MockDriver();
      const db = new DeepBase(driver, { schema: relationalSchema });

      await assert.rejects(
        db.set('posts', 'p1', { title: 'Broken', authorId: 'missing' }),
        (error) => error.issues.some((item) => item.code === 'MISSING_REFERENCE'),
      );
      assert.strictEqual(await db.get('posts', 'p1'), null);

      await db.set({
        users: { u1: { name: 'Alice' } },
        posts: { p1: { title: 'Together', authorId: 'u1' } },
      });
      await assert.rejects(
        db.del('users', 'u1'),
        (error) => error.issues.some((item) => item.code === 'DELETE_RESTRICTED'),
      );
      assert.strictEqual((await db.get('users', 'u1')).name, 'Alice');

      await db.set({ users: {}, posts: {} });
      assert.deepStrictEqual(await db.get(), { users: {}, posts: {} });
    });

    it('should audit historical data without mutating it or blocking unrelated writes', async function() {
      const driver = new MockDriver();
      await driver.connect();
      await driver.set('users', 'legacy', { name: 42 });
      const db = new DeepBase(driver, { schema: relationalSchema });

      const before = JSON.parse(JSON.stringify(driver.data));
      const audit = await db.validateSchema();
      assert.strictEqual(audit.valid, false);
      assert.ok(audit.errors.some((item) => item.code === 'TYPE_MISMATCH'));
      assert.deepStrictEqual(driver.data, before);

      await db.set('users', 'fresh', { name: 'Valid' });
      await db.set('settings', 'theme', 'dark');
      assert.strictEqual(await db.get('settings', 'theme'), 'dark');
      assert.deepStrictEqual(await db.get('users', 'legacy'), { name: 42 });
    });

    it('should validate add, upd, inc, dec, pop and shift while invoking upd once', async function() {
      const schema = {
        entities: {
          counters: {
            path: ['counters', ':id'],
            additionalFields: false,
            fields: { value: { type: 'number', required: true } },
          },
          jobs: {
            path: ['jobs', ':id'],
            additionalFields: false,
            fields: { title: { type: 'string', required: true } },
          },
        },
      };
      const driver = new MockDriver();
      const db = new DeepBase(driver, { schema });

      const job1 = await db.add('jobs', { title: 'first' });
      const job2 = await db.add('jobs', { title: 'second' });
      assert.strictEqual((await db.get(...job1)).title, 'first');

      let calls = 0;
      await db.upd(...job1, (job) => {
        calls++;
        return { title: job.title.toUpperCase() };
      });
      assert.strictEqual(calls, 1);
      await assert.rejects(db.upd(...job1, () => ({ title: 1 })), DeepBaseSchemaError);
      assert.deepStrictEqual(await db.get(...job1), { title: 'FIRST' });
      await assert.rejects(db.upd(...job1, (job) => {
        job.title = 1;
        return job;
      }), DeepBaseSchemaError);
      assert.deepStrictEqual(await db.get(...job1), { title: 'FIRST' });

      await db.set('counters', 'main', { value: 1 });
      await db.inc('counters', 'main', 'value', 2);
      await db.dec('counters', 'main', 'value', 1);
      assert.strictEqual(await db.get('counters', 'main', 'value'), 2);

      assert.deepStrictEqual(await db.shift('jobs'), { title: 'FIRST' });
      assert.deepStrictEqual(await db.pop('jobs'), { title: 'second' });
      assert.strictEqual(await db.get(...job2), null);
    });

    it('should support nullable and self-referential relationships', async function() {
      const schema = {
        entities: {
          nodes: {
            path: ['nodes', ':id'],
            additionalFields: false,
            fields: {
              label: { type: 'string', required: true },
              parentId: { type: ['string', 'null'], required: true, ref: 'nodes' },
            },
          },
        },
      };
      const db = new DeepBase(new MockDriver(), { schema });
      await db.set({
        nodes: {
          root: { label: 'Root', parentId: null },
          child: { label: 'Child', parentId: 'root' },
          loop: { label: 'Loop', parentId: 'loop' },
        },
      });

      await assert.rejects(db.del('nodes', 'root'), (error) =>
        error.issues.some((item) => item.code === 'DELETE_RESTRICTED'));
      await db.del('nodes', 'loop');
      assert.strictEqual(await db.get('nodes', 'loop'), null);
    });

    it('should serialize schema mutations within one DeepBase instance', async function() {
      const schema = {
        entities: {
          counters: {
            path: ['counters', ':id'],
            additionalFields: false,
            fields: { value: { type: 'number', required: true } },
          },
        },
      };
      const db = new DeepBase(new MockDriver(), { schema });
      await db.set('counters', 'main', { value: 0 });

      await Promise.all([
        db.inc('counters', 'main', 'value', 1),
        db.inc('counters', 'main', 'value', 1),
      ]);
      assert.strictEqual(await db.get('counters', 'main', 'value'), 2);
    });

    it('should describe declared schemas and generate deterministic Mermaid', async function() {
      const db = new DeepBase(new MockDriver(), { schema: relationalSchema });
      await db.set({
        users: { u1: { name: 'Alice' } },
        posts: { p1: { title: 'Post', authorId: 'u1' } },
      });

      const description = await db.describeSchema();
      assert.strictEqual(description.source, 'declared');
      assert.strictEqual(description.entities.find((entity) => entity.name === 'users').records, 1);
      assert.deepStrictEqual(description.relations, [{
        from: { entity: 'posts', field: 'authorId' },
        to: { entity: 'users', parameter: 'id' },
        candidate: false,
      }]);
      const diagram = await db.schemaDiagram();
      assert.match(diagram, /^erDiagram\n/);
      assert.match(diagram, /users \|\|--o\{ posts : authorId/);
      assert.strictEqual(diagram, await db.schemaDiagram());
    });

    it('should infer editable schemas, warnings and candidate relationships', async function() {
      const db = new DeepBase(new MockDriver());
      await db.set({
        users: {
          u1: { name: 'Alice', age: 30 },
          u2: { name: 'Bob', tags: [] },
        },
        posts: {
          p1: { title: 'One', userId: 'u1' },
          p2: { title: 'Two', userId: 'u2' },
        },
        empty: {},
        mixed: { record: { value: true }, scalar: 1 },
      });

      const description = await db.describeSchema();
      assert.strictEqual(description.source, 'inferred');
      assert.strictEqual(description.schema.entities.users.fields.name.required, true);
      assert.strictEqual(description.schema.entities.users.fields.age.required, undefined);
      assert.strictEqual(description.schema.entities.users.fields.userId?.ref, undefined);
      assert.strictEqual(
        description.entities.find((entity) => entity.name === 'users').fields.find((field) => field.path[0] === 'age').coverage,
        0.5,
      );
      assert.deepStrictEqual(description.relations, [{
        from: { entity: 'posts', field: 'userId' },
        to: { entity: 'users', parameter: 'id' },
        candidate: true,
      }]);
      assert.ok(description.warnings.some((item) => item.code === 'EMPTY_OBJECT'));
      assert.ok(description.warnings.some((item) => item.code === 'HETEROGENEOUS_OBJECT'));
      assert.match(await db.schemaDiagram(), /userId_candidate/);
      assert.doesNotThrow(() => new DeepBase(new MockDriver(), { schema: description.schema }));
    });

    it('should report ambiguous inferred relationships without declaring them', async function() {
      const db = new DeepBase(new MockDriver());
      await db.set({
        users: { shared: { name: 'Alice' } },
        accounts: { shared: { name: 'Primary' } },
        posts: { p1: { ownerId: 'shared' } },
      });

      const description = await db.describeSchema();
      assert.deepStrictEqual(description.relations, []);
      assert.ok(description.warnings.some((item) => item.code === 'AMBIGUOUS_RELATION'));
    });

    it('should require a declared schema for full validation', async function() {
      const db = new DeepBase(new MockDriver());
      await assert.rejects(db.validateSchema(), /requires a declared schema/);
    });

    it('should enforce the same schema through the bundled JSON driver', async function() {
      const directory = await mkdtemp(path.join(tmpdir(), 'deepbase-schema-'));
      const { JsonDriver } = await import('deepbase-json');
      const driver = new JsonDriver({ path: directory, name: 'integration' });
      const db = new DeepBase(driver, { schema: relationalSchema });

      try {
        await db.set('users', 'u1', { name: 'Alice' });
        await db.set('posts', 'p1', { title: 'Stored', authorId: 'u1' });
        assert.deepStrictEqual(await db.validateSchema(), { valid: true, errors: [] });
        await assert.rejects(db.del('users', 'u1'), DeepBaseSchemaError);
      } finally {
        await db.dispose({ clearMemory: true, releaseInstance: true });
        await rm(directory, { recursive: true });
      }
    });

    it('should escape names in Mermaid output', async function() {
      const schema = {
        entities: {
          'user-data': {
            path: ['user data', ':record_id'],
            additionalFields: false,
            fields: { 'display name': { type: 'string', required: true } },
          },
        },
      };
      const db = new DeepBase(new MockDriver(), { schema });
      await db.set('user data', 'one', { 'display name': 'Alice' });
      const diagram = await db.schemaDiagram();
      assert.match(diagram, /user_data/);
      assert.match(diagram, /record_id PK/);
      assert.match(diagram, /display_name/);
    });
  });

  describe('Connect/Disconnect', function() {
    it('should connect all drivers', async function() {
      const driver1 = new MockDriver({ name: 'd1' });
      const driver2 = new MockDriver({ name: 'd2' });
      const db = new DeepBase([driver1, driver2]);
      
      const result = await db.connect();
      
      assert.strictEqual(result.connected, 2);
      assert.strictEqual(result.total, 2);
      assert.ok(driver1.connected);
      assert.ok(driver2.connected);
    });

    it('should disconnect all drivers', async function() {
      const driver1 = new MockDriver({ name: 'd1' });
      const driver2 = new MockDriver({ name: 'd2' });
      const db = new DeepBase([driver1, driver2]);
      
      await db.connect();
      await db.disconnect();
      
      assert.ok(!driver1.connected);
      assert.ok(!driver2.connected);
    });
  });

  describe('Single Driver Operations', function() {
    let db;

    beforeEach(async function() {
      db = new DeepBase(new MockDriver());
      await db.connect();
    });

    it('should set and get values', async function() {
      await db.set('key', 'value');
      const result = await db.get('key');
      assert.strictEqual(result, 'value');
    });

    it('should delete values', async function() {
      await db.set('key', 'value');
      await db.del('key');
      const result = await db.get('key');
      assert.strictEqual(result, null);
    });

    it('should increment values', async function() {
      await db.set('counter', 10);
      await db.inc('counter', 5);
      const result = await db.get('counter');
      assert.strictEqual(result, 15);
    });

    it('should add items', async function() {
      const path = await db.add('items', { value: 'test' });
      assert.strictEqual(path.length, 2);
      assert.strictEqual(path[0], 'items');
    });
  });

  describe('getSync', function() {
    it('throws when driver does not implement getSync', async function() {
      const db = new DeepBase(new MockDriver());
      await db.connect();
      await db.set('key', 'value');
      assert.throws(() => db.getSync('key'), /getSync\(\) is not implemented/);
    });

    it('getSync lazy-connects when using JsonDriver (no connect needed)', async function() {
      const directory = await mkdtemp(path.join(tmpdir(), 'deepbase-getsync-'));
      const { JsonDriver } = await import('deepbase-json');
      const driver = new JsonDriver({ name: 'getSync-lazy-db', path: directory });
      const db = new DeepBase(driver);

      try {
        assert.strictEqual(db.getSync('key'), null);
        assert.ok(driver._connected);
      } finally {
        await db.dispose({ clearMemory: true, releaseInstance: true });
        await rm(directory, { recursive: true });
      }
    });

    it('returns value when using JsonDriver (sync-capable)', async function() {
      const directory = await mkdtemp(path.join(tmpdir(), 'deepbase-getsync-'));
      const { JsonDriver } = await import('deepbase-json');
      const driver = new JsonDriver({ name: 'getSync-json-test', path: directory });
      const db = new DeepBase(driver);

      try {
        await db.connect();
        await db.set('key', 'value');
        assert.strictEqual(db.getSync('key'), 'value');
        await db.set('nested', 'a', 1);
        assert.strictEqual(db.getSync('nested', 'a'), 1);
      } finally {
        await db.dispose({ clearMemory: true, releaseInstance: true });
        await rm(directory, { recursive: true });
      }
    });
  });

  describe('Instance Plugins', function() {
    it('runs middleware in registration order and transforms a write once before fan-out', async function() {
      const events = [];
      let transforms = 0;
      const first = {
        name: 'first',
        async execute(context, next) {
          events.push(`first:before:${context.operation}`);
          const result = await next();
          events.push(`first:after:${context.operation}`);
          return result;
        },
      };
      const second = {
        name: 'second',
        async execute(context, next) {
          events.push(`second:before:${context.operation}`);
          let override;
          if (context.operation === 'set') {
            transforms++;
            override = { args: [...context.args.slice(0, -1), `${context.args.at(-1)}!`] };
          }
          const result = await next(override);
          events.push(`second:after:${context.operation}`);
          return result;
        },
      };
      const primary = new MockDriver({ name: 'primary' });
      const secondary = new MockDriver({ name: 'secondary' });
      const db = new DeepBase([primary, secondary]).use(first).use(second);

      await db.set('message', 'hello');

      assert.strictEqual(transforms, 1);
      assert.strictEqual(primary.data.message, 'hello!');
      assert.strictEqual(secondary.data.message, 'hello!');
      assert.deepStrictEqual(events, [
        'first:before:set',
        'second:before:set',
        'second:after:set',
        'first:after:set',
      ]);
    });

    it('supports short-circuiting and operation replacement', async function() {
      const driver = new MockDriver();
      const db = new DeepBase(driver).use({
        name: 'policy',
        async execute(context, next) {
          if (context.operation === 'get' && context.args[0] === 'virtual') return 'plugin-value';
          if (context.operation === 'inc') {
            const amount = context.args.at(-1);
            return next({
              operation: 'upd',
              args: [...context.args.slice(0, -1), (value) => (value || 0) + amount],
            });
          }
          return next();
        },
      });

      await db.set('counter', 1);
      await db.inc('counter', 2);
      assert.strictEqual(await db.get('counter'), 3);
      assert.strictEqual(await db.get('virtual'), 'plugin-value');
      assert.strictEqual(driver.data.virtual, undefined);
    });

    it('rejects invalid, duplicate and late registrations', async function() {
      const db = new DeepBase(new MockDriver());
      assert.throws(() => db.use(null), /must be an object/);
      assert.throws(() => db.use({ name: '' }), /non-empty name/);
      assert.throws(() => db.use({ name: 'empty' }), /at least one hook/);
      assert.throws(() => db.use({ name: 'bad', execute: true }), /execute must be a function/);

      const plugin = { name: 'valid', execute: (context, next) => next() };
      assert.strictEqual(db.use(plugin), db);
      assert.throws(() => db.use(plugin), /already registered/);
      await db.get('anything');
      assert.throws(
        () => db.use({ name: 'late', execute: (context, next) => next() }),
        /before the first operation/,
      );
    });

    it('rejects asynchronous setup and multiple next calls', async function() {
      const setupDb = new DeepBase(new MockDriver());
      assert.throws(
        () => setupDb.use({ name: 'async-setup', setup: async () => {} }),
        /setup\(\) must be synchronous/,
      );

      const db = new DeepBase(new MockDriver()).use({
        name: 'double-next',
        async execute(context, next) {
          await next();
          return next();
        },
      });
      await assert.rejects(db.get('anything'), /called next\(\) more than once/);
    });

    it('uses executeSync or reports the async-only plugin', async function() {
      const syncDriver = new SyncMockDriver();
      const syncDb = new DeepBase(syncDriver).use({
        name: 'sync-transform',
        execute: (context, next) => next(),
        executeSync(context, next) {
          const result = next();
          return typeof result === 'string' ? result.toUpperCase() : result;
        },
      });
      await syncDb.set('message', 'hello');
      assert.strictEqual(syncDb.getSync('message'), 'HELLO');

      const syncOnlyDriver = new SyncMockDriver();
      syncOnlyDriver.data.message = 'sync only';
      const syncOnlyDb = new DeepBase(syncOnlyDriver).use({
        name: 'sync-only',
        executeSync(context, next) {
          return `${next()}!`;
        },
      });
      assert.strictEqual(syncOnlyDb.getSync('message'), 'sync only!');

      const asyncOnlyDb = new DeepBase(new SyncMockDriver()).use({
        name: 'async-only',
        execute: (context, next) => next(),
      });
      assert.throws(() => asyncOnlyDb.getSync('message'), /async-only does not support getSync/);
    });

    it('disposes plugins in reverse registration order after drivers', async function() {
      const events = [];
      const driver = new MockDriver();
      driver.dispose = async () => events.push('driver');
      const db = new DeepBase(driver)
        .use({ name: 'first', setup() {}, dispose: async () => events.push('first') })
        .use({ name: 'second', setup() {}, dispose: async () => events.push('second') });

      await db.dispose();
      assert.deepStrictEqual(events, ['driver', 'second', 'first']);
    });
  });

  describe('Keys with Dots (Base Driver Methods)', function() {
    it('should properly escape and unescape dots in keys', function() {
      const driver = new MockDriver();
      
      // Test _escapeDots
      assert.strictEqual(driver._escapeDots('test.key'), 'test\\.key');
      assert.strictEqual(driver._escapeDots('user@example.com'), 'user@example\\.com');
      assert.strictEqual(driver._escapeDots('normal'), 'normal');
      
      // Test _unescapeDots
      assert.strictEqual(driver._unescapeDots('test\\.key'), 'test.key');
      assert.strictEqual(driver._unescapeDots('user@example\\.com'), 'user@example.com');
      assert.strictEqual(driver._unescapeDots('normal'), 'normal');
    });

    it('should convert path to key with proper escaping', function() {
      const driver = new MockDriver();
      
      // Test _pathToKey
      assert.strictEqual(driver._pathToKey(['user', 'name']), 'user.name');
      assert.strictEqual(driver._pathToKey(['user.name@domain.com', 'email']), 'user\\.name@domain\\.com.email');
      assert.strictEqual(driver._pathToKey(['config.prod']), 'config\\.prod');
    });

    it('should convert key to path with proper unescaping', function() {
      const driver = new MockDriver();
      
      // Test _keyToPath
      assert.deepStrictEqual(driver._keyToPath('user.name'), ['user', 'name']);
      assert.deepStrictEqual(driver._keyToPath('user\\.name@domain\\.com.email'), ['user.name@domain.com', 'email']);
      assert.deepStrictEqual(driver._keyToPath('config\\.prod'), ['config.prod']);
    });

    it('should handle backslashes in keys', function() {
      const driver = new MockDriver();
      
      // Test escaping backslashes
      assert.strictEqual(driver._escapeDots('path\\to\\file'), 'path\\\\to\\\\file');
      assert.strictEqual(driver._unescapeDots('path\\\\to\\\\file'), 'path\\to\\file');
      
      // Test path conversion with backslashes
      assert.strictEqual(driver._pathToKey(['path\\to\\file']), 'path\\\\to\\\\file');
      assert.deepStrictEqual(driver._keyToPath('path\\\\to\\\\file'), ['path\\to\\file']);
    });
  });

  describe('Multi-Driver Operations', function() {
    let driver1, driver2, db;

    beforeEach(async function() {
      driver1 = new MockDriver({ name: 'd1' });
      driver2 = new MockDriver({ name: 'd2' });
      db = new DeepBase([driver1, driver2]);
      await db.connect();
    });

    it('should write to all drivers when writeAll is true', async function() {
      await db.set('key', 'value');
      
      const result1 = await driver1.get('key');
      const result2 = await driver2.get('key');
      
      assert.strictEqual(result1, 'value');
      assert.strictEqual(result2, 'value');
    });

    it('should write to primary only when writeAll is false', async function() {
      const db2 = new DeepBase([driver1, driver2], { writeAll: false });
      await db2.connect();
      await db2.set('key', 'value');
      
      const result1 = await driver1.get('key');
      const result2 = await driver2.get('key');
      
      assert.strictEqual(result1, 'value');
      assert.strictEqual(result2, null);
    });

    it('should read from first available driver', async function() {
      await driver1.set('key', 'from-driver1');
      
      const result = await db.get('key');
      assert.strictEqual(result, 'from-driver1');
    });

    it('should fallback to second driver if first fails', async function() {
      driver1.connected = false; // Simulate runtime failure (driver reports as disconnected but _connected is still true)
      await driver2.set('key', 'from-driver2');
      
      const result = await db.get('key');
      assert.strictEqual(result, 'from-driver2');
    });
  });

  describe('Migration', function() {
    let driver1, driver2, db;

    beforeEach(async function() {
      driver1 = new MockDriver({ name: 'source' });
      driver2 = new MockDriver({ name: 'target' });
      db = new DeepBase([driver1, driver2]);
      await db.connect();
    });

    it('keeps the target intact on source failure and rejects self-migration', async function() {
      await driver2.set('existing', 42);
      await assert.rejects(db.migrate(1, 1), /same driver/);
      await assert.rejects(new DeepBase([driver2, driver2]).migrate(), /same driver/);
      driver1.get = async () => { throw new Error('source failed'); };
      await assert.rejects(db.migrate(), /source failed/);
      assert.deepStrictEqual(await driver2.get(), { existing: 42 });
    });

    it('preserves empty objects and progress during a merge', async function() {
      await driver1.set({ users: { alice: {}, bob: { active: true } } });
      await driver2.set('existing', 42);
      const events = [];
      const result = await db.migrate(0, 1, {
        clear: false, batchSize: 1, onProgress: event => events.push(event),
      });
      assert.deepStrictEqual(result, { migrated: 2, errors: 0 });
      assert.deepStrictEqual(events.map(event => event.current), ['users.alice', 'users.bob.active']);
      assert.deepStrictEqual(await driver2.get(), { existing: 42, ...await driver1.get() });
    });

    it('keeps existing fields when merging an empty object', async function() {
      await driver1.set('users', {});
      await driver2.set('users', 'alice', { active: true });
      await db.migrate(0, 1, { clear: false });
      assert.deepStrictEqual(await driver2.get('users'), { alice: { active: true } });
    });

    it('should migrate data from one driver to another', async function() {
      // Setup source data
      await driver1.set('users', 'alice', { age: 30 });
      await driver1.set('users', 'bob', { age: 25 });
      await driver1.set('config', 'version', '1.0');
      
      // Migrate
      const result = await db.migrate(0, 1);
      
      assert.ok(result.migrated > 0);
      assert.strictEqual(result.errors, 0);
      
      // Verify target has data
      const targetData = await driver2.get();
      assert.ok(targetData.users);
      assert.ok(targetData.config);
    });

    it('should clear target before migration when clear is true', async function() {
      await driver2.set('existing', 'data');
      await driver1.set('new', 'data');
      
      await db.migrate(0, 1, { clear: true });
      
      const existing = await driver2.get('existing');
      assert.strictEqual(existing, null);
    });

    it('should not clear target when clear is false', async function() {
      await driver2.set('existing', 'data');
      await driver1.set('new', 'data');
      
      await db.migrate(0, 1, { clear: false });
      
      const existing = await driver2.get('existing');
      assert.strictEqual(existing, 'data');
    });
  });

  describe('Driver Management', function() {
    it('should get driver by index', function() {
      const driver1 = new MockDriver({ name: 'd1' });
      const driver2 = new MockDriver({ name: 'd2' });
      const db = new DeepBase([driver1, driver2]);
      
      assert.strictEqual(db.getDriver(0), driver1);
      assert.strictEqual(db.getDriver(1), driver2);
    });

    it('should get all drivers', function() {
      const driver1 = new MockDriver({ name: 'd1' });
      const driver2 = new MockDriver({ name: 'd2' });
      const db = new DeepBase([driver1, driver2]);
      
      const drivers = db.getDrivers();
      assert.strictEqual(drivers.length, 2);
      assert.strictEqual(drivers[0], driver1);
      assert.strictEqual(drivers[1], driver2);
    });
  });

  describe('Lazy Connect', function() {
    it('should auto-connect when lazyConnect is true (default)', async function() {
      const driver = new MockDriver({ name: 'lazy' });
      const db = new DeepBase([driver]); // lazyConnect defaults to true
      
      // Driver should not be connected yet
      assert.strictEqual(driver._connected, false);
      
      // First operation should auto-connect
      await db.set('key', 'value');
      
      assert.strictEqual(driver._connected, true);
      assert.strictEqual(await db.get('key'), 'value');
    });

    it('should NOT auto-connect when lazyConnect is false', async function() {
      const driver = new MockDriver({ name: 'manual' });
      const db = new DeepBase([driver], { lazyConnect: false });
      
      // Driver should not be connected
      assert.strictEqual(driver._connected, false);
      
      // Operation should fail without manual connect
      try {
        await db.set('key', 'value');
        assert.fail('Should have thrown an error');
      } catch (error) {
        assert.strictEqual(error.message, 'Not connected');
      }
      
      // Manual connect should work
      await db.connect();
      assert.strictEqual(driver._connected, true);
      
      await db.set('key', 'value');
      assert.strictEqual(await db.get('key'), 'value');
    });

    it('should respect lazyConnect setting per instance', async function() {
      const driver1 = new MockDriver({ name: 'auto' });
      const driver2 = new MockDriver({ name: 'manual' });
      
      const dbAuto = new DeepBase([driver1], { lazyConnect: true });
      const dbManual = new DeepBase([driver2], { lazyConnect: false });
      
      // Auto instance should connect automatically
      await dbAuto.set('key', 'auto');
      assert.strictEqual(driver1._connected, true);
      
      // Manual instance should not connect automatically
      assert.strictEqual(driver2._connected, false);
      try {
        await dbManual.set('key', 'manual');
        assert.fail('Should have thrown an error');
      } catch (error) {
        assert.strictEqual(error.message, 'Not connected');
      }
    });
  });

  describe('Len', function() {
    it('should return the number of keys in an object', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('users', 'alice', { age: 30 });
      await db.set('users', 'bob', { age: 25 });
      await db.set('users', 'charlie', { age: 35 });
      
      const count = await db.len('users');
      assert.strictEqual(count, 3);
    });

    it('should return 0 for empty or non-existent paths', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      const count = await db.len('nonexistent');
      assert.strictEqual(count, 0);
    });

    it('should return 0 for scalar values', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('name', 'Alice');
      const count = await db.len('name');
      assert.strictEqual(count, 0);
    });

    it('should count top-level keys when called with no args', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('a', 1);
      await db.set('b', 2);
      await db.set('c', 3);
      
      const count = await db.len();
      assert.strictEqual(count, 3);
    });

    it('should count nested keys', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('data', 'items', { x: 1, y: 2, z: 3, w: 4 });
      
      const count = await db.len('data', 'items');
      assert.strictEqual(count, 4);
    });
  });

  describe('first/last', function() {
    it('should match keys() boundaries', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);

      await db.set('items', 'a', 1);
      await db.set('items', 'b', 2);
      await db.set('items', 'c', 3);

      const keys = await db.keys('items');
      assert.strictEqual(await db.first('items'), keys[0]);
      assert.strictEqual(await db.last('items'), keys[keys.length - 1]);
    });

    it('should return undefined for missing path', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);

      await db.set('items', 'a', 1);
      assert.strictEqual(await db.first('missing'), undefined);
      assert.strictEqual(await db.last('missing'), undefined);
    });
  });

  describe('Array Operations', function() {
    it('should pop last element from array', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('items', ['a', 'b', 'c', 'd']);
      
      const popped = await db.pop('items');
      assert.strictEqual(popped, 'd');
      
      const remaining = await db.get('items');
      assert.strictEqual(remaining['0'], 'a');
      assert.strictEqual(remaining['1'], 'b');
      assert.strictEqual(remaining['2'], 'c');
      assert.strictEqual(remaining['3'], undefined);
    });

    it('should shift first element from array', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('items', ['a', 'b', 'c', 'd']);
      
      const shifted = await db.shift('items');
      assert.strictEqual(shifted, 'a');
      
      const remaining = await db.get('items');
      assert.strictEqual(remaining['0'], undefined);
      assert.strictEqual(remaining['1'], 'b');
      assert.strictEqual(remaining['2'], 'c');
      assert.strictEqual(remaining['3'], 'd');
    });

    it('should return undefined when popping from empty array', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('items', []);
      const result = await db.pop('items');
      assert.strictEqual(result, undefined);
    });

    it('should return undefined when shifting from empty array', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('items', []);
      const result = await db.shift('items');
      assert.strictEqual(result, undefined);
    });

    it('should pop from nested array', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('data', {
        queue: ['task1', 'task2', 'task3']
      });
      
      const popped = await db.pop('data', 'queue');
      assert.strictEqual(popped, 'task3');
      
      const queue = await db.get('data', 'queue');
      assert.strictEqual(queue['0'], 'task1');
      assert.strictEqual(queue['1'], 'task2');
      assert.strictEqual(queue['2'], undefined);
    });

    it('should shift from nested array', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('data', {
        queue: ['task1', 'task2', 'task3']
      });
      
      const shifted = await db.shift('data', 'queue');
      assert.strictEqual(shifted, 'task1');
      
      const queue = await db.get('data', 'queue');
      assert.strictEqual(queue['0'], undefined);
      assert.strictEqual(queue['1'], 'task2');
      assert.strictEqual(queue['2'], 'task3');
    });

    it('should handle multiple pops', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('stack', ['one', 'two', 'three']);
      
      assert.strictEqual(await db.pop('stack'), 'three');
      assert.strictEqual(await db.pop('stack'), 'two');
      assert.strictEqual(await db.pop('stack'), 'one');
      assert.strictEqual(await db.pop('stack'), undefined);
    });

    it('should handle multiple shifts', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      await db.set('queue', ['first', 'second', 'third']);
      
      assert.strictEqual(await db.shift('queue'), 'first');
      assert.strictEqual(await db.shift('queue'), 'second');
      assert.strictEqual(await db.shift('queue'), 'third');
      assert.strictEqual(await db.shift('queue'), undefined);
    });

    it('should pop after add operations', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      // Add 5 items
      await db.add('items', 1);
      await db.add('items', 2);
      await db.add('items', 3);
      await db.add('items', 4);
      await db.add('items', 5);
      
      // Check initial values
      let values = await db.values('items');
      assert.strictEqual(values.length, 5);
      assert.deepStrictEqual(values, [1, 2, 3, 4, 5]);
      
      // Pop last item
      const popped = await db.pop('items');
      assert.strictEqual(popped, 5);
      
      // Check remaining values
      values = await db.values('items');
      assert.strictEqual(values.length, 4);
      assert.deepStrictEqual(values, [1, 2, 3, 4]);
    });

    it('should shift after add operations', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      // Add 5 items
      await db.add('items', 1);
      await db.add('items', 2);
      await db.add('items', 3);
      await db.add('items', 4);
      await db.add('items', 5);
      
      // Check initial values
      let values = await db.values('items');
      assert.strictEqual(values.length, 5);
      assert.deepStrictEqual(values, [1, 2, 3, 4, 5]);
      
      // Shift first item
      const shifted = await db.shift('items');
      assert.strictEqual(shifted, 1);
      
      // Check remaining values
      values = await db.values('items');
      assert.strictEqual(values.length, 4);
      assert.deepStrictEqual(values, [2, 3, 4, 5]);
    });

    it('should pop and shift together after add operations', async function() {
      const driver = new MockDriver();
      const db = new DeepBase([driver]);
      
      // Add 5 items
      await db.add('items', 1);
      await db.add('items', 2);
      await db.add('items', 3);
      await db.add('items', 4);
      await db.add('items', 5);
      
      // Pop from end
      const popped = await db.pop('items');
      assert.strictEqual(popped, 5);
      
      let values = await db.values('items');
      assert.deepStrictEqual(values, [1, 2, 3, 4]);
      
      // Shift from beginning
      const shifted = await db.shift('items');
      assert.strictEqual(shifted, 1);
      
      values = await db.values('items');
      assert.deepStrictEqual(values, [2, 3, 4]);
    });
  });
});
