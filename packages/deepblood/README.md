# deepblood

Embedded database with the [DeepBase](https://github.com/clasen/DeepBase) API. It
keeps everything in one file, like SQLite, and its storage engine is written in
[Blood](https://github.com/anomalyco/blood). One package holds the client and
the compiled engine: there is no server to run.

> **Experimental.** Blood is a pre-alpha language and the engine runs inside the
> Node.js process. Keep backups of data you cannot lose.

## Installation

```bash
npm install deepblood
```

npm, pnpm and Bun also install `deepbase`, a peer dependency. If your package
manager does not, or your project imports `deepbase` itself, install both:
`npm install deepbase deepblood`.

It needs Node.js 22.16 or later, or Bun. The package includes native binaries for
macOS arm64 and glibc Linux (x64, arm64), with nothing to compile. Alpine,
Windows and Intel Macs are not supported: the import fails with code
`DEEPBLOOD_UNSUPPORTED_PLATFORM`.

## Usage

```javascript
import DeepBlood from 'deepblood';

const db = new DeepBlood({ path: `${import.meta.dirname}/data`, name: 'mydb' });

await db.set('users', 'alice', { name: 'Alice', age: 30 });
await db.query('users').where('age', '>=', 18).orderBy('name').take(10).toArray();
```

`DeepBlood` is a `DeepBase`, so every method, plugin and schema works on it.

## Options

```javascript
new DeepBlood({
  path: '/var/lib/myapp/data', // Required absolute directory
  name: 'default',             // File name, without .dblood
  durability: 'balanced',      // 'fast' | 'balanced' | 'safe'
  busyTimeoutMs: 5000,         // Wait per attempt to get the write lock
  busyRetry: {
    maxAttempts: 2,            // Total attempts per transaction
    baseDelayMs: 25,           // Exponential backoff base
    maxDelayMs: 250,           // Backoff cap
  },
  autoIndex: true,             // Index the fields that queries search by
  nidAlphabet: 'ABC...',       // Alphabet for generated ids
  nidLength: 10,               // Length of generated ids
});
```

A second argument takes the DeepBase options, such as `schema` and `timeout`.
To combine deepblood with other drivers, pass `BloodDriver`, which takes the
same options, to a `DeepBase`:

```javascript
import DeepBase from 'deepbase';
import { BloodDriver } from 'deepblood';

const db = new DeepBase([new BloodDriver({ path }), otherDriver]);
```

| `durability` | A process crash | A power cut |
|---|---|---|
| `fast` | Loses nothing committed | Can damage the file |
| `balanced` | Loses nothing committed | Can lose the latest commits |
| `safe` | Loses nothing committed | Loses nothing committed |

## Queries

`where()`, `orderBy()`, `skip()` and `take()` run inside the engine, which reads
the fields it compares straight from the stored bytes and only builds the
records that remain. The chain runs in JavaScript from the first
`select()` on, and entirely when only JavaScript can give the exact result,
such as `orderBy()` over a field that mixes numbers and strings.

### Automatic indexes

A `where()`, or an `orderBy()` that a `take()` follows, visits every record of
the collection until its field has an index. deepblood builds one by itself, in
the file, after about 16 queries that read 10,000 records or more to keep a
small part of them. Reads go on meanwhile, and
writes wait: 0.13 s with 1,000,000 records. Results never depend on whether
there is an index.

| Query | Records | Visiting every record | With an index |
|---|---:|---:|---:|
| `where('id', '=', x)` | 100,000 | 3.5 ms | 0.006 ms |
| | 1,000,000 | 33 ms | 0.007 ms |
| `orderBy('score', 'desc').take(10)` | 100,000 | 4.4 ms | 0.012 ms |
| | 1,000,000 | 42 ms | 0.009 ms |

- Indexes serve `=`, `in`, `>`, `>=`, `<` and `<=`, on fields of any depth, in
  the `where()` steps that open the chain. `!=` does not use them.
- They also serve the first `orderBy()` when `take()` comes next, or `skip()`
  and then `take()`. With `where()` steps on other fields, that helps unless
  very few records pass them. A field that mixes types is sorted without one.
- `set()` costs the same with indexes. They catch up when the log is folded into
  the file, and until then a query also looks through the log, which takes up to
  0.5 ms, or 1.7 ms when it sorts.
- Each one adds to the file: 28% for a numeric field in records of eight fields.
- A collection has four at most. One whose upkeep outweighs its use is dropped.
- With `autoIndex: false` none is built, and `vacuum()` removes those the file
  has.

## Concurrency

Several processes on one machine can use the same file. Readers never wait for
a writer. Writers take turns, and one that cannot get the lock rejects with
code `DEEPBLOOD_BUSY` once its retries run out. The file must be on a local
disk, and every process has to run the same version of deepblood.

Writes issued together share a transaction, up to 1,000 at a time, and a write
that throws rejects alone:

```javascript
await Promise.all(users.map(user => db.set('users', user.id, user)));
```

## Maintenance

```javascript
const driver = db.getDriver(0);

await driver.checkIntegrity();                  // 'ok', or what is damaged
await driver.backup('/backups/mydb.dblood');    // Verified copy, taken while in use
await driver.vacuum();                          // Smallest possible file
await driver.checkpoint();                      // Fold the log into the file
```

While a database is open, `mydb.dblood-wal` and `mydb.dblood-shm` sit next to
it. The last connection to close removes them, so call `disconnect()` before
copying the file by hand, or use `backup()`.

## Errors

| Code | Meaning |
|---|---|
| `DEEPBLOOD_BUSY` | Another process held the write lock for too long |
| `DEEPBLOOD_CORRUPT` | The file is damaged, or is not a deepblood database. Reads do not verify checksums, so use `checkIntegrity()` to rule out damage |
| `DEEPBLOOD_FAULT` | The engine stopped on an internal check. The driver reloads from the file and stays usable |
| `DEEPBLOOD_BACKUP_CORRUPT` | The copy did not verify |
| `DEEPBLOOD_IO` | The system refused a file operation |
| `DEEPBLOOD_VALUE` | The value is nested more than 2,000 levels deep |

## Moving from deepbase-sqlite

The file formats differ. Copy the data with `migrate()`:

```javascript
const db = new DeepBase([new SqliteDriver({ path, name }), new BloodDriver({ path, name })]);
await db.connect();
await db.migrate(0, 1);
```

Two behaviors differ:

- `get('')` returns what is stored under the empty key, while `deepbase-sqlite`
  returns the whole database.
- A record keeps its place when a field is added to it, as in `deepbase-json`.
  `deepbase-sqlite` moves it to the end, which changes what `first()`, `last()`,
  `shift()` and `pop()` find.

Removing the oldest entry of a group of more than about 250 can still move the
group itself among its siblings. The entries inside keep their order.

## Performance

Against `deepbase-sqlite`, both with the `balanced` guarantee, over collections
of 100,000 and 1,000,000 records of eight fields. Medians of 15 and 5 runs, each
in its own process, on an Apple M4 Max with Node.js 22.23
(`npm run bench:blood`). Disk is blocks in use. Queries run a few times per
process, so none of them has an [index](#automatic-indexes).

| Measure | sqlite, 100k | deepblood, 100k | sqlite, 1M | deepblood, 1M |
|---|---:|---:|---:|---:|
| Sequential write | 49k/s | 207k/s | 46k/s | 201k/s |
| upd() | 37k/s | 112k/s | 41k/s | 101k/s |
| inc() | 49k/s | 211k/s | 34k/s | 205k/s |
| del() | 23k/s | 197k/s | 74k/s | 184k/s |
| Concurrent write (1,000 at once) | 191k/s | 419k/s | 176k/s | 552k/s |
| Concurrent inc() (1,000 at once) | 221k/s | 550k/s | 210k/s | 535k/s |
| Mixed, 75% reads | 163k/s | 496k/s | 71k/s | 472k/s |
| Sequential read, first 1,000 | 150k/s | 293k/s | 127k/s | 277k/s |
| Sequential read, sustained | 232k/s | 950k/s | 215k/s | 807k/s |
| Read of one field | 148k/s | 367k/s | 143k/s | 331k/s |
| Concurrent read | 192k/s | 526k/s | 183k/s | 497k/s |
| query().where(id =) | 6.7/s | 301/s | 0.4/s | 29.1/s |
| query().where(range).where(=) | 6.7/s | 226/s | 0.4/s | 22.1/s |
| query().orderBy().take(10) | 4.6/s | 240/s | 0.3/s | 24.4/s |
| query().skip().take(10) | 1952/s | 76k/s | 2704/s | 15k/s |
| get() of every record | 8.1/s | 17.6/s | 0.5/s | 1.3/s |
| Disk, closed | 21.2 MB | 7.71 MB | 210.2 MB | 96.5 MB |
| Disk, open after writes | 25.3 MB | 11.5 MB | 215.4 MB | 84.6 MB |
| Peak RSS, writing | 115.2 MB | 104.2 MB | 165.4 MB | 134.6 MB |
| Peak RSS, reading | 69.4 MB | 62.5 MB | 87.1 MB | 62.9 MB |
| Peak RSS, querying | 432.4 MB | 63.8 MB | 2749.4 MB | 169.7 MB |
| Private memory, writing | 70.1 MB | 61.9 MB | 86.4 MB | 80.9 MB |
| Private memory, reading | 21.2 MB | 20.5 MB | 21.3 MB | 20.5 MB |
| Private memory, querying | 357.1 MB | 21.3 MB | 2299.5 MB | 58.6 MB |

Where the gain is small or absent:

- The first reads of a process are the slowest with both drivers, and deepblood
  gains less there because the runtime still has to compile its decoder. On Linux
  arm64 the first 1,000 gain 1.33x and sustained reads 3.16x.
- Reading the whole collection costs mostly the creation of its JavaScript
  objects, which no storage format avoids.
- A process that only reads uses the same private memory with both drivers. It
  is the runtime's own.
- On Bun 1.5 speed improves by more than on Node.js, but private memory while
  writing 100,000 records was 51 MB against 47 MB.

[Benchmark Results](https://github.com/clasen/DeepBase/blob/main/BENCHMARK_RESULTS.md#deepblood-against-deepbase-sqlite)
has the Linux and Bun measurements.

## Building from source

Needs Blood 0.0.26, the Node.js headers and Clang 16 or later. Linux arm64 needs
Clang 17, because Clang 16 miscompiles the engine there.

```bash
npm run build -w deepblood
npm run test:engine -w deepblood
npm test -w deepblood
```

`BLOOD`, `CC` and `NODE_INCLUDE` override where the build looks for each.

The released Linux binaries come from Docker, on any machine:

```bash
npm run build:linux -w deepblood
```

## License

MIT
