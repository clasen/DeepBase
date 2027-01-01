# 🌳 DeepBase

**The ultimate multi-driver persistence system for Node.js**

DeepBase is a powerful, flexible database abstraction that lets you use multiple storage backends with a single, intuitive API. Write once, persist everywhere.

## ✨ Features

- 🔌 **Driver-based architecture**: Plug and play different storage backends
- 🔄 **Multi-driver support**: Use multiple backends simultaneously with priority fallback
- 📦 **Modular packages**: Install only what you need
- 🚀 **Built-in migration**: Easy data migration between drivers
- 🛡️ **Automatic fallback**: System continues working even if primary driver fails
- 🌍 **Cross-platform**: Works on Node.js, Bun, Deno (with appropriate drivers)
- 🔒 **Concurrency-safe**: Race condition protection for all concurrent operations
- ⏱️ **Timeout support**: Configurable timeouts to prevent hanging operations

## 📦 Packages

DeepBase is split into modular packages:

- **`deepbase`** - Core library (includes `deepbase-json` as dependency)
- **`deepbase-json`** - JSON filesystem driver (no external DB dependencies!)
- **`deepbase-sqlite`** - SQLite driver (embedded database, ACID compliant)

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

`path` is required and must be absolute. `resolvePath()` anchors a relative
path to your application module instead of `process.cwd()` or the installed
package location.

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

- `await db.connect()` - Connect all drivers
- `await db.disconnect()` - Disconnect all drivers
- `await db.get(...path)` - Get value at path
- `await db.set(...path, value)` - Set value at path
- `await db.del(...path)` - Delete value at path
- `await db.inc(...path, amount)` - Increment numeric value
- `await db.dec(...path, amount)` - Decrement numeric value
- `await db.add(...path, value)` - Add item with auto-generated ID
- `await db.upd(...path, fn)` - Update value with function
- `await db.keys(...path)` - Get keys at path
- `await db.first(...path)` - Get first key at path (same order as `keys()`)
- `await db.last(...path)` - Get last key at path (same order as `keys()`)
- `await db.values(...path)` - Get values at path
- `await db.entries(...path)` - Get entries at path
- `db.query(...path)` - Chain a query over the object at path (`where`, `orderBy`, `skip`, `take`, `select`) and run it with `toArray()`, `first()`, `count()` or `any()`

`query()` reads the object at the path with `get()` and evaluates the chain in
memory, so it walks the object already read: v1 pushes no filters to the driver
and uses no indexes. Terminals resolve to `{ id, value }` records, where `id` is
the property name and `value` the stored value.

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

**SQLite Driver**: Uses native SQLite transactions for atomic operations
```javascript
// 100 concurrent increments = exactly 100 (no race conditions)
await Promise.all(
  Array.from({ length: 100 }, () => db.inc('counter', 1))
);
```

**JSON Driver**: Uses operation queue to serialize writes
```javascript
// Concurrent updates are safe - no data loss
await Promise.all([
  db.upd('account', acc => ({ ...acc, balance: acc.balance + 50 })),
  db.upd('account', acc => ({ ...acc, lastAccess: Date.now() }))
]);
```

See [`examples/08-concurrency-safe.js`](https://github.com/clasen/DeepBase/blob/main/examples/08-concurrency-safe.js) for detailed examples.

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

See [`examples/09-timeout.js`](https://github.com/clasen/DeepBase/blob/main/examples/09-timeout.js) for examples and [`TIMEOUT_FEATURE.md`](https://github.com/clasen/DeepBase/blob/main/TIMEOUT_FEATURE.md) for detailed documentation.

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

No external dependencies required - embedded database!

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

See the [encryption plugin documentation](../core/docs/plugins/encryption.md)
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
2026-12-31:

| Operations per second | JSON | SQLite | deepblood |
|---|---:|---:|---:|
| Sequential write | 130 | 52,000 | 125,000 |
| Concurrent write | 130 | 178,000 | 545,000 |
| Sequential read | 607,000 | 99,800 | 395,000 |
| Increment | 130 | 66,700 | 176,000 |
| Update | 130 | 27,800 | 124,000 |
| Delete | 120 | 69,200 | 196,000 |
| Queue (`add()` + `shift()`) | 130 | 35,000 | 112,000 |
| `query().where()` | 82 | 20 | 230 |
| Peak memory | 131 MB | 203 MB | 112 MB |

- **JSON** keeps the data in memory, so it reads fastest. Every write saves the
  whole file, so writes slow down as the data grows: about 1,000/s with 1,000
  records and 130/s with 10,000.
- **SQLite** keeps its write speed as the data grows and runs wherever Node.js
  22.16+ or Bun does.
- **deepblood** is the fastest at writing and querying. It is experimental and
  covers macOS arm64 and glibc Linux. After a few repeated queries it also builds
  [indexes](https://github.com/clasen/DeepBase/blob/main/packages/deepblood/README.md#automatic-indexes).

IndexedDB runs in the browser, so it is not in the table. Run
`bun run bench:compare` to repeat the measurement.

See the [Benchmark Results](https://github.com/clasen/DeepBase/blob/main/BENCHMARK_RESULTS.md)
for more measurements. Results vary by hardware, dataset, durability settings, and workload.

For more information, visit [GitHub](https://github.com/clasen/DeepBase)
