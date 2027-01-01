---
name: deepbase
description: Instructions for working with DeepBase, a multi-driver persistence library for Node.js. Use when the user needs to store or retrieve data, add persistence to a project, set up a key-value store, work with SQLite/JSON storage, migrate data between backends, handle multi-driver failover, or says things like "save data", "persist data", "I need a database", "store user data", "set up storage", or "integrate DeepBase". Do NOT use for full ORM/relational query needs or raw SQL work.
metadata:
  tags: [nodejs, persistence, database, multi-driver, sqlite, json]
---

# DeepBase

## Overview

DeepBase is a multi-driver persistence system for Node.js that provides a unified API across storage backends (JSON, SQLite, deepblood, IndexedDB). It allows switching or combining backends without changing application code.

**Use this skill when:**
- Adding or integrating persistence into a Node.js project
- Setting up multi-backend storage with automatic failover
- Migrating data between storage drivers
- Working with nested object paths for data access
- Integrating any DeepBase driver package (`deepbase`, `deepbase-sqlite`, `deepblood`, etc.)

**Do NOT use this skill when:**
- The project needs a full ORM or relational query builder (use Prisma, Drizzle, etc.)
- The project requires SQL queries, joins, or complex aggregations
- The task is about browser-only storage without DeepBase (use raw IndexedDB/localStorage)

## Quick Start

### Step 1: Install

```bash
# Core package (includes JSON driver by default)
npm install deepbase

# Optional drivers — install only what you need
npm install deepbase-sqlite       # SQLite built into the runtime (Node.js 22.16+ or Bun)
npm install deepblood             # Embedded native engine (macOS arm64, glibc Linux; experimental)
npm install deepbase-indexeddb    # Browser IndexedDB
```

Check `package.json` first — avoid reinstalling if `deepbase` is already listed.

### Step 2: Create and use a store

```javascript
import DeepBase from 'deepbase';
import { resolvePath } from 'deepbase/path';

// path must be absolute: resolvePath() anchors it to this module
const db = new DeepBase({ path: resolvePath(import.meta.url, './data'), name: 'app' });
// No need to call connect() — lazy connect handles it automatically

await db.set('config', 'theme', 'dark');
const theme = await db.get('config', 'theme'); // 'dark'

await db.disconnect(); // Always disconnect on shutdown
```

### Step 3: Go multi-driver (when resilience is needed)

```javascript
import DeepBase from 'deepbase';
import { resolvePath } from 'deepbase/path';
import { JsonDriver } from 'deepbase-json';
import { SqliteDriver } from 'deepbase-sqlite';

const db = new DeepBase([
  new SqliteDriver({ path: resolvePath(import.meta.url, './data'), name: 'app' }),
  new JsonDriver({ path: resolvePath(import.meta.url, './backup'), name: 'app' })
], {
  writeAll: true,            // Write to all drivers (default: true)
  readFirst: true,           // Read from first available (default: true)
  failOnPrimaryError: false  // Continue if primary fails
});
```

## Imports

```javascript
// ES Modules (recommended)
import DeepBase from 'deepbase';
import { DeepBase, DeepBaseDriver } from 'deepbase';

// CommonJS
const { DeepBase } = require('deepbase');

// Individual drivers
import { JsonDriver } from 'deepbase-json';
import { SqliteDriver } from 'deepbase-sqlite'; // pragma + busyTimeoutMs/busyRetry; same-host multi-process safe
import DeepBlood, { BloodDriver } from 'deepblood'; // DeepBlood = DeepBase + BloodDriver in one
import { IndexedDBDriver } from 'deepbase-indexeddb';

// Built-in plugins (included in deepbase)
import { fullTextSearch } from 'deepbase/plugins/search';
```

## API Reference

All methods are async. Path arguments are variadic strings representing nested keys.

### Data operations

| Method | Signature | Description |
|--------|-----------|-------------|
| `get` | `get(...path)` | Get value at path. Returns `null` if not found. |
| `set` | `set(...path, value)` | Set value at path. Last argument is the value. |
| `del` | `del(...path)` | Delete value at path. |
| `inc` | `inc(...path, amount)` | Increment numeric value. |
| `dec` | `dec(...path, amount)` | Decrement numeric value. |
| `add` | `add(...path, value)` | Add item with auto-generated ID. Returns full path array. |
| `upd` | `upd(...path, fn)` | Atomic update — passes current value to `fn`, stores the return value. |

