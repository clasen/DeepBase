# deepbase

DeepBase - Multi-driver persistence system with JSON driver included.

## Installation

```bash
npm install deepbase
# Automatically includes deepbase-json as dependency
```

> **AI Skill**: You can also add DeepBase as a skill for AI agentic development:
> ```bash
> npx skills add https://github.com/clasen/DeepBase --skill deepbase
> ```

## What is DeepBase?

DeepBase is a powerful database abstraction that orchestrates multiple storage drivers. It includes:

- **JSON driver included**: `deepbase-json` comes as a dependency for filesystem storage
- **Multi-driver management**: Use multiple storage backends simultaneously
- **Automatic fallback**: Read from first available driver
- **Replication**: Write to all drivers or just primary
- **Migration**: Built-in data migration between drivers
- **Driver interface**: Base class for creating custom drivers

## Quick Start

### Simple Usage (JSON Driver - Built-in!)

```javascript
import DeepBase from 'deepbase';
import { resolvePath } from 'deepbase/path';

const dataPath = resolvePath(import.meta.url, './data');

// Backward-compatible syntax - uses JSON driver by default
const db = new DeepBase({ path: dataPath, name: 'mydb' });
await db.connect();

await db.set('users', 'alice', { name: 'Alice' });
const alice = await db.get('users', 'alice');
```

Filesystem drivers require an absolute `path`. `resolvePath()` anchors a
relative path to your application module instead of `process.cwd()` or the
installed package location.

### Explicit Driver Usage

```javascript
import DeepBase from 'deepbase';
import { JsonDriver } from 'deepbase-json';

const db = new DeepBase(new JsonDriver({ path: '/var/lib/myapp/data' }));
await db.connect();

await db.set('users', 'alice', { name: 'Alice' });
const alice = await db.get('users', 'alice');
```

## Additional Drivers

The JSON driver (`deepbase-json`) is included automatically. Install additional drivers as needed:

