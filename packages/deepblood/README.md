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
records that remain. There are no indexes: a `where()` still visits every
record of the collection. The chain runs in JavaScript from the first
`select()` on, and entirely when only JavaScript can give the exact result,
such as `orderBy()` over a field that mixes numbers and strings.

## Concurrency

Several processes on one machine can use the same file. Readers never wait for
a writer. Writers take turns, and one that cannot get the lock rejects with
code `DEEPBLOOD_BUSY` once its retries run out. The file must be on a local
disk.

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
(`npm run bench:blood`). Disk is blocks in use.

| Measure | sqlite, 100k | deepblood, 100k | sqlite, 1M | deepblood, 1M |
|---|---:|---:|---:|---:|
| Sequential write | 44k/s | 203k/s | 40k/s | 199k/s |
| upd() | 34k/s | 102k/s | 38k/s | 92k/s |
| inc() | 44k/s | 196k/s | 31k/s | 197k/s |
| del() | 21k/s | 195k/s | 66k/s | 196k/s |
| Concurrent write (1,000 at once) | 179k/s | 391k/s | 162k/s | 536k/s |
| Concurrent inc() (1,000 at once) | 203k/s | 507k/s | 203k/s | 465k/s |
| Mixed, 75% reads | 143k/s | 423k/s | 62k/s | 397k/s |
| Sequential read | 136k/s | 252k/s | 115k/s | 243k/s |
| Read of one field | 137k/s | 318k/s | 128k/s | 306k/s |
| Concurrent read | 173k/s | 420k/s | 160k/s | 410k/s |
| query().where(id =) | 6.1/s | 285/s | 0.4/s | 28.7/s |
| query().where(range).where(=) | 6.0/s | 202/s | 0.4/s | 19.6/s |
| query().orderBy().take(10) | 4.0/s | 236/s | 0.2/s | 24.1/s |
| query().skip().take(10) | 1852/s | 48k/s | 2597/s | 15k/s |
| get() of every record | 7.2/s | 9.3/s | 0.4/s | 1.0/s |
| Disk, closed | 21.2 MB | 7.71 MB | 210.2 MB | 96.5 MB |
| Disk, open after writes | 25.3 MB | 11.5 MB | 215.4 MB | 84.7 MB |
| Peak RSS, writing | 115.5 MB | 104.7 MB | 165.6 MB | 136.3 MB |
| Peak RSS, reading | 69.4 MB | 63.1 MB | 87.1 MB | 63.8 MB |
| Peak RSS, querying | 433.3 MB | 68.9 MB | 2748.9 MB | 183.9 MB |
| Private memory, writing | 70.4 MB | 62.2 MB | 86.5 MB | 82.5 MB |
| Private memory, reading | 21.1 MB | 21.4 MB | 21.5 MB | 21.9 MB |
| Private memory, querying | 358.2 MB | 26.9 MB | 2299.3 MB | 72.7 MB |

Where the gain is small or absent:

- Reading the whole collection costs mostly the creation of its JavaScript
  objects, which no storage format avoids.
- A process that only reads uses the same private memory with both drivers. It
  is the runtime's own.
- On Bun 1.5 speed improves by more than on Node.js, but private memory while
  writing 100,000 records was 52 MB against 47 MB.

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