### Query operations

| Method | Signature | Description |
|--------|-----------|-------------|
| `keys` | `keys(...path)` | Get keys at path (array of strings). |
| `values` | `values(...path)` | Get values at path. |
| `entries` | `entries(...path)` | Get `[key, value]` pairs at path. |
| `pop` | `pop(...path)` | Remove and return the last item. |
| `shift` | `shift(...path)` | Remove and return the first item. |

`del()` on an index of a stored array removes the element and shifts the rest
(`Array.prototype.splice` semantics), so `pop()` and `shift()` shrink arrays on
every driver instead of leaving a `null` behind. Indexes the array does not have
are ignored.
| `query` | `query(...path)` | Start a chainable query over the object at path: `where`, `orderBy`, `skip`, `take`, `select` plus the terminals `toArray`, `first`, `count`, `any`. Returns `{ id, value }` records. |

### Connection

| Method | Description |
|--------|-------------|
| `connect()` | Connect all drivers. Returns `{ connected, total }`. |
| `disconnect()` | Disconnect all drivers. |
| `dispose(options)` | Wait for pending writes, disconnect, and optionally clear memory/release singleton instances. |

### Driver access

| Method | Description |
|--------|-------------|
| `getDriver(index)` | Get driver instance by index (default: 0). |
| `getDrivers()` | Get array of all driver instances. |

### Migration

```javascript
// Migrate data from driver 0 to driver 1
await db.migrate(0, 1, {
  clear: true,       // Clear target first (default: true)
  batchSize: 100,    // Progress callback interval
  onProgress: ({ migrated, errors, current }) => console.log(`${migrated} items`)
});

// Sync primary (index 0) to all other drivers
await db.syncAll({ clear: true });
```

## Constructor Options

```javascript
new DeepBase(drivers, {
  writeAll: true,              // Write to all drivers
  readFirst: true,             // Read from first available driver in order
  failOnPrimaryError: true,    // Throw if primary driver (index 0) fails
  lazyConnect: true,           // Auto-connect on first operation
  timeout: 0,                  // Global timeout in ms (0 = disabled)
  readTimeout: 0,              // Override for read operations
  writeTimeout: 0,             // Override for write operations
  connectTimeout: 0            // Override for connect
});
```

## Driver Configuration

| Driver | Key Options |
|--------|-------------|
| `JsonDriver` | `path` (absolute directory), `name` (filename), `stringify` / `parse` (custom serialization) |
| `SqliteDriver` | `path` (absolute directory), `name` (database filename), `pragma` (`'none'` \| `'safe'` \| `'balanced'` \| `'fast'`, default `'balanced'`), `busyTimeoutMs` (native lock wait ms, default `5000`), `busyRetry` (`{ maxAttempts, baseDelayMs, maxDelayMs }`) |
| `BloodDriver` / `DeepBlood` | `path` (absolute directory), `name` (database filename), `durability` (`'fast'` \| `'balanced'` \| `'safe'`, default `'balanced'`), `busyTimeoutMs`, `busyRetry`, `autoIndex` (default `true`). `DeepBlood` takes the DeepBase options as a second argument |
| `IndexedDBDriver` | `name`, `version` |

### Deprecated drivers

These are not part of DeepBase 5. 4.4.1 is their last version and needs `deepbase` 4.x. Use this table to maintain or migrate code that already has them:

| Package | Driver | Key Options |
|---------|--------|-------------|
| `deepbase-mongodb` | `MongoDriver` | `url`, `database`, `collection` |
| `deepbase-redis` | `RedisDriver` | `url`, `prefix` |
| `deepbase-redis-json` | `RedisDriver` | `url`, `prefix` (requires Redis Stack with RedisJSON module) |
| `deepbase-drizzle` | `DrizzleDriver` | `db`, `client`, `table` / `tableName` |

To move the data, stay on 4.x (`deepbase@4 deepbase-sqlite@4`), put the old driver at index 0 and `SqliteDriver` at index 1, then call `db.migrate(0, 1)`. It replaces what the target holds. Afterwards remove the old driver and upgrade every `deepbase*` package to 5 together; the SQLite file needs no changes.

