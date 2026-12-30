# DeepBase Benchmark Results

Measured with DeepBase 3.8.4 on 2026-08-05 and 2026-08-06, except for the `deepblood` section, which has its own date and environment. This report separates results verified in the current checkout from older comparison values that could not be refreshed without external services.

## Executive Summary

- `deepbase-sqlite` avoids full-table descendant scans by using indexed key ranges.
- `deepbase-drizzle` uses the same range strategy for SQLite, LibSQL, and Turso, and creates a non-unique `seq` index during automatic schema setup.
- Drizzle SQLite sequential `set` throughput on a 5,000-write workload improved from approximately 4,867 ops/sec to a five-run median of 14,634 ops/sec (about 3x).
- The current Drizzle query plan uses the primary-key index for descendant operations and a covering `seq` index for `MAX(seq)`.
- On the standard 1,000-operation benchmark, three-run medians were approximately 597,000 cached reads/sec for JSON, 236,000 reads/sec for native SQLite, and 23,700 reads/sec for Drizzle with SQLite.

## Environment

| Component | Version |
|---|---|
| DeepBase | 3.8.4 |
| Node.js | 22.22.2 |
| OS | macOS Darwin 25.5.0 arm64 |
| better-sqlite3 | 11.10.0 |
| Drizzle ORM | 0.36.4 |
| SQLite profile | `balanced` (WAL, `synchronous=NORMAL`) |

Results are local measurements and will vary with hardware, filesystem, database size, warm-up state, and background load.

## deepblood against deepbase-sqlite

Measured on 2026-12-29 with DeepBase 4.1.6 on an Apple M4 Max. Both drivers use
the `balanced` guarantee over a collection of 100,000 records of eight fields.
Every sample runs in its own process, and the order of the drivers alternates.
Medians of 15 runs on Node.js 22.23 and 9 on the other two. Linux is arm64 with
Node.js 22.24 in Docker, on a volume of its own. "Gain" is how many times faster
or smaller deepblood is; below 1.0x, `deepbase-sqlite` wins.

| Measure | sqlite, macOS | deepblood, macOS | Gain | sqlite, Linux | deepblood, Linux | Gain | sqlite, Bun 1.5 macOS | deepblood, Bun 1.5 macOS | Gain |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Sequential write | 49k/s | 207k/s | 4.21x | 44k/s | 228k/s | 5.16x | 28k/s | 300k/s | 10.63x |
| upd() | 37k/s | 112k/s | 3.02x | 34k/s | 111k/s | 3.25x | 29k/s | 173k/s | 6.04x |
| inc() | 49k/s | 211k/s | 4.33x | 44k/s | 220k/s | 4.98x | 37k/s | 304k/s | 8.12x |
| del() | 23k/s | 197k/s | 8.62x | 17k/s | 222k/s | 12.71x | 15k/s | 208k/s | 13.55x |
| Concurrent write (1,000 at once) | 191k/s | 419k/s | 2.19x | 193k/s | 378k/s | 1.95x | 227k/s | 944k/s | 4.16x |
| Concurrent inc() (1,000 at once) | 221k/s | 550k/s | 2.49x | 215k/s | 416k/s | 1.94x | 141k/s | 713k/s | 5.06x |
| Mixed, 75% reads | 163k/s | 496k/s | 3.05x | 185k/s | 417k/s | 2.26x | 148k/s | 643k/s | 4.34x |
| Sequential read, first 1,000 | 150k/s | 293k/s | 1.96x | 159k/s | 212k/s | 1.33x | 157k/s | 387k/s | 2.46x |
| Sequential read, sustained | 232k/s | 950k/s | 4.10x | 267k/s | 842k/s | 3.16x | 221k/s | 1069k/s | 4.83x |
| Read of one field | 148k/s | 367k/s | 2.48x | 162k/s | 291k/s | 1.79x | 154k/s | 532k/s | 3.46x |
| Concurrent read | 192k/s | 526k/s | 2.74x | 191k/s | 374k/s | 1.95x | 200k/s | 878k/s | 4.40x |
| query().where(id =) | 6.7/s | 301/s | 44.85x | 5.8/s | 299/s | 51.18x | 13.5/s | 298/s | 22.13x |
| query().where(range).where(=) | 6.7/s | 226/s | 33.89x | 5.9/s | 216/s | 36.82x | 13.4/s | 234/s | 17.46x |
| query().orderBy().take(10) | 4.6/s | 240/s | 52.45x | 3.9/s | 249/s | 64.51x | 9.4/s | 239/s | 25.40x |
| query().skip().take(10) | 1952/s | 76k/s | 38.89x | 1741/s | 73k/s | 41.76x | 2345/s | 75k/s | 31.84x |
| get() of every record | 8.1/s | 17.6/s | 2.17x | 7.2/s | 15.9/s | 2.22x | 14.9/s | 33.6/s | 2.26x |
| Disk, closed | 21.2 MB | 7.71 MB | 2.75x | 21.2 MB | 7.71 MB | 2.75x | 21.2 MB | 7.71 MB | 2.75x |
| Disk, open after writes | 25.3 MB | 11.5 MB | 2.20x | 25.3 MB | 11.5 MB | 2.20x | 21.9 MB | 11.5 MB | 1.91x |
| Peak RSS, writing | 115.2 MB | 104.2 MB | 1.11x | 124.0 MB | 109.1 MB | 1.14x | 55.0 MB | 52.0 MB | 1.06x |
| Peak RSS, reading | 69.4 MB | 62.5 MB | 1.11x | 79.8 MB | 66.6 MB | 1.20x | 22.7 MB | 22.2 MB | 1.02x |
| Peak RSS, querying | 432.4 MB | 63.8 MB | 6.77x | 454.7 MB | 67.9 MB | 6.70x | 313.8 MB | 27.1 MB | 11.59x |
| Private memory, writing | 70.1 MB | 61.9 MB | 1.13x | 86.7 MB | 71.9 MB | 1.21x | 46.9 MB | 50.9 MB | 0.92x |
| Private memory, reading | 21.2 MB | 20.5 MB | 1.03x | 42.4 MB | 29.4 MB | 1.44x | 22.8 MB | 22.4 MB | 1.02x |
| Private memory, querying | 357.1 MB | 21.3 MB | 16.80x | 390.6 MB | 31.0 MB | 12.61x | 270.3 MB | 27.1 MB | 9.97x |

