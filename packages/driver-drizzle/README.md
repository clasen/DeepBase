# deepbase-drizzle

> **Deprecated.** This driver gets no new releases. Version 4.4.1 is the last one and works with `deepbase` 4.x.
> See [how to move the data to SQLite](https://github.com/clasen/DeepBase#deprecated-drivers).

[DeepBase](https://github.com/clasen/DeepBase) driver on top of [Drizzle ORM](https://orm.drizzle.team/). **This package does not depend on any specific database** — you pass a Drizzle `db` built from your dialect (`drizzle-orm/better-sqlite3`, `drizzle-orm/node-postgres`, etc.).

## Install

```bash
npm install deepbase deepbase-drizzle
```

Install your driver separately (e.g. `better-sqlite3`, `pg`, `mysql2`).

`deepbase-drizzle` creates the target table automatically on `connect()` by default.

## API

`DrizzleDriver` expects:

| Option | Purpose |
|--------|---------|
| `db` | `drizzle({ client })` (or equivalent) for your dialect |
| `table` | *(optional)* Custom Drizzle table with **`key`** (PK), **`value`** (text/JSON string), **`seq`** (integer, monotonic insert order) |
| `tableName` | *(optional, default `deepbase_main`)* Used only when `table` is omitted |
| `client` | *(optional)* Underlying handle; if it has `.close()`, it is closed on `disconnect()` |
| `reopen` | *(optional)* Factory returning `{ db, client? }` after a disconnect that cleared `db` — used to reopen file DBs |
| `onDisconnect` | *(optional)* Replaces default close behavior |
| `ensureTable` | *(optional, default `true`)* `true` auto-creates table, `false` disables, function provides custom bootstrap |

If `table` is omitted, the driver infers a default schema from the dialect (`sqlite`, `postgres`, `mysql`) with columns `key`, `value`, `seq`.
Recommended table naming convention: `deepbase_<name>` (for example `deepbase_main`, `deepbase_storybot`) to separate datasets clearly.

## Example: SQLite (better-sqlite3)

```javascript
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import DeepBase from 'deepbase';
import DrizzleDriver from 'deepbase-drizzle';

const sqlite = new Database('app.db');
const db = drizzle({ client: sqlite });

const store = new DeepBase(
  new DrizzleDriver({ db, client: sqlite }),
);
await store.connect(); // creates table automatically if it does not exist
await store.set('user', 'alice', { age: 30 });
```

## Example: PostgreSQL / Supabase

```javascript
import DeepBase from 'deepbase';
import DrizzleDriver from 'deepbase-drizzle';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const db = drizzle({ client: pool });

const store = new DeepBase(new DrizzleDriver({ db, client: pool }));
await store.connect();
await store.set('users', 'alice', { name: 'Alice' });
```

The monorepo tests use [`test/sqlite-fixture.js`](test/sqlite-fixture.js) (`createSqliteDrizzleDriver`) as a **dev-only** helper; it is not part of the published API.

## Semantics

- Same nested-key behavior as `deepbase-sqlite` (dot paths, indexed descendant ranges on SQLite-family dialects, `seq` for stable `Object.keys` / `shift` / `pop`).
- `first()` / `last()` are implemented with ordered boundary queries and keep the same key order contract as `keys()`.
- Upserts: new rows get `seq = MAX(seq)+1`; updates to an existing `key` only change `value` (`seq` unchanged).
- Automatic schema setup creates an index on `seq` so sequence allocation and ordered reads do not scan the full table.

### `query()`

`db.query(...path)` reads the object at that path, rebuilds it from its rows, and evaluates `where` / `orderBy` / `skip` / `take` / `select` in memory. Version 1 pushes no filters into the SQL dialect and uses no index, so a query costs one full read of the queried object. Terminals (`toArray`, `first`, `count`, `any`) return records shaped `{ id, value }`, where `id` is the property name and `value` the stored value.

## Benchmarks

Repo benchmarks build SQLite via the test fixture; your app wires whatever Drizzle dialect you use.

```bash
bun run bench:drizzle
```