## Rules for Agents

Follow these rules when generating DeepBase code:

1. **Check before installing.** Verify `package.json` for existing `deepbase` dependency before running `npm install`.
2. **Use the official API.** Never manipulate driver internals or the underlying JSON/SQLite storage directly. Always go through `db.get()`, `db.set()`, etc., or the documented driver methods reached via `getDriver(index)` (e.g. `backup()`).
3. **Prefer lazy connect.** Do not call `db.connect()` explicitly unless you need the `{ connected, total }` result. Lazy connect handles it automatically.
4. **Always `disconnect()` on shutdown.** It releases the files and connections that the drivers hold.
5. **Use `add()` for auto-IDs.** Do not manually generate IDs with nanoid/uuid — `add()` returns the full path array including the generated ID.
6. **Spread the path from `add()`.** The return value is an array: use `await db.get(...userPath)` to retrieve the added item.
7. **Use `upd()` for atomic changes.** When modifying existing values based on their current state, use `upd()` instead of `get()` + `set()` to avoid race conditions.
8. **Set `failOnPrimaryError: false` for resilient setups.** When using multi-driver for fault tolerance, disable this so operations continue via fallback drivers.
9. **Use environment variables for secrets.** Never hardcode encryption passwords or connection strings in source code.
10. **Do not add a deprecated driver.** `deepbase-mongodb`, `deepbase-redis`, `deepbase-redis-json` and `deepbase-drizzle` do not work with DeepBase 5. Suggest `deepbase-sqlite` for local data.
11. **SQLite same-host writers are safe by default.** Multiple processes may open the same `.db` file; writers wait/retry via `BEGIN IMMEDIATE` + `busyTimeoutMs` / `busyRetry`. Keep one writer process per host when contention is sustained.
12. **Never put SQLite on NFS or share one file across hosts.** WAL requires a local filesystem on a single host. For multi-host writers, use a client-server database (Postgres, MongoDB, Redis) with its own client instead.
13. **Stop old SQLite writers before upgrading.** Do not run old in-memory-seq binaries and new SQL-seq binaries against the same file at once.
14. **Do not add `better-sqlite3` for `deepbase-sqlite`.** The driver uses the runtime's `node:sqlite`, and maintenance lives on the driver: `backup()`, `checkIntegrity()`, `vacuum()`, `checkpoint()`.
15. **Prefer `query()` over manual filtering.** Use `db.query(...path).where(...)` instead of `values()` plus `Array.filter()`. Remember it evaluates in memory on every driver except `deepblood` (which filters in its engine and indexes large collections by itself), it only covers objects (arrays are out of v1), and the encryption plugin rejects it.
16. **Install `deepbase` next to `deepblood` when using `BloodDriver`.** It is a peer dependency, and both must share one copy: a driver from another copy is not recognized. `deepblood` is experimental, so suggest `backup()` and do not pick it for Alpine, Windows or Intel Macs.
17. **Use the search plugin for text search.** Reach for `fullTextSearch()` instead of `query()` plus `includes()` or regexes. Register it before any other middleware plugin (such as encryption), and call `rebuild()` after `migrate()`, `syncAll()`, or direct driver writes.

## Examples

**Example 1: Adding a simple persistent store to a new project**
User says: "I need to persist user settings in my Node.js app."
Actions: Install `deepbase`, create a `DeepBase` instance with `JsonDriver`, use `set`/`get` for nested keys.
Result: A `./data/settings.json` file managed transparently via the DeepBase API.

**Example 2: Multi-driver setup with SQLite primary and JSON fallback**
User says: "I want SQLite as my main database but with a readable JSON backup in case it fails."
Actions: Create `DeepBase` with `[SqliteDriver, JsonDriver]`, set `writeAll: true` and `failOnPrimaryError: false`.
Result: All writes go to both drivers; reads use SQLite first and fall back to JSON silently.

**Example 3: Migrating data from JSON to SQLite**
User says: "I want to move my existing JSON data into SQLite."
Actions: Create `DeepBase` with both drivers loaded, call `db.migrate(0, 1, { clear: true })`.
Result: All data is transferred from the JSON file to the SQLite database.