Reading the results:

- Queries gain the most because deepblood filters and sorts inside its engine,
  while `deepbase-sqlite` builds every record of the collection first. These
  runs predate the [automatic indexes](packages/deepblood/README.md#automatic-indexes)
  of deepblood, and query too few times for one to be built.
- "First 1,000" includes the start of the process, about 5 ms in which the runtime
  still interprets both drivers. "Sustained" is the speed after 50,000 more reads,
  which is what a server sees. On Linux they gain 1.33x and 3.16x.
- `get()` of every record is one call per process. With only 1,000 records on
  Linux that call is slower than in `deepbase-sqlite` (441/s against 739/s),
  whose code the queries before it already compiled. Repeated, it takes about
  0.3 ms against 1.1 ms.
- On macOS private memory is about the same in processes that only read, and on
  Bun deepblood uses more while writing.
- x64 has not been measured. The [`deepblood` README](packages/deepblood/README.md#performance)
  has the results with 1,000,000 records.

## Local Standard Benchmark: Three-Run Median

Measured on 2026-08-06 with 1,000 sequential writes and reads, plus 100 updates,
increments, and deletes per run. JSON writes include full-file persistence;
JSON reads use the driver's in-memory cache. Both SQLite variants use the
`balanced` pragma profile.

| Driver | Write ops/sec | Read ops/sec | Update ops/sec | Increment ops/sec | Delete ops/sec |
|---|---:|---:|---:|---:|---:|
| JSON | 1,500 | 597,491 | 907 | 880 | 910 |
| SQLite | 49,124 | 236,011 | 63,860 | 87,454 | 74,260 |
| Drizzle + SQLite | 10,835 | 23,716 | 8,701 | 9,459 | 15,379 |

Commands, each executed three times:

```bash
npm run bench:json
npm run bench:sqlite
npm run bench:drizzle
```

MongoDB and Redis were unavailable on `127.0.0.1` during this measurement, so
no fresh external-service numbers are claimed in the README.

## Cross-Driver Snapshot

The Drizzle column was refreshed from the median of five local runs using the same operation sequence as `benchmarks/benchmark-compare.js`: 500 iterations for standard operations and 200 push/pop pairs for stack and queue.

The other columns are retained from the previous repository snapshot. `npm run bench:compare` could not produce a fresh complete table because MongoDB was unavailable during this run.

| Operation | JSON | SQLite | Drizzle | MongoDB | Redis | RedisJSON |
|---|---:|---:|---:|---:|---:|---:|
| Write | ~2.7k | ~46.4k | **~13.5k** | ~3.8k | ~2.8k | ~5.1k |
| Read | ~719.1k | ~245.4k | **~27.5k** | ~1.8k | ~4.3k | ~11.1k |
| Increment | ~2.0k | ~73.5k | **~10.7k** | ~4.9k | ~3.0k | ~11.3k |
| Update | ~2.0k | ~69.8k | **~10.2k** | ~1.2k | ~1.5k | ~3.8k |
| Delete | ~2.1k | ~76.4k | **~17.3k** | ~5.3k | ~1.8k | ~10.9k |
| Stack | ~2.1k | ~40.9k | **~9.7k** | ~2.3k | ~3.0k | ~3.9k |
| Queue | ~2.1k | ~44.5k | **~9.8k** | ~2.6k | ~2.5k | ~3.9k |

All values are operations per second. Do not use this mixed-age table to make small relative comparisons between drivers; rerun the full suite with MongoDB and Redis available for that purpose.

## Drizzle SQLite: Five-Run Median

| Operation | Median ops/sec |
|---|---:|
| Write | 13,468 |
| Read | 27,518 |
| Increment | 10,742 |
| Update | 10,196 |
| Delete | 17,346 |
| Stack | 9,657 |
| Queue | 9,839 |

Individual write results ranged from 9,651 to 13,985 ops/sec. The median is reported to reduce the effect of filesystem and JIT warm-up variance.

## Drizzle SQLite: Standard Benchmark

Command:

```bash
npm run bench:drizzle
```

One complete 1,000-iteration run produced:

### Sequential operations

| Operation | Ops/sec |
|---|---:|
| Write | 10,262 |
| Read | 23,458 |
| Update | 8,649 |
| Increment | 9,242 |
| Delete | 16,187 |
| Batch write | 9,269 |

### Concurrent workload

| Operation | Ops/sec |
|---|---:|
| Concurrent write | 13,496 |
| Concurrent read | 26,619 |
| Mixed 75% read / 25% write | 22,550 |
| Concurrent increment | 9,739 |

The concurrent increment correctness check finished at 500, matching the expected value of 500.

### Memory snapshot

| Metric | Value |
|---|---:|
| Initial RSS | 128.48 MB |
| Final RSS | 142.23 MB |
| RSS delta | +13.75 MB |

This is a process-level snapshot without forced garbage collection, so it should not be treated as a standalone memory scalability benchmark.

## SQLite Range Optimization Validation

The performance regression came from descendant queries shaped as:

```sql
WHERE key LIKE 'parent.%'
```

On growing tables, SQLite scanned the table for every write. SQLite-family drivers now use the equivalent half-open range:

```sql
WHERE key >= 'parent.' AND key < 'parent/'
```

Observed query plans:

```text
SEARCH deepbase_main USING INDEX ... (key>? AND key<?)
SEARCH deepbase_main USING COVERING INDEX deepbase_main_seq_idx
```

The range optimization is enabled only for SQLite, LibSQL, and Turso, whose default key ordering satisfies this boundary. PostgreSQL and MySQL retain escaped `LIKE` matching until their configured collation can be verified safely. The `seq` index is created across supported dialects when automatic schema management is enabled.

## Larger SQLite Workloads

Additional `balanced` measurements from the current optimization work:

| Scenario | Dataset / operations | Ops/sec |
|---|---|---:|
| Native SQLite sequential `set` | 5,000 writes | 67,487 median |
| Migration-like flat `set` only | 20,000 seeded rows / 5,000 writes | 55,353 |
| Migration-like flat `set` + `del` | 20,000 seeded rows / 5,000 operations | 29,052 |
| Migration-like deep `set` + `del` | 20,000 seeded rows / 5,000 operations | 14,569 |

These scenarios are not directly comparable to the 500-iteration cross-driver table because their dataset sizes and operation mixes differ.

## Correctness Checks

- Drizzle driver suite: 296 passing tests.
- Native SQLite driver suite: 347 passing tests.
- Query-plan tests reject a regression back to `SCAN deepbase_main` for descendant deletion.
- Special-key tests cover dots, underscores, percent signs, slashes, and backslashes.
- Drizzle keeps escaped `LIKE` behavior for dialects without verified binary collation.
- Sequence allocation remains inside database transactions; existing keys retain their original `seq`.

## Reproducing the Results

```bash
# Drizzle SQLite benchmark
npm run bench:drizzle

# Native SQLite benchmark
npm run bench:sqlite

# deepblood against native SQLite
npm run bench:blood

# SQLite migration-like workloads
npm run bench:sqlite-migration-like

# Full cross-driver comparison; requires MongoDB and Redis
npm run bench:compare
```

For release decisions, run at least three repetitions on the target deployment hardware and report the median together with dataset size, pragma profile, and concurrency.