- [`deepbase-sqlite`](https://www.npmjs.com/package/deepbase-sqlite) - SQLite embedded database
- [`deepblood`](https://www.npmjs.com/package/deepblood) - Embedded single-file database with a native engine, usable alone or as a driver (experimental)
- [`deepbase-indexeddb`](https://www.npmjs.com/package/deepbase-indexeddb) - IndexedDB for browser environments
- [`deepbase-drizzle`](https://www.npmjs.com/package/deepbase-drizzle) - [Drizzle ORM](https://orm.drizzle.team/) — SQLite, PostgreSQL, MySQL, and other dialects via your Drizzle `db` (default table schema is inferred)
- [`deepbase-mongodb`](https://www.npmjs.com/package/deepbase-mongodb) - MongoDB storage
- [`deepbase-redis`](https://www.npmjs.com/package/deepbase-redis) - Redis Stack storage

### Drizzle Example (PostgreSQL / MySQL / Supabase)

```javascript
import DeepBase from 'deepbase';
import DrizzleDriver from 'deepbase-drizzle';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const db = drizzle({ client: pool });

const store = new DeepBase(new DrizzleDriver({ db, client: pool }));
await store.connect(); // creates table automatically if it does not exist
await store.set('users', 'alice', { name: 'Alice' });
```

Same pattern works with other Drizzle dialects (`mysql2`, SQLite, etc.).  
For Supabase Postgres, use the Supabase connection string in `DATABASE_URL`.  
Optional: set `tableName` if you want a different table than `deepbase_main`.

### Multi-Driver Example

```javascript
import DeepBase from 'deepbase';
import { JsonDriver } from 'deepbase-json';
import MongoDriver from 'deepbase-mongodb';

const db = new DeepBase([
  new MongoDriver({ url: 'mongodb://localhost:27017' }),
  new JsonDriver({ path: '/var/lib/myapp/backup' })
], {
  writeAll: true,           // Write to both drivers
  readFirst: true,          // Read from first available
  failOnPrimaryError: false // Continue if MongoDB fails
});

await db.connect();
```

## Instance Plugins

Register per-instance plugins before `connect()` or the first operation:

```javascript
const plugin = {
  name: 'uppercase-reads',
  async execute(context, next) {
    const value = await next();
    return context.operation === 'get' && typeof value === 'string'
      ? value.toUpperCase()
      : value;
  },
  executeSync(context, next) {
    const value = next();
    return context.operation === 'get' && typeof value === 'string'
      ? value.toUpperCase()
      : value;
  }
};

const db = new DeepBase(driver).use(plugin);
```

`execute(context, next)` middleware runs in registration order. It may call
`next()` once, pass `{ operation, args }` overrides, or return without calling
`next()` to short-circuit the operation. Optional `setup(db)` is synchronous;
optional `dispose(db)` runs in reverse registration order after drivers are
disposed. Async middleware must implement `executeSync` for `getSync()`.

Schema reads and writes use the plugin pipeline. `migrate()`, `syncAll()`, and
direct `getDriver()` access remain raw so stored representations can be copied
without transformation.

Built-in plugins, included in the `deepbase` package:

- [`deepbase/plugins/encryption`](docs/plugins/encryption.md) encrypts the whole document as one ciphertext (Node.js).
- [`deepbase/plugins/links`](docs/plugins/links.md) resolves explicit path links (portable).
- [`deepbase/plugins/search`](docs/plugins/search.md) adds in-memory full-text search with BM25 ranking (portable).

Import each plugin from its own entry point and register it with `.use()`.
Every entry point supports ESM, CommonJS, and TypeScript. Importing the core,
links, or search does not load the encryption plugin.

## Timeout Configuration

Prevent operations from hanging indefinitely with configurable timeouts:

```javascript
import DeepBase from 'deepbase';
import { JsonDriver } from 'deepbase-json';

// Global timeout for all operations
const db = new DeepBase(new JsonDriver({ path: '/var/lib/myapp/data' }), {
  timeout: 5000  // 5 seconds
});

// Different timeouts for reads and writes
const db2 = new DeepBase(new JsonDriver({ path: '/var/lib/myapp/data' }), {
  readTimeout: 3000,   // 3 seconds for reads
  writeTimeout: 10000  // 10 seconds for writes
});

// All operations will timeout if they exceed the limit
try {
  await db.get('some', 'key');
} catch (error) {
  // Error: get() timed out after 5000ms
  console.error(error.message);
}
```

**Timeout Options:**
- `timeout`: Global timeout for all operations (default: `0` = disabled)
- `readTimeout`: Timeout for `get`, `keys`, `values`, `entries` (default: `timeout`)
- `writeTimeout`: Timeout for `set`, `del`, `inc`, `dec`, `add`, `upd` (default: `timeout`)
- `connectTimeout`: Timeout for connection operation (default: `timeout`)

See [TIMEOUT_FEATURE.md](https://github.com/clasen/DeepBase/blob/main/TIMEOUT_FEATURE.md) for detailed documentation.

## Optional Data Schema

DeepBase remains schemaless by default. Pass `schema` as a constructor option to validate future mutations and declare relationships over normal DeepBase paths:

```javascript
import DeepBase, { DeepBaseSchemaError } from 'deepbase';
import { JsonDriver } from 'deepbase-json';

const schema = {
  entities: {
    users: {
      path: ['users', ':id'],
      additionalFields: false,
      fields: {
        name: { type: 'string', required: true },
        profile: {
          type: 'object',
          properties: { active: { type: 'boolean', required: true } }
        }
      }
    },
    posts: {
      path: ['posts', ':id'],
      additionalFields: true,
      fields: {
        title: { type: 'string', required: true },
        authorId: { type: ['string', 'null'], ref: 'users' }
      }
    }
  }
};

const db = new DeepBase(new JsonDriver({ path: '/var/lib/myapp/data', name: 'app' }), { schema });
await db.set('users', 'alice', { name: 'Alice', profile: { active: true } });
await db.set('posts', 'hello', { title: 'Hello', authorId: 'alice' });

await db.validateSchema(); // explicit read-only audit: { valid, errors }
await db.describeSchema(); // deterministic structured model
await db.schemaDiagram();  // Mermaid ER text
```

Supported types are `string`, `number`, `boolean`, `null`, `object`, and `array`. Objects use `properties`; arrays use `items`; omitted `required` means optional. `additionalFields` is required per entity and applies to nested declared objects too. References use the destination entity's final path parameter. Missing destinations and deletion of referenced records throw `DeepBaseSchemaError` before writing any driver.

When no schema is declared, `describeSchema()` infers an editable candidate. Relationships suggested from `*Id` / `*_id` fields are marked `candidate: true` and never enforced. `validateSchema()` requires a declared schema. Enforcement is serialized within one `DeepBase` instance; concurrent writers in other processes require external coordination.

## Querying with `query()`

`db.query(...path)` builds a query over the direct properties of the object stored at a path. Building the chain performs no I/O: the driver runs it when you await a terminal method.

```javascript
const adults = await db
  .query('users')
  .where('age', '>', 18)
  .orderBy('age')
  .skip(10)
  .take(20)
  .select('name')
  .toArray();
// [{ id: 'aB3xK9mL2n', value: { name: 'Alice' } }, ...]
```

Every record keeps the `{ id, value }` shape: `id` is the property key, `value` is the stored value (projected when `select()` is used).

### Chain methods

| Method | Description |
| --- | --- |
| `where(field, operator, value)` | Keep records that match the comparison. Operators: `=`, `==`, `!=`, `<>`, `>`, `>=`, `<`, `<=` and `in`. Several `where()` calls combine with AND. |
| `orderBy(field, direction)` | Order by a field. `direction` is `'asc'` (default) or `'desc'`. |
| `skip(count)` | Drop the first `count` records. |
| `take(count)` | Keep at most `count` records. |
| `select(...fields)` | Project every record to the listed fields (an array of fields works too). No callbacks. |

Terminal methods: `toArray()`, `first()` (returns `null` when nothing matches), `count()` and `any()`.

### Rules

- Steps run in chain order: `take(2).where(...)` filters the first two records, while `where(...).take(2)` filters first and then truncates.
- Without `orderBy()`, records are ordered by key ascending, so pagination stays stable.
- Nested fields use path segments: `where('address.city', '=', 'Rosario')` or `where(['address', 'city'], '=', 'Rosario')`.
- Comparisons are strict, with no type coercion: `where('age', '=', '18')` does not match the number `18`.
- A missing field never matches, not even against `null`. A field stored as `null` matches `where(field, '=', null)`.
- With `orderBy()`, missing fields and `null` sort last in ascending order and first in descending order; ties keep the key order.
- A missing path yields an empty collection. A path whose value is not an object rejects with an error naming the path.
- Arrays and `query()` callbacks are out of scope for v1. `query()` without a path queries the root object.

### Execution cost

Except in `deepblood`, the driver reads the value from its own storage and `evaluateQuery()` filters it in memory. v1 makes no promise about native filtering or field indexes, and only `deepblood` has them:

| Driver | What `query()` reads before evaluating |
| --- | --- |
| `deepbase-json` | the object at the path from the JSON file (refreshed from disk first in `multiProcess` mode) |
| `deepbase-sqlite` | the `key`/`value`/`seq` rows that build the object at the path; a chain that starts with `skip()`/`take()` is answered from the key index, so only the kept records are rebuilt |
| `deepblood` | only the fields that `where()` and `orderBy()` compare, inside the engine, and then the records that remain; large collections get [indexes](https://github.com/clasen/DeepBase/tree/main/packages/deepblood#automatic-indexes) for the fields that `where()` searches by and `orderBy().take()` sorts by, built automatically; steps from the first `select()` on, and comparisons only JavaScript can resolve, run in memory |
| `deepbase-drizzle` | the `key`/`value`/`seq` rows that build the object at the path |
| `deepbase-mongodb` | the document stored under the first path segment, navigating the remaining segments |
| `deepbase-redis` | the Redis key that holds the path root (`SCAN` + `GET` per key when querying the root) |
| `deepbase-redis-json` | the RedisJSON document that holds the path root |
| `deepbase-indexeddb` | the root object from IndexedDB, navigating the path in memory |

Drivers that do not implement `query()` reject with `query() is not supported by <DriverName>`. With the encryption plugin, `query()` reads the whole encrypted document and evaluates the steps over its decrypted copy.

### Native pagination windows

`resolveQueryWindow()` turns a leading run of `skip()`/`take()` into an offset and a limit, and drivers that can address a sub-range of their storage use it. `deepbase-sqlite` reads the key index for that window and rebuilds only the records it keeps; `first()` and `any()` benefit because they are a single-record window. Steps before the window (`where`, `orderBy`, `select`) still force a full read, and the remaining steps run in memory. `deepbase-sqlite` bounds the optimization with `queryWindowMaxRecords` and `queryWindowMaxProbes` and falls back to the generic path when either budget is exceeded, so results never depend on storage order.

## API

### Constructor

```javascript
new DeepBase(drivers, options)
```

**Parameters:**
- `drivers`: Single driver or array of drivers
- `options`:
  - `writeAll` (default: `true`): Write to all drivers
  - `readFirst` (default: `true`): Read from first available
  - `failOnPrimaryError` (default: `true`): Throw on primary failure
  - `lazyConnect` (default: `true`): Auto-connect on first operation
  - `timeout` (default: `0`): Global timeout in ms (0 = disabled)
  - `readTimeout` (default: `timeout`): Timeout for read operations in ms
  - `writeTimeout` (default: `timeout`): Timeout for write operations in ms
  - `connectTimeout` (default: `timeout`): Timeout for connection in ms
  - `schema`: Optional application-owned entity schema

### Methods

#### Connection
- `await db.connect()` - Connect all drivers
- `await db.disconnect()` - Disconnect all drivers

#### Data Operations
- `await db.get(...path)` - Get value at path
- `await db.set(...path, value)` - Set value at path
- `await db.del(...path)` - Delete value at path
- `await db.inc(...path, amount)` - Increment value
- `await db.dec(...path, amount)` - Decrement value
- `await db.add(...path, value)` - Add with auto-generated ID (consistent across all drivers)
- `await db.upd(...path, fn)` - Update with function

#### Queue / Stack Operations
- `await db.pop(...path)` - Remove and return the last item
- `await db.shift(...path)` - Remove and return the first item


#### Query Operations
- `db.query(...path)` - Start a chainable query over the object at path (see [Querying with `query()`](#querying-with-query))
- `await db.keys(...path)` - Get keys at path
- `await db.first(...path)` - Get the first key at path (same driver read order as `get()`)
- `await db.last(...path)` - Get the last key at path (same driver read order as `get()`)
- `await db.values(...path)` - Get values at path
- `await db.entries(...path)` - Get entries at path
- `await db.len(...path)` - Count the number of keys at path

Deleting an index of a stored array removes the element and shifts the rest,
like `Array.prototype.splice`, so `pop()` and `shift()` shrink arrays on every
driver instead of leaving holes (rendered as `null`). Deleting an index the
array does not have does nothing.

#### Schema Operations
- `await db.describeSchema()` - Describe the declared or inferred model as JSON
- `await db.validateSchema()` - Audit all stored data against the declared schema
- `await db.schemaDiagram()` - Generate a Mermaid ER diagram

#### Migration
- `await db.migrate(fromIndex, toIndex, options)` - Migrate data between drivers
- `await db.syncAll(options)` - Sync primary to all others

**Migration Options:**
- `clear` (default: `true`): Clear target driver before migration
- `batchSize` (default: `100`): Progress callback frequency (items between calls)
- `onProgress`: Callback `({ migrated, errors, current }) => {}` for monitoring

**Returns:** `{ migrated, errors }` with counts of successful and failed items.

```javascript
import DeepBase from 'deepbase';
import { JsonDriver } from 'deepbase-json';
import SqliteDriver from 'deepbase-sqlite';

const db = new DeepBase([
  new SqliteDriver({ path: '/var/lib/myapp/data', name: 'mydb' }),  // index 0
  new JsonDriver({ path: '/var/lib/myapp/backup', name: 'mydb' })   // index 1
]);
await db.connect();

// Migrate SQLite → JSON (clears target first)
const result = await db.migrate(0, 1);
console.log(result); // { migrated: 5, errors: 0 }

// Migrate JSON → SQLite (merge, keep existing data)
await db.migrate(1, 0, { clear: false });

// Migrate with progress reporting
await db.migrate(0, 1, {
  batchSize: 10,
  onProgress: ({ migrated, errors, current }) => {
    console.log(`${migrated} migrated | ${errors} errors | current: ${current}`);
  }
});

// Sync primary (index 0) to all other drivers
await db.syncAll();
```

#### Driver Management
- `db.getDriver(index)` - Get specific driver
- `db.getDrivers()` - Get all drivers

## Queue & Stack

Use `add` + `shift` as a **FIFO queue**, or `add` + `pop` as a **LIFO stack**:

```javascript
// FIFO Queue
await db.add('jobs', { task: 'send-email', to: 'alice@example.com' });
await db.add('jobs', { task: 'resize-image', file: 'photo.jpg' });
await db.add('jobs', { task: 'notify', channel: '#general' });

const next = await db.shift('jobs'); // { task: 'send-email', ... }
await db.len('jobs'); // 2

// LIFO Stack
await db.add('undo', { action: 'delete', id: 42 });
await db.add('undo', { action: 'edit', id: 7 });

const last = await db.pop('undo'); // { action: 'edit', id: 7 }
```

In multi-driver mode, `add` generates a single ID shared across all drivers, so `pop` and `shift` stay consistent regardless of the number of backends.

## Creating Custom Drivers

Extend the `DeepBaseDriver` class:

```javascript
import { DeepBaseDriver } from 'deepbase';

class MyDriver extends DeepBaseDriver {
  async connect() { /* ... */ }
  async disconnect() { /* ... */ }
  async get(...args) { /* ... */ }
  async set(...args) { /* ... */ }
  async del(...args) { /* ... */ }
  async inc(...args) { /* ... */ }
  async dec(...args) { /* ... */ }
  async add(...args) { /* ... */ }
  async upd(...args) { /* ... */ }
  async first(...args) { /* optional optimization; fallback exists in base class */ }
  async last(...args) { /* optional optimization; fallback exists in base class */ }
}
```

`DeepBase.first()` / `DeepBase.last()` delegate to each driver's `first()` / `last()` and follow the same read policy as `get()` (`readFirst` order or `Promise.any` mode). `shift()` / `pop()` use these methods, and drivers without overrides still work through the base fallback to `keys()`.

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

See the [encryption plugin documentation](docs/plugins/encryption.md)
for key rotation, error codes, and limits.

## License

MIT - Copyright (c) Martin Clasen
