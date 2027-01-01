# 🌳 DeepBase

**The ultimate multi-driver persistence system for Node.js**

DeepBase is a powerful, flexible database abstraction that lets you use multiple storage backends with a single, intuitive API. Write once, persist everywhere.

## ✨ Features

- 🔌 **Driver-based architecture**: Plug and play different storage backends
- 🔄 **Multi-driver support**: Use multiple backends simultaneously with priority fallback
- 📦 **Modular packages**: Install only what you need
- 🚀 **Built-in migration**: Easy data migration between drivers
- 🛡️ **Automatic fallback**: System continues working even if primary driver fails
- 🌍 **Node.js and Bun**: The core, JSON, SQLite and deepblood packages pass their test suites on both runtimes
- 🔒 **Concurrency-safe**: Race condition protection for all concurrent operations
- ⏱️ **Timeout support**: Configurable timeouts to prevent hanging operations

## 📦 Packages

DeepBase is split into modular packages:

- **`deepbase`** - Core library with encryption, links, and search plugins (includes `deepbase-json` as dependency)
- **`deepbase-json`** - JSON filesystem driver (no external DB dependencies!)
- **`deepbase-sqlite`** - SQLite driver on the runtime's built-in `node:sqlite` (Node.js 22.16+ or Bun, nothing to compile)
- **`deepblood`** - Embedded single-file database with its own native engine, usable alone or as a driver (macOS arm64 and glibc Linux, experimental)