**Example 4: Auto-ID collection**
User says: "I want to store multiple users with unique IDs automatically."
Actions: Use `db.add('users', { name, email })`, capture the returned path array, use `db.get(...path)` to retrieve.
Result: Each user gets a nanoid-based key under `users`.

## Common Tasks

### Store and retrieve nested data

```javascript
await db.set('users', 'alice', { name: 'Alice', age: 30 });
await db.set('users', 'alice', 'email', 'alice@example.com');
const user = await db.get('users', 'alice');
// { name: 'Alice', age: 30, email: 'alice@example.com' }
```

### Add items with auto-generated IDs

```javascript
const userPath = await db.add('users', { name: 'Bob', email: 'bob@example.com' });
// userPath = ['users', 'aB3xK9mL2n']
const user = await db.get(...userPath);
```

### Increment/decrement counters

```javascript
await db.set('stats', 'views', 0);
await db.inc('stats', 'views');      // 1
await db.inc('stats', 'views', 10);  // 11
await db.dec('stats', 'views', 5);   // 6
```

### Atomic update

```javascript
await db.upd('user', 'name', name => name.toUpperCase());
```

### Iterate over collections

```javascript
const userKeys = await db.keys('users');
const userList = await db.values('users');
const userEntries = await db.entries('users'); // [[id, data], ...]
```

### Query collections

```javascript
const adults = await db
  .query('users')                       // no path = root object; arrays are out of v1
  .where('age', '>', 18)                // =, !=, >, >=, <, <=, in; several where() = AND
  .where('address.city', '=', 'Rosario')
  .orderBy('age', 'desc')               // 'asc' by default; missing/null sort last ascending
  .skip(10)
  .take(20)
  .select('name', 'address.city')       // list of fields, no callbacks
  .toArray();                           // [{ id: 'u1', value: { name: 'Ana', address: {...} } }]

await db.query('users').where('age', '=', 18).first(); // record or null
await db.query('users').count();
await db.query('users').any();
```

Building the chain performs no I/O; terminal methods run it through the current read policy (`readFirst`, `readTimeout`, read hooks). Steps run in chain order and, without `orderBy()`, records are ordered by key ascending. Comparisons are strict, missing fields never match (not even `null`), a missing path returns an empty collection, and a path that does not hold an object rejects naming the path. The JSON and IndexedDB drivers read the stored object and evaluate in memory. `deepblood` filters and sorts in its engine and builds field indexes by itself (`autoIndex: false` turns them off). `deepbase-sqlite` filters an opening `where()` inside SQLite, and with `autoIndex: true` it indexes the fields searched most (off by default: one index halves `set()` speed; `vacuum()` without `autoIndex` removes them). It also answers a chain that *starts* with `skip()`/`take()` (including `first()`/`any()`) from the key index and rebuilds only the kept records, bounded by the driver's `queryWindowMaxRecords`/`queryWindowMaxProbes` budgets. The encryption plugin rejects `query()`.

### Full-text search

```javascript
import { fullTextSearch } from 'deepbase/plugins/search';

const search = fullTextSearch({
  indexes: {
    posts: { path: ['posts'], fields: ['title', 'body', 'author.name'], tags: ['tags'] },
  },
});
const db = new DeepBase(driver).use(search); // before encryption or other middleware

const hits = await search.query('posts', 'busqueda deepbase', {
  limit: 10,
  prefix: true,                         // last term also matches longer terms
  tags: { tags: ['node'] },             // whole values; every requested tag must match
});                                     // [{ key, path, score }], best score first
const post = await db.get(...hits[0].path);

await search.query('posts', '', { tags: { tags: 'node' } }); // tags only: score 0, key order
await search.rebuild();                 // after migrate(), syncAll() or direct driver writes
```

The index lives in memory, ranks with BM25, and ignores case and accents. Every text term must match. It builds on the first query and then re-reads only the records that writes touched, so writes cost nothing extra. `path` can point at nested collections such as `['users', id, 'notes']`. Fields in `tags` match whole values and do not take part in text matching unless they are also listed in `fields`.

### Pop/shift from collections

```javascript
const last = await db.pop('queue');    // Remove and return last item
const first = await db.shift('queue'); // Remove and return first item
```

### Custom JSON serialization (circular references)

