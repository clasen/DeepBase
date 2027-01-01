# DeepBase Benchmark Results

Measured with DeepBase 3.8.4 on 2026-08-05 and 2026-08-06, except for the driver comparison and the `deepblood` section, which have their own dates and environments.

## Executive Summary

- `deepbase-sqlite` avoids full-table descendant scans by using indexed key ranges.
- On the standard 1,000-operation benchmark, three-run medians were approximately 597,000 cached reads/sec for JSON and 236,000 reads/sec for SQLite.

## Environment

| Component | Version |
|---|---|
| DeepBase | 3.8.4 |
| Node.js | 22.22.2 |
| OS | macOS Darwin 25.5.0 arm64 |
| better-sqlite3 | 11.10.0 |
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
JSON reads use the driver's in-memory cache. SQLite uses the
`balanced` pragma profile.

| Driver | Write ops/sec | Read ops/sec | Update ops/sec | Increment ops/sec | Delete ops/sec |
|---|---:|---:|---:|---:|---:|
| JSON | 1,500 | 597,491 | 907 | 880 | 910 |
| SQLite | 49,124 | 236,011 | 63,860 | 87,454 | 74,260 |

Commands, each executed three times:

```bash
bun run bench:json
bun run bench:sqlite
```

## Driver Comparison

Measured on 2026-12-31 on an Apple M4 Max with Node.js 22 and the default options
of each driver: median of 7 runs, each one in its own process. JSON runs 100
operations per write measure, and SQLite and deepblood run 1,000. Concurrent
writes start all of them at once. The queries are the first ones of the process, so
`deepblood` has not built an index yet. Each record has an ID, two
plain fields, an array and a nested object. All values are operations per second.

With 1,000 records:

| Operation | JSON | SQLite | deepblood |
|---|---:|---:|---:|
| Sequential write | 986 | 46,639 | 158,040 |
| Concurrent write | 949 | 174,706 | 479,808 |
| Sequential read | 638,128 | 101,891 | 435,150 |
| Increment | 933 | 66,798 | 181,416 |
| Update | 924 | 31,763 | 126,217 |
| Delete | 916 | 72,376 | 211,067 |
| Queue (add + shift) | 996 | 34,806 | 110,962 |
| query().where() | 728 | 329 | 6,407 |
| Peak RSS (MB) | 73.1 | 82.4 | 67.2 |

With 10,000 records:

| Operation | JSON | SQLite | deepblood |
|---|---:|---:|---:|
| Sequential write | 130 | 52,035 | 124,813 |
| Concurrent write | 126 | 177,902 | 544,551 |
| Sequential read | 606,546 | 99,761 | 395,100 |
| Increment | 129 | 66,663 | 175,567 |
| Update | 128 | 27,816 | 123,637 |
| Delete | 118 | 69,185 | 196,361 |
| Queue (add + shift) | 127 | 34,963 | 111,903 |
| query().where() | 81.6 | 20.2 | 231 |
| Peak RSS (MB) | 131 | 203 | 112 |

## SQLite Range Optimization Validation

The performance regression came from descendant queries shaped as:

```sql
WHERE key LIKE 'parent.%'
```

On growing tables, SQLite scanned the table for every write. The driver now uses the equivalent half-open range:

```sql
WHERE key >= 'parent.' AND key < 'parent/'
```

Observed query plans:

```text
SEARCH deepbase_main USING INDEX ... (key>? AND key<?)
SEARCH deepbase_main USING COVERING INDEX deepbase_main_seq_idx
```

## Larger SQLite Workloads

Additional `balanced` measurements from the current optimization work:

| Scenario | Dataset / operations | Ops/sec |
|---|---|---:|
| Native SQLite sequential `set` | 5,000 writes | 67,487 median |
| Migration-like flat `set` only | 20,000 seeded rows / 5,000 writes | 55,353 |
| Migration-like flat `set` + `del` | 20,000 seeded rows / 5,000 operations | 29,052 |
| Migration-like deep `set` + `del` | 20,000 seeded rows / 5,000 operations | 14,569 |

These scenarios are not directly comparable to the driver comparison because their dataset sizes and operation mixes differ.

## Correctness Checks

- Native SQLite driver suite: 347 passing tests.
- Query-plan tests reject a regression back to `SCAN deepbase_main` for descendant deletion.
- Special-key tests cover dots, underscores, percent signs, slashes, and backslashes.
- Sequence allocation remains inside database transactions; existing keys retain their original `seq`.

## Reproducing the Results

```bash
# Native SQLite benchmark
bun run bench:sqlite

# deepblood against native SQLite
bun run bench:blood

# SQLite migration-like workloads
bun run bench:sqlite-migration-like

# Driver comparison: JSON, SQLite and deepblood
bun run bench:compare
```

For release decisions, run at least three repetitions on the target deployment hardware and report the median together with dataset size, pragma profile, and concurrency.