`deepbase-drizzle`, `deepbase-mongodb`, `deepbase-redis` and `deepbase-redis-json` [ended with 4.x](#deprecated-drivers).

## 🚀 Quick Start

### Simple JSON Driver

```bash
npm install deepbase deepbase-json
```

```javascript
import DeepBase from 'deepbase';
import { resolvePath } from 'deepbase/path';

const dataPath = resolvePath(import.meta.url, './data');

// Option 1: Backward-compatible syntax (uses JSON driver by default)
const db = new DeepBase({ path: dataPath, name: 'mydb' });
await db.connect();

// Option 2: Explicit JSON driver
import { JsonDriver } from 'deepbase-json';
const explicitDb = new DeepBase(new JsonDriver({ path: dataPath, name: 'mydb' }));
await explicitDb.connect();

await db.set('users', 'alice', { name: 'Alice', age: 30 });
const alice = await db.get('users', 'alice');
console.log(alice); // { name: 'Alice', age: 30 }
```

Filesystem drivers require an absolute `path`. `resolvePath()` anchors a
relative path to your application module instead of `process.cwd()` or the
installed package location.

### Multi-Driver Setup (SQLite + JSON Backup)

```bash
npm install deepbase deepbase-json deepbase-sqlite
```

```javascript
import DeepBase from 'deepbase';
import { JsonDriver } from 'deepbase-json';
import SqliteDriver from 'deepbase-sqlite';

const db = new DeepBase([
  new SqliteDriver({ path: '/var/lib/myapp/data', name: 'mydb' }),
  new JsonDriver({ path: '/var/lib/myapp/backup' })
], {
  writeAll: true,           // Write to all drivers
  readFirst: true,          // Read from first available
  failOnPrimaryError: false // Continue if primary fails
});

await db.connect();

// Writes to both SQLite and JSON
await db.set('config', 'version', '1.0.0');

// Reads from SQLite (or JSON if SQLite fails)
const version = await db.get('config', 'version');
```

## 🔌 Instance Plugins

Register plugins with `use()` before connecting or running the first operation.
Plugins wrap logical driver reads and writes in registration order and can
transform arguments, results, or the operation itself:

```javascript
const uppercaseReads = {
  name: 'uppercase-reads',
  async execute(context, next) {
    const result = await next();
    return context.operation === 'get' && typeof result === 'string'
      ? result.toUpperCase()
      : result;
  }
};

const db = new DeepBase(driver).use(uppercaseReads);
```

An async middleware plugin must provide `executeSync(context, next)` if the
application calls `getSync()`. `migrate()`, `syncAll()`, and direct access
through `getDriver()` intentionally operate on raw stored values.

### Document encryption

The built-in encryption plugin stores the whole document as one authenticated
AES-256-GCM ciphertext, so neither values nor structure reach the driver in
plaintext:

```javascript
import { encryptedDocument } from 'deepbase/plugins/encryption';

const db = new DeepBase(driver).use(encryptedDocument({ password }));
```

Passwords are stretched with scrypt once per open; `{ activeKeyId, keys }`
accepts raw 32-byte keys instead.

Included in `deepbase`; no separate plugin installation is needed. This entry
point uses `node:crypto` and requires Node.js. Importing `deepbase` or
`deepbase/plugins/links` does not load the encryption plugin.
See the [encryption documentation](packages/core/docs/plugins/encryption.md).

### Linked paths

The built-in links plugin stores links as versioned strings and resolves them only when
requested:

```javascript
import { linkedData } from 'deepbase/plugins/links';

const links = linkedData({ maxDepth: 32 });
const db = new DeepBase(driver).use(links);

await db.set('nodes', 'root', { label: 'Root' });
await db.set('aliases', 'home', links.to('nodes', 'root'));

const node = await links.resolve('aliases', 'home');
```

Resolution reports missing targets, cycles, and depth exhaustion. Links may be
dangling and do not replace strict relational `schema.ref` fields.

### Full-text search

The built-in search plugin keeps an in-memory index per collection and ranks
matches with BM25, with no dependencies:

```javascript
import { fullTextSearch } from 'deepbase/plugins/search';

const search = fullTextSearch({
  indexes: {
    posts: { path: ['posts'], fields: ['title', 'body'], tags: ['tags'] },
  },
});
const db = new DeepBase(driver).use(search);

const hits = await search.query('posts', 'busqueda deepbase', {
  limit: 10,
  tags: { tags: ['node'] },
});
// [{ key, path: ['posts', key], score }], best score first
```

Matching ignores case and accents, `prefix: true` enables search-as-you-type,
and tag fields filter by whole values. The index builds on the first query and
then re-reads only the records that writes touched. Register it before other
middleware plugins such as encryption. See the
[search documentation](packages/core/docs/plugins/search.md).

## 🔥 Core Features

### Set and Get Nested Data

```javascript
await db.set('config', 'theme', 'dark');
await db.set('config', 'lang', 'en');

const theme = await db.get('config', 'theme'); // 'dark'
const config = await db.get('config'); // { theme: 'dark', lang: 'en' }
```

### Add Items with Auto-Generated IDs

```javascript
const userPath = await db.add('users', { name: 'Bob', email: 'bob@example.com' });
// userPath: ['users', 'aB3xK9mL2n']

const user = await db.get(...userPath);
// { name: 'Bob', email: 'bob@example.com' }
```

### Increment and Decrement

```javascript
await db.set('stats', 'views', 100);
await db.inc('stats', 'views', 50);  // 150
await db.dec('stats', 'views', 30);  // 120
```

### Update with Functions

```javascript
await db.set('user', 'name', 'alice');
await db.upd('user', 'name', name => name.toUpperCase());
const name = await db.get('user', 'name'); // 'ALICE'
```

### Keys, Values, Entries

```javascript
await db.set('products', 'laptop', { price: 999 });
await db.set('products', 'mouse', { price: 29 });

const keys = await db.keys('products');     // ['laptop', 'mouse']
const values = await db.values('products'); // [{ price: 999 }, { price: 29 }]
const entries = await db.entries('products'); // [['laptop', {...}], ['mouse', {...}]]
```

### Querying Stored Objects

`db.query(...path)` builds a chain over the direct properties of the object at a path. Nothing is read until you await a terminal method, and every record keeps the `{ id, value }` shape:

```javascript
await db.set('users', 'u1', { name: 'Alice', age: 31, address: { city: 'Rosario' } });
await db.set('users', 'u2', { name: 'Bob', age: 18, address: { city: 'Córdoba' } });
await db.set('users', 'u3', { name: 'Cara', age: 45, address: { city: 'Rosario' } });

const adults = await db
  .query('users')
  .where('age', '>', 18)          // =, !=, >, >=, <, <=, in (several where() combine with AND)
  .where('address.city', '=', 'Rosario')
  .orderBy('age', 'desc')
  .skip(0)
  .take(20)
  .select('name')                 // no callbacks
  .toArray();
// [{ id: 'u3', value: { name: 'Cara' } }, { id: 'u1', value: { name: 'Alice' } }]

const first = await db.query('users').orderBy('age').first(); // { id: 'u2', value: {...} } or null
const total = await db.query('users').where('age', '>', 18).count(); // 2
const hasAny = await db.query('users').where('age', '>', 100).any(); // false
```

Steps run in chain order; without `orderBy()` records are ordered by key ascending, so pagination is stable. Comparisons are strict (no type coercion) and a missing field never matches, not even `null`. A missing path gives an empty collection; a path that does not hold an object rejects with an error naming the path. Arrays are out of scope for v1, and `query()` without a path queries the root object.

The JSON and IndexedDB drivers read the stored value and filter it in memory. `deepbase-sqlite` lets SQLite pick the records that an opening `where()` can keep, and [indexes those fields](packages/driver-sqlite/README.md#automatic-indexes) with `autoIndex: true`. `deepblood` runs `where()`, `orderBy()`, `skip()` and `take()` inside its engine, and [builds indexes](packages/deepblood/README.md#automatic-indexes) by itself for the fields that `where()` searches by and `orderBy().take()` sorts by. Another convenience: `deepbase-sqlite` answers a chain that starts with `skip()`/`take()` (including `first()` and `any()`) from its key index and rebuilds only the records it keeps. See [`deepbase` package docs](packages/core/README.md#querying-with-query) for the per-driver cost. The encryption plugin rejects `query()`.

### Optional Data Schema

DeepBase stays schemaless unless the application supplies a schema. Schemas describe entities over normal DeepBase paths, validate future mutations, and can declare references without changing the storage format:

```javascript
import DeepBase, { DeepBaseSchemaError } from 'deepbase';
import SqliteDriver from 'deepbase-sqlite';

const schema = {
  entities: {
    users: {
      path: ['users', ':id'],
      additionalFields: false,
      fields: {
        name: { type: 'string', required: true },
        tags: { type: 'array', items: { type: 'string' } }
      }
    },
    posts: {
      path: ['posts', ':id'],
      additionalFields: true,
      fields: {
        title: { type: 'string', required: true },
        authorId: { type: 'string', required: true, ref: 'users' }
      }
    }
  }
};

const db = new DeepBase(new SqliteDriver({ path: '/var/lib/myapp/data', name: 'app' }), { schema });
await db.connect();

await db.set('users', 'alice', { name: 'Alice', tags: ['admin'] });
await db.set('posts', 'hello', { title: 'Hello', authorId: 'alice' });

const audit = await db.validateSchema(); // { valid, errors }
const model = await db.describeSchema(); // structured JSON model
const mermaid = await db.schemaDiagram(); // Mermaid ER text
```

Field types are `string`, `number`, `boolean`, `null`, `object`, and `array`; pass an array of names for a union. Nested objects use `properties`. `additionalFields` is required per entity and also controls undeclared properties inside its nested objects. Missing references and deletion of referenced records throw `DeepBaseSchemaError` before any driver is written.

Without a declared schema, `describeSchema()` infers an editable candidate from existing data. Name-based `*Id` / `*_id` relationships are reported with `candidate: true` and are never enforced automatically. Empty or heterogeneous objects are returned as warnings. `validateSchema()` requires a declared schema and performs an explicit, read-only audit of historical data.

Schema integrity is serialized within one `DeepBase` instance. Applications with multiple concurrent processes writing the same database must provide external coordination.

## 🔄 Migration Between Drivers

One of the most powerful features is built-in data migration:

```javascript
import DeepBase from 'deepbase';
import JsonDriver from 'deepbase-json';
import SqliteDriver from 'deepbase-sqlite';

// Setup with both drivers
const db = new DeepBase([
  new JsonDriver({ path: '/var/lib/myapp/data', name: 'mydb' }), // Source (index 0)
  new SqliteDriver({ path: '/var/lib/myapp/data', name: 'mydb' }) // Target (index 1)
]);

await db.connect();

// Migrate all data from JSON (0) to SQLite (1)
const result = await db.migrate(0, 1, {
  clear: true,      // Clear target before migration
  batchSize: 100,   // Progress callback every 100 items
  onProgress: (progress) => {
    console.log(`Migrated ${progress.migrated} items`);
  }
});

console.log(`Migration complete: ${result.migrated} items, ${result.errors} errors`);
```

### Sync All Drivers

```javascript
// Copy data from primary (index 0) to all other drivers
await db.syncAll();
```

## 🏗️ Advanced: Three-Tier Architecture

For maximum reliability, use multiple copies with priority:

```javascript
import DeepBase from 'deepbase';
import SqliteDriver from 'deepbase-sqlite';
import JsonDriver from 'deepbase-json';

const db = new DeepBase([
  new SqliteDriver({ path: '/var/lib/myapp/data', name: 'mydb' }), // Primary
  new JsonDriver({ path: '/var/lib/myapp/backup' }),               // Backup
  new JsonDriver({ path: '/mnt/backup/myapp' })                    // Copy on another disk
], {
  writeAll: true,           // Replicate writes to all three
  readFirst: true,          // Read from first available
  failOnPrimaryError: false // Graceful degradation
});

await db.connect();

// Writes to all three
await db.set('users', 'john', { name: 'John' });

// If SQLite fails, reads from the JSON backup
// If both fail, reads from the copy on the other disk
const user = await db.get('users', 'john');
```

**Benefits:**
- ✅ Automatic failover if any copy fails
- ✅ Data replication across all copies
- ✅ Zero downtime during migrations
- ✅ Easy recovery from failures

## 📖 API Reference

### DeepBase Constructor

```javascript
new DeepBase(drivers, options)
```

**Parameters:**
- `drivers`: Single driver or array of drivers (in priority order)
- `options`:
  - `writeAll` (default: `true`): Write to all drivers
  - `readFirst` (default: `true`): Read from first available driver
  - `failOnPrimaryError` (default: `true`): Throw if primary driver fails
  - `lazyConnect` (default: `true`): Auto-connect on first operation
  - `timeout` (default: `0`): Global timeout in ms (0 = disabled)
  - `readTimeout` (default: `timeout`): Timeout for read operations in ms
  - `writeTimeout` (default: `timeout`): Timeout for write operations in ms
  - `connectTimeout` (default: `timeout`): Timeout for connection in ms

### Core Methods

- `db.use(plugin)` - Register an instance plugin before the first operation
- `await db.connect()` - Connect all drivers
- `await db.disconnect()` - Disconnect all drivers
- `await db.dispose({ clearMemory, releaseInstance })` - Wait for pending writes, disconnect, clear memory, and release singleton instances
- `await db.get(...path)` - Get value at path
- `await db.set(...path, value)` - Set value at path
- `await db.del(...path)` - Delete value at path (deleting an array index splices it, so the array shrinks)
- `await db.inc(...path, amount)` - Increment numeric value
- `await db.dec(...path, amount)` - Decrement numeric value
- `await db.add(...path, value)` - Add item with auto-generated ID
- `await db.upd(...path, fn)` - Update value with function
- `db.query(...path)` - Start a chainable query over the object at path (`where`, `orderBy`, `skip`, `take`, `select` + `toArray`, `first`, `count`, `any`)
- `await db.keys(...path)` - Get keys at path
- `await db.values(...path)` - Get values at path
- `await db.entries(...path)` - Get entries at path

### Migration Methods

- `await db.migrate(fromIndex, toIndex, options)` - Migrate data between drivers
- `await db.syncAll(options)` - Sync primary to all other drivers
- `db.getDriver(index)` - Get driver by index
- `db.getDrivers()` - Get all drivers

## 🔒 Concurrency Safety

DeepBase provides **built-in race condition protection** for all drivers:

### Protected Operations
- ✅ `inc()` / `dec()` - Atomic increment/decrement
- ✅ `upd()` - Atomic read-modify-write
- ✅ `set()` - Safe concurrent writes
- ✅ `add()` - Unique ID generation without collisions

### How it Works

**SQLite Driver**: Uses SQLite transactions for atomic operations. Writes issued
concurrently share one transaction, each in its own savepoint, so a burst of
writes pays for a single commit.
```javascript
// 100 concurrent increments = exactly 100 (no race conditions)
await Promise.all(
  Array.from({ length: 100 }, () => db.inc('counter', 1))
);
```

**deepblood**: Groups concurrent writes into one transaction, and several processes
on one machine can share the file.

**JSON Driver**: Uses operation queue to serialize writes
```javascript
// Concurrent updates are safe - no data loss
await Promise.all([
  db.upd('account', acc => ({ ...acc, balance: acc.balance + 50 })),
  db.upd('account', acc => ({ ...acc, lastAccess: Date.now() }))
]);
```

See [`examples/08-concurrency-safe.js`](./examples/08-concurrency-safe.js) for detailed examples.

## ⏱️ Timeout Configuration

Prevent operations from hanging indefinitely with configurable timeouts:

```javascript
import DeepBase from 'deepbase';
import { JsonDriver } from 'deepbase-json';

// Global timeout for all operations
const db = new DeepBase(new JsonDriver({ path: '/var/lib/myapp/data' }), {
  timeout: 5000  // 5 seconds for all operations
});

// Different timeouts for reads and writes
const db2 = new DeepBase([
  new RemoteDriver({ url: 'https://slow-server' }), // Your own driver, see Creating Custom Drivers
  new JsonDriver({ path: '/var/lib/myapp/backup' }) // Fallback if it times out
], {
  readTimeout: 2000,   // 2 seconds for reads (get, keys, values, entries)
  writeTimeout: 5000,  // 5 seconds for writes (set, del, inc, dec, add, upd)
  connectTimeout: 10000 // 10 seconds for connection
});

try {
  const value = await db.get('some', 'key');
} catch (error) {
  // Error: get() timed out after 2000ms
  console.error(error.message);
}
```

**Timeout Options:**
- `timeout` (default: `0`): Global timeout in milliseconds for all operations (0 = disabled)
- `readTimeout` (default: `timeout`): Timeout for read operations
- `writeTimeout` (default: `timeout`): Timeout for write operations  
- `connectTimeout` (default: `timeout`): Timeout for connection operation

**Use Cases:**
- 🛡️ **Network issues**: Prevent hanging on slow/unresponsive database servers
- 🔄 **Fast failover**: Combined with multi-driver setup for automatic fallback
- ⚡ **Performance SLAs**: Enforce response time requirements
- 🐛 **Debugging**: Identify slow operations during development

See [`examples/09-timeout.js`](./examples/09-timeout.js) for examples and [`TIMEOUT_FEATURE.md`](./TIMEOUT_FEATURE.md) for detailed documentation.

## 🎯 Available Drivers

### JSON Driver (`deepbase-json`)

Filesystem-based JSON storage. Perfect for:
- Development and testing
- Small to medium datasets
- Human-readable data
- No external dependencies

```javascript
new JsonDriver({
  path: '/var/lib/myapp/data', // Required absolute storage directory
  name: 'mydb',            // Filename (mydb.json)
  stringify: JSON.stringify, // Custom serializer
  parse: JSON.parse        // Custom parser
})
```

### SQLite Driver (`deepbase-sqlite`)

SQLite embedded database. Perfect for:
- Production applications
- Medium to large datasets
- Offline-first apps
- Desktop applications (Electron/Tauri)
- Serverless deployments
- ACID compliance required

```javascript
new SqliteDriver({
  path: '/var/lib/myapp/data', // Required absolute storage directory
  name: 'mydb'            // Database filename (mydb.db)
})
```

Uses the SQLite built into the runtime (`node:sqlite`), so there is nothing to
compile. Requires Node.js 22.16+ or Bun.

### deepblood (`deepblood`)

Embedded single-file database with a native engine written in
[Blood](https://github.com/anomalyco/blood). Perfect for:
- Write-heavy applications
- `query()` over large collections
- Several processes sharing one local file

```bash
npm install deepbase deepblood
```

```javascript
import DeepBase from 'deepbase';
import { JsonDriver } from 'deepbase-json';
import DeepBlood, { BloodDriver } from 'deepblood';

// On its own
const db = new DeepBlood({ path: '/var/lib/myapp/data', name: 'mydb' });

// As a driver, alone or next to others
const multi = new DeepBase([
  new BloodDriver({
    path: '/var/lib/myapp/data', // Required absolute storage directory
    name: 'mydb',                // Database filename (mydb.dblood)
    durability: 'balanced'       // 'fast' | 'balanced' | 'safe'
  }),
  new JsonDriver({ path: '/var/lib/myapp/backup' })
]);
```

Experimental: Blood is a pre-alpha language and the engine runs inside the
Node.js process, so keep backups. The binaries cover macOS arm64 and glibc Linux
(x64, arm64). See the [`deepblood` README](packages/deepblood/README.md) for
durability, maintenance and moving from `deepbase-sqlite`.

### Deprecated drivers

`deepbase-drizzle`, `deepbase-mongodb`, `deepbase-redis` and `deepbase-redis-json`
are not part of DeepBase 5. Version 4.4.1 is the last one of each and needs
`deepbase` 4.x. Their code and documentation stay in the
[`v4.4.1` tag](https://github.com/clasen/DeepBase/tree/v4.4.1/packages).

To move the data to SQLite, install the 4.x packages:

```bash
npm install deepbase@4 deepbase-sqlite@4 deepbase-mongodb@4
```

Then load both drivers and [migrate](#-migration-between-drivers):

```javascript
import DeepBase from 'deepbase';
import MongoDriver from 'deepbase-mongodb';
import SqliteDriver from 'deepbase-sqlite';

const db = new DeepBase([
  new MongoDriver({ url: 'mongodb://localhost:27017', database: 'myapp' }),
  new SqliteDriver({ path: '/var/lib/myapp/data', name: 'mydb' })
]);

const { migrated, errors } = await db.migrate(0, 1); // Replaces what the target holds
await db.disconnect();
```

Remove the old driver and upgrade the rest together. The file needs no changes:

```bash
npm uninstall deepbase-mongodb
npm install deepbase@5 deepbase-sqlite@5
```

SQLite and `deepblood` files belong to one machine. If several servers write the
same data, use a client-server database directly or write a
[custom driver](#%EF%B8%8F-creating-custom-drivers) for it.

## 🧪 Custom JSON Serialization

DeepBase supports custom JSON serialization in the JSON driver, allowing for circular references and complex data structures.

### Example with `flatted`:

```javascript
import { parse, stringify } from 'flatted';
import DeepBase from 'deepbase';
import { JsonDriver } from 'deepbase-json';

const db = new DeepBase(new JsonDriver({ 
  path: '/var/lib/myapp/data',
  name: 'mydb',
  stringify, 
  parse 
}));

await db.connect();

// Now you can store circular references
const obj = { name: 'circular' };
obj.self = obj; // circular reference
await db.set('circular', obj);
```

### Example with `CircularJSON`:

```javascript
const CircularJSON = require('circular-json');
import DeepBase from 'deepbase';
import { JsonDriver } from 'deepbase-json';

const db = new DeepBase(new JsonDriver({
  path: '/var/lib/myapp/data',
  name: 'mydb',
  stringify: (obj) => CircularJSON.stringify(obj, null, 4),
  parse: CircularJSON.parse
}));

await db.connect();

await db.set("a", "b", { circular: {} });
await db.set("a", "b", "circular", "self", await db.get("a", "b"));
```

## 🔒 Secure Storage with Encryption

Use the built-in plugin to keep the whole database in one AES-256-GCM
ciphertext. Values, object keys, and array lengths never reach the driver in
plaintext: with `JsonDriver`, the file and its internal memory cache hold a
single envelope. No custom serialization or memory hooks are needed.

```javascript
import DeepBase from 'deepbase';
import { encryptedDocument } from 'deepbase/plugins/encryption';

const secureDB = new DeepBase({ path: '/var/lib/myapp/data', name: 'secure_db' })
  .use(encryptedDocument({ password }));

try {
  await secureDB.set('config', {
    service: 'my-app',
    accessToken: 'example-token',
    retries: 0
  });

  await secureDB.inc('config', 'retries', 1);
  const config = await secureDB.get('config'); // Decrypted for the application
} finally {
  await secureDB.dispose({ clearMemory: true, releaseInstance: true });
}
```

The password is stretched with scrypt (N=2^17, r=8, p=1 by default) once per
open; writes only run AES-GCM with a fresh IV. The KDF parameters and salt live
in an authenticated header, so raising `kdf: { N }` later re-encrypts the
document on its next write. Raw 32-byte keys work too:
`encryptedDocument({ activeKeyId, keys })`.

Any change to the stored envelope, including moving, truncating, or rolling
back part of it, fails authentication. A wrong password fails the same way and
never overwrites the stored document. Plaintext exists only while an operation
runs and in the values your application reads; disposal zeroes the password and
every key copy.

See the [encryption plugin documentation](packages/core/docs/plugins/encryption.md)
for key rotation, error codes, and limits.

## 🛠️ Creating Custom Drivers

Extend `DeepBaseDriver` to create your own drivers:

```javascript
import { DeepBaseDriver } from 'deepbase';

class MyCustomDriver extends DeepBaseDriver {
  async connect() { /* ... */ }
  async disconnect() { /* ... */ }
  async get(...args) { /* ... */ }
  async set(...args) { /* ... */ }
  async del(...args) { /* ... */ }
  async inc(...args) { /* ... */ }
  async dec(...args) { /* ... */ }
  async add(...args) { /* ... */ }
  async upd(...args) { /* ... */ }
}
```

## 📚 Examples

Check the `/examples` folder for complete examples:

1. **Simple JSON** - Basic single-driver usage
2. **Multi-Driver** - SQLite with JSON backup
3. **Migration** - Moving data from JSON to SQLite
4. **Three-Tier** - SQLite with two JSON copies

## 🤔 Why DeepBase?

- ⚡ **Simple API**: Intuitive nested object operations
- 🔌 **Flexible**: Use any storage backend
- 🛡️ **Resilient**: Automatic failover and recovery
- 📦 **Modular**: Install only what you need
- 🚀 **Fast**: Optimized for performance
- 🌍 **Universal**: Works across platforms
- 💪 **Production-ready**: Battle-tested patterns

## 🤝 Contributing

Contributions are welcome! Whether it's:
- 🐛 Bug reports
- 💡 Feature requests
- 📖 Documentation improvements
- 🔌 New drivers

## 📄 License

MIT License - Copyright (c) Martin Clasen

---

🚀 **Try DeepBase today and simplify your data persistence!**

## 📊 Performance

### Driver comparison

Each driver holds 10,000 records with nested fields and runs the same operations with its default
options. Median of 7 runs on an Apple M4 Max with Node.js 22, measured on
2027-01-01:

| Operations per second | JSON | SQLite | deepblood |
|---|---:|---:|---:|
| Sequential write | 120 | 49,500 | 121,000 |
| Concurrent write | 120 | 166,000 | 497,000 |
| Sequential read | 555,000 | 94,400 | 378,000 |
| Increment | 120 | 65,700 | 172,000 |
| Update | 120 | 27,000 | 119,000 |
| Delete | 110 | 68,500 | 194,000 |
| Queue (`add()` + `shift()`) | 120 | 34,300 | 109,000 |
| `query().where()` | 80 | 46 | 224 |
| Peak memory | 133 MB | 133 MB | 112 MB |

- **JSON** keeps the data in memory, so it reads fastest. Every write saves the
  whole file, so writes slow down as the data grows: about 1,000/s with 1,000
  records and 120/s with 10,000.
- **SQLite** keeps its write speed as the data grows and runs wherever Node.js
  22.16+ or Bun does. Its
  [automatic indexes](packages/driver-sqlite/README.md#automatic-indexes) are
  off by default, and were in this table.
- **deepblood** is the fastest at writing and querying. It is experimental and
  covers macOS arm64 and glibc Linux. After a few repeated queries it also builds
  [indexes](packages/deepblood/README.md#automatic-indexes).

IndexedDB runs in the browser, so it is not in the table. Run
`bun run bench:compare` to repeat the measurement.

### SQLite and deepblood in detail

SQLite driver, `balanced` profile, measured on 2026-11-13 on an Apple M4 Max
(median of 15 runs, 1,000 operations):

| Runtime | Sequential reads/sec | Sequential writes/sec | Concurrent writes/sec |
|---|---:|---:|---:|
| Node.js 22, macOS | ~279,000 | ~55,000 | ~219,000 |
| Bun 1.4, macOS | ~280,000 | ~41,000 | ~274,000 |
| Node.js 22, Linux (Docker) | ~304,000 | ~63,000 | ~214,000 |
| Bun 1.4, Linux (Docker) | ~337,000 | ~59,000 | ~314,000 |

Concurrent writes share transactions. On Node.js that makes them 3 to 4 times
faster than in 3.12 on the same hardware. The
[`deepbase-sqlite` README](packages/driver-sqlite/README.md#performance)
compares each operation and profile against 3.12 and explains why Bun writes
slower on macOS.

`deepblood` against `deepbase-sqlite`, both `balanced`, with 100,000 records on
the same machine (Node.js 22, measured on 2026-12-30). The repeated queries have
an [automatic index](packages/deepblood/README.md#automatic-indexes):

| Measure | sqlite, macOS | deepblood, macOS | Gain, macOS | Gain, Linux (Docker) |
|---|---:|---:|---:|---:|
| Sequential write | 49k/s | 207k/s | 4.23x | 5.09x |
| Concurrent write (1,000 at once) | 193k/s | 420k/s | 2.18x | 1.92x |
| Sequential read, first 1,000 | 152k/s | 293k/s | 1.93x | 1.36x |
| Sequential read, sustained | 228k/s | 922k/s | 4.05x | 3.02x |
| query().where(id =) | 6.7/s | 290/s | 43.30x | 52.47x |
| query().orderBy().take(10) | 4.6/s | 237/s | 51.83x | 65.12x |
| query().where(id =), repeated | 6.7/s | 358k/s | 53,400x | 57,500x |
| query().orderBy().take(10), repeated | 4.4/s | 124k/s | 28,400x | 32,800x |
| Disk, closed | 21.2 MB | 7.71 MB | 2.75x | 2.75x |
| Disk, closed, after the repeated queries | 21.2 MB | 11.4 MB | 1.87x | 1.87x |
| Peak RSS, querying | 431.9 MB | 64.0 MB | 6.75x | 6.61x |

[Benchmark Results](./BENCHMARK_RESULTS.md#deepblood-against-deepbase-sqlite) has
every measure, including Bun and the cases where the gain is small or negative.

Results vary by hardware, dataset, durability settings, and workload.

For more information, visit [GitHub](https://github.com/clasen/DeepBase)