```javascript
import DeepBase from 'deepbase';
import { resolvePath } from 'deepbase/path';
import { JsonDriver } from 'deepbase-json';
import { stringify, parse } from 'flatted';

const db = new DeepBase(new JsonDriver({
  path: resolvePath(import.meta.url, './data'),
  name: 'circular',
  stringify,
  parse
}));
```

### Transform sensitive fields in the JSON memory cache

`JsonDriver` accepts synchronous `encodeForMemory(value, path)` and
`decodeFromMemory(value, path)` hooks. Recursively preserve object keys so
non-sensitive paths remain queryable:

```javascript
const secrets = new Set(['privateKey', 'mnemonic']);
const transform = (value, path, secretFn) => {
  if (secrets.has(path.at(-1))) return secretFn(value);
  if (Array.isArray(value)) return value.map((v, i) => transform(v, [...path, String(i)], secretFn));
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, transform(v, [...path, k], secretFn)])
  );
  return value;
};

const db = new DeepBase(new JsonDriver({
  path: resolvePath(import.meta.url, './data'),
  name: 'secrets',
  encodeForMemory: (value, path) => transform(value, path, seal),
  decodeFromMemory: (value, path) => transform(value, path, unseal)
}));

await db.dispose({ clearMemory: true, releaseInstance: true });
```

Hooks receive defensive copies; throw on transform/authentication failure.

### Three-tier architecture

```javascript
const db = new DeepBase([
  new SqliteDriver({ path: '/var/lib/myapp/data', name: 'app' }),  // Primary
  new JsonDriver({ path: '/var/lib/myapp/backup', name: 'app' }),  // Backup
  new JsonDriver({ path: '/mnt/backup/myapp', name: 'app' })       // Copy on another disk
], { writeAll: true, failOnPrimaryError: false });
```

### Extend with a custom driver

```javascript
import { DeepBaseDriver } from 'deepbase';

class MyDriver extends DeepBaseDriver {
  async connect() { /* ... */ this._connected = true; }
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

All methods listed in `DeepBaseDriver` must be implemented. `keys()`, `values()`, `entries()` have default implementations that call `get()`.

## Troubleshooting

- **`All drivers must extend DeepBaseDriver`** — Ensure all drivers in the array are proper driver instances, not plain objects.
- **Operation timed out** — Increase `timeout`, `readTimeout`, or `writeTimeout` in the constructor options.
- **A driver fails to connect silently** — Set `failOnPrimaryError: true` (default) to surface connection errors, or check `connect()` return value for `{ connected, total }`.
- **Data not synced across drivers** — Ensure `writeAll: true` (default). For existing data, use `db.migrate()` or `db.syncAll()`.
- **Stale reads after failover** — The fallback driver may have older data. Use `db.syncAll()` after the primary recovers.
- **`SQLITE_BUSY` / `database is locked`** — Another writer held the SQLite lock longer than the retry budget. Confirm one local filesystem (not NFS), look for long migrations/external SQLite tools, then raise `busyTimeoutMs` / `busyRetry.maxAttempts` only for transient contention. Sustained multi-writer load needs a client-server DB.
- **DeepBase timeout did not stop a SQLite write** — `Promise.race()` ignores the original promise; `node:sqlite` waits synchronously up to `busyTimeoutMs` and cannot be interrupted by `writeTimeout`. Bound lock waits on `SqliteDriver`, not only on DeepBase timeouts.
- **`DEEPBLOOD_BUSY`** — Another process held the write lock longer than the retry budget. Same remedies as `SQLITE_BUSY`.
- **`DEEPBLOOD_UNSUPPORTED_PLATFORM`** — `deepblood` has no binary for the system. Use `deepbase-sqlite` there.

## SqliteDriver

### Pragma modes

`SqliteDriver` accepts a `pragma` option that controls performance vs. durability:

| Mode | When to use |
|------|-------------|
| `none` | Opening a database created by an older version of the driver (no WAL, no `WITHOUT ROWID`) |
| `safe` | Apps where data integrity matters more than speed (WAL + `synchronous=FULL`) |
| `balanced` *(default)* | Recommended for most apps — fast writes with WAL + `synchronous=NORMAL` |
| `fast` | Maximum throughput — risk of data loss on OS crash (`synchronous=OFF`) |

Lock waiting is configured separately via `busyTimeoutMs` (also applies to `pragma: 'none'`).

```javascript
const dataPath = resolvePath(import.meta.url, './data');

