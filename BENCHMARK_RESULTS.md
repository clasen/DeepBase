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

Measured on 2026-12-30 with DeepBase 4.4.1 on an Apple M4 Max. Both drivers use
the `balanced` guarantee over a collection of 100,000 records of eight fields.
Every sample runs in its own process, and the order of the drivers alternates.
Medians of 15 runs on Node.js 22.23 and 9 on the other two. Linux is arm64 with
Node.js 22.24 in Docker, on a volume of its own. "Gain" is how many times faster
or smaller deepblood is; below 1.0x, `deepbase-sqlite` wins.

| Measure | sqlite, macOS | deepblood, macOS | Gain | sqlite, Linux | deepblood, Linux | Gain | sqlite, Bun 1.5 macOS | deepblood, Bun 1.5 macOS | Gain |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Sequential write | 49k/s | 207k/s | 4.23x | 45k/s | 227k/s | 5.09x | 29k/s | 295k/s | 10.18x |
| upd() | 36k/s | 113k/s | 3.13x | 34k/s | 110k/s | 3.25x | 29k/s | 167k/s | 5.86x |
| inc() | 47k/s | 204k/s | 4.32x | 45k/s | 213k/s | 4.77x | 37k/s | 298k/s | 8.01x |
| del() | 22k/s | 199k/s | 8.88x | 18k/s | 227k/s | 12.48x | 16k/s | 210k/s | 12.79x |
| Concurrent write (1,000 at once) | 193k/s | 420k/s | 2.18x | 195k/s | 374k/s | 1.92x | 219k/s | 935k/s | 4.27x |
| Concurrent inc() (1,000 at once) | 220k/s | 530k/s | 2.41x | 214k/s | 413k/s | 1.93x | 138k/s | 696k/s | 5.05x |
| Mixed, 75% reads | 163k/s | 481k/s | 2.95x | 184k/s | 410k/s | 2.23x | 142k/s | 626k/s | 4.41x |
| Sequential read, first 1,000 | 152k/s | 293k/s | 1.93x | 159k/s | 216k/s | 1.36x | 158k/s | 369k/s | 2.33x |
| Sequential read, sustained | 228k/s | 922k/s | 4.05x | 266k/s | 803k/s | 3.02x | 224k/s | 1057k/s | 4.73x |
| Read of one field | 147k/s | 361k/s | 2.46x | 160k/s | 287k/s | 1.79x | 153k/s | 524k/s | 3.42x |
| Concurrent read | 195k/s | 523k/s | 2.68x | 189k/s | 369k/s | 1.95x | 196k/s | 857k/s | 4.38x |
| query().where(id =) | 6.7/s | 290/s | 43.30x | 5.8/s | 304/s | 52.47x | 12.4/s | 291/s | 23.41x |
| query().where(range).where(=) | 6.6/s | 217/s | 32.77x | 5.8/s | 217/s | 37.27x | 12.1/s | 223/s | 18.43x |
| query().orderBy().take(10) | 4.6/s | 237/s | 51.83x | 3.8/s | 250/s | 65.12x | 8.8/s | 241/s | 27.39x |
| query().where(id =), repeated | 6.7/s | 358k/s | 53,400x | 5.8/s | 333k/s | 57,500x | 12.4/s | 393k/s | 31,600x |
| query().orderBy().take(10), repeated | 4.4/s | 124k/s | 28,400x | 3.6/s | 120k/s | 32,800x | 8.8/s | 132k/s | 15,000x |
| query().skip().take(10) | 1988/s | 65k/s | 32.70x | 1721/s | 61k/s | 35.29x | 2353/s | 63k/s | 26.63x |
| get() of every record | 8.1/s | 18.5/s | 2.29x | 7.0/s | 15.7/s | 2.24x | 14.7/s | 33.0/s | 2.25x |
| Disk, closed | 21.2 MB | 7.71 MB | 2.75x | 21.2 MB | 7.71 MB | 2.75x | 21.2 MB | 7.71 MB | 2.75x |
| Disk, closed, after the repeated queries | 21.2 MB | 11.4 MB | 1.87x | 21.2 MB | 11.3 MB | 1.87x | 21.2 MB | 11.3 MB | 1.87x |
| Disk, open after writes | 25.3 MB | 11.5 MB | 2.20x | 25.3 MB | 11.5 MB | 2.20x | 21.9 MB | 11.5 MB | 1.91x |
| Peak RSS, writing | 115.2 MB | 104.6 MB | 1.10x | 123.4 MB | 109.1 MB | 1.13x | 54.7 MB | 52.3 MB | 1.05x |
| Peak RSS, reading | 69.4 MB | 62.5 MB | 1.11x | 79.9 MB | 66.6 MB | 1.20x | 22.9 MB | 21.6 MB | 1.06x |
| Peak RSS, querying | 431.9 MB | 64.0 MB | 6.75x | 452.2 MB | 68.4 MB | 6.61x | 314.7 MB | 26.9 MB | 11.70x |
| Private memory, writing | 70.2 MB | 62.1 MB | 1.13x | 86.4 MB | 72.2 MB | 1.20x | 46.6 MB | 51.8 MB | 0.90x |
| Private memory, reading | 21.1 MB | 20.5 MB | 1.03x | 42.5 MB | 29.4 MB | 1.44x | 22.9 MB | 21.8 MB | 1.05x |
| Private memory, querying | 356.9 MB | 21.4 MB | 16.71x | 376.5 MB | 30.5 MB | 12.36x | 269.7 MB | 27.0 MB | 9.98x |

Reading the results:

- Queries gain the most because deepblood filters and sorts inside its engine,
  while `deepbase-sqlite` builds every record of the collection first.
- "Repeated" is the speed of a query that a process keeps making, once deepblood
  has built an [index](packages/deepblood/README.md#automatic-indexes) for its
  field. The other query rows run too few times for that. Each index takes disk:
  the row after the repeated queries includes two.
- "First 1,000" includes the start of the process, about 5 ms in which the runtime
  still interprets both drivers. "Sustained" is the speed after 50,000 more reads,
  which is what a server sees. On Linux they gain 1.36x and 3.02x.
- `get()` of every record is one call per process. With only 1,000 records on
  Linux that call is slower than in `deepbase-sqlite` (439/s against 744/s),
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
bun run bench:json
bun run bench:sqlite
bun run bench:drizzle
```

MongoDB and Redis were unavailable on `127.0.0.1` during this measurement, so
no fresh external-service numbers are claimed in the README.

## Cross-Driver Snapshot

The Drizzle column was refreshed from the median of five local runs using the same operation sequence as `benchmarks/benchmark-compare.js`: 500 iterations for standard operations and 200 push/pop pairs for stack and queue.

The other columns are retained from the previous repository snapshot. `bun run bench:compare` could not produce a fresh complete table because MongoDB was unavailable during this run.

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
bun run bench:drizzle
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
bun run bench:drizzle

# Native SQLite benchmark
bun run bench:sqlite

# deepblood against native SQLite
bun run bench:blood

# SQLite migration-like workloads
bun run bench:sqlite-migration-like

# Full cross-driver comparison; requires MongoDB and Redis
bun run bench:compare
```

For release decisions, run at least three repetitions on the target deployment hardware and report the median together with dataset size, pragma profile, and concurrency.