// Default (balanced) — just omit pragma
new SqliteDriver({ path: dataPath, name: 'app' })

// Explicit mode
new SqliteDriver({ path: dataPath, name: 'app', pragma: 'fast' })

// Tune transient same-host writer contention
new SqliteDriver({
  path: dataPath,
  name: 'app',
  busyTimeoutMs: 5000,
  busyRetry: { maxAttempts: 2, baseDelayMs: 25, maxDelayMs: 250 },
})
```

Defaults: `busyTimeoutMs: 5000`, `busyRetry: { maxAttempts: 2, baseDelayMs: 25, maxDelayMs: 250 }` (~two native waits plus short async backoff).

### Multi-process concurrency (same host)

There is **no object singleton** anymore. Each `SqliteDriver` owns an independent connection and lifecycle; disconnecting one instance does not close another.

Same-host writers are coordinated by SQLite:

1. Writes use `BEGIN IMMEDIATE` (lock acquired before reads/callbacks).
2. Contending writers wait up to `busyTimeoutMs` per attempt.
3. Failed busy transactions retry with exponential backoff (`busyRetry`).
4. Exhausted budget surfaces `SQLITE_BUSY`.

Reads can proceed while another process writes (WAL). SQLite still allows **only one writer at a time**.

```javascript
// Process A and Process B may both open the same file safely on one host
const db = new DeepBase(new SqliteDriver({ path: dataPath, name: 'app' }));
await db.set('counter', 0);
await db.inc('counter', 1); // waits/retries if the other process holds the write lock
```

Limits:

- Same host + local disk only — not NFS, not multi-host shared files.
- Native lock waits block that Node.js thread for up to `busyTimeoutMs`.
- For sustained write contention or multi-host writers, use a client-server database (Postgres, MongoDB, Redis) with its own client.

### Maintenance

`SqliteDriver` exposes maintenance on the driver itself, so the app needs no SQLite package or connection of its own.

```javascript
const driver = db.getDriver(0);

const status = await driver.checkIntegrity();  // 'ok', or SQLite's description of the damage
await driver.backup('./backups/app-2026-07-28.db');
await driver.vacuum();
await driver.checkpoint('TRUNCATE');           // PASSIVE (default) | FULL | RESTART | TRUNCATE
```

`checkIntegrity()` and `backup()` open the existing source with a temporary connection in `mode=rw`, which refuses to create a missing file, so they never create, migrate, or change PRAGMAs on it. `backup()` creates destination parent directories, writes an online copy, verifies it with `integrity_check`, and resolves with the destination path. It rejects with code `DEEPBASE_SQLITE_BACKUP_CORRUPT` if the copy fails to verify, leaving the bad file on disk for inspection — so a restore routine must never pick a backup by timestamp alone. The copy is consistent with concurrent writes and does not block the driver's write queue.

`vacuum()` and `checkpoint()` take the write lock, queue behind the driver's own writes, and should run when the app is idle. `checkpoint()` rejects with `DEEPBASE_SQLITE_NOT_WAL` under `pragma: 'none'` (rollback journal, no WAL).

Retention, rotation and scheduling belong to the application, not the driver.

### Schema / `seq`

`seq` is assigned in SQL (`MAX(seq)+1`) under the write lock and indexed for fast ordering. Schema setup is intentionally minimal: create the table, add `seq` when a legacy DB lacks it, and create a non-unique index. Existing `seq` values are never renumbered; historical ties remain stable through `ORDER BY seq, key`.

When upgrading from an older DeepBase that used an in-memory sequence counter: **stop all old writer processes before starting the new version**. Do not mix old and new allocators during a rolling deploy.

Benchmark gains of `balanced` vs `none`: **+1772%** write, **+2187%** batch write, **29% smaller** disk (compacted). All modes pass the full test suite.

## References

- Repository: https://github.com/clasen/DeepBase
- npm: https://www.npmjs.com/package/deepbase
- Examples: `examples/` directory in the repository (01 through 12)
- Monorepo packages: `packages/core`, `packages/driver-json`, `packages/driver-sqlite`, `packages/deepblood`, `packages/driver-indexeddb`
