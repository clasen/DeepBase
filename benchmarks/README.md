# DeepBase Performance Benchmarks

Comprehensive performance benchmarks for all DeepBase drivers.

## Quick Start

```bash
# Run all benchmarks
bun run bench:all

# Or run the same sequence via one script (from repo root)
node benchmarks/run-all.js

# Or run individual benchmarks
bun run bench:json        # JSON driver only
bun run bench:sqlite      # SQLite (node:sqlite) driver only
bun run bench:blood       # deepblood against deepbase-sqlite
bun run bench:compare     # Compare JSON, SQLite and deepblood
bun run bench:migration   # Migration performance
```

## What's Measured

All benchmarks now include:
- ⚡ **Performance**: Operations per second (ops/sec)
- 💾 **Memory Usage**: RSS (Resident Set Size) and Heap usage in MB
- 📊 **Memory Delta**: Memory increase/decrease during operations

### Migration-like SQLite write benchmark

To diagnose slow write workloads similar to key migration scripts:

```bash
bun run bench:sqlite-migration-like
```

Key options:

```bash
bun run bench:sqlite-migration-like --profiles=104916 --write-ops=17872 --runs=2
bun run bench:sqlite-migration-like --pragmas=safe,balanced,fast --concurrency=1,4,8,16
bun run bench:sqlite-migration-like --full-matrix
```

How to read the output:
- Compare `flat-set-del-c1` vs `flat-set-only-c1` to estimate delete cost.
- Compare `flat-set-del-c1` vs `deep-set-del-c1` to estimate parent-object expansion cost.
- Compare `c1`/`c4`/`c8`/`c16` to detect single-writer contention.
- Compare `safe`/`balanced`/`fast` with the same scenario to quantify durability vs throughput.

The script also writes a JSON artifact to `benchmarks/results/` so runs can be compared over time.

### deepblood against SQLite

Measures speed, disk and memory of both drivers, with every sample in its own
process. It needs the compiled `deepblood` binary.

```bash
bun run bench:blood --sizes 1000,100000 --runs 15
```

The "Goal" column holds the targets the driver was designed against. See the
[latest results](../BENCHMARK_RESULTS.md#deepblood-against-deepbase-sqlite).

### Memory Metrics Explained

- **RSS (Resident Set Size)**: Total memory allocated to the process
- **Heap Used**: JavaScript heap memory in use
- **Delta**: Change in memory from start to end of operation

## Benchmark Results

### Driver Comparison

`bun run bench:compare` measures JSON, SQLite and deepblood with 1,000 and 10,000
records. It needs the compiled `deepblood` binary. See the
[latest results](../BENCHMARK_RESULTS.md#driver-comparison).

### Key Findings

#### 📁 JSON Driver
- **Extremely fast reads** from in-memory cache
- 100x faster reads than other drivers (cached)
- Perfect for development and testing
- Good for small to medium datasets
- Simple deployment (no external dependencies)

## Detailed Benchmarks

### JSON Driver (1000 iterations)

```
Write:        1,945 ops/sec
Read:         629,475 ops/sec (in-memory cache)
Update:       1,315 ops/sec
Increment:    1,186 ops/sec
Delete:       1,236 ops/sec
Batch Write:  2,244 ops/sec

Memory Usage: Shows RSS and Heap usage after each operation
- Initial memory baseline displayed
- Memory delta calculated at end
- Tracks memory growth during operations
```

**Characteristics:**
- Reads are extremely fast (in-memory)
- Writes include disk I/O with atomic writes (temp file + rename)
- Single file per database instance
- Perfect for < 10,000 records
- Low memory footprint

## Performance Tips

### For JSON Driver
- Use for development and testing
- Keep datasets under 10,000 records
- Reads are nearly free (in-memory cache)
- Consider for read-heavy workloads

## Multi-Driver Architecture

Combine drivers for maximum performance and reliability:

```javascript
// SQLite with a readable copy
const db = new DeepBase([
  new SqliteDriver({ path: '/var/lib/myapp/data', name: 'mydb' }), // Primary
  new JsonDriver({ path: '/var/lib/myapp/backup', name: 'mydb' })  // Local backup
]);
```

Reads use SQLite and fall back to JSON. Writes wait for both, so they run at the
speed of the slowest driver.

## Benchmark Environment

- **Node.js**: v18+
- **Machine**: MacOS (Darwin 24.4.0)
- **Iterations**: 500-1000 per test
- **Data**: Complex nested objects with metadata

## Running Custom Benchmarks

Create your own benchmark with memory tracking:

```javascript
import DeepBase from 'deepbase';
import SqliteDriver from 'deepbase-sqlite';

function getMemoryUsage() {
  const used = process.memoryUsage();
  return {
    rss: (used.rss / 1024 / 1024).toFixed(2),
    heapUsed: (used.heapUsed / 1024 / 1024).toFixed(2)
  };
}

const db = new DeepBase(new SqliteDriver({ path: '/tmp/deepbase-bench', name: 'bench' }));
await db.connect();

const memBefore = getMemoryUsage();
const iterations = 1000;
const start = performance.now();

for (let i = 0; i < iterations; i++) {
  await db.set('test', `key_${i}`, { value: i });
}

const time = performance.now() - start;
const memAfter = getMemoryUsage();
const opsPerSec = iterations / (time / 1000);

console.log(`Performance: ${opsPerSec.toFixed(2)} ops/sec`);
console.log(`Memory: ${memBefore.rss} MB → ${memAfter.rss} MB (${(memAfter.rss - memBefore.rss).toFixed(2)} MB delta)`);
```

## Interpreting Results

### Operations Per Second (ops/sec)
- **< 1,000**: Acceptable for low-frequency operations
- **1,000-5,000**: Good for most applications
- **5,000-10,000**: Excellent performance
- **> 10,000**: Outstanding, suitable for high-load systems

### Latency Targets
- **< 1ms**: Excellent (in-memory)
- **1-10ms**: Good (local databases)
- **10-50ms**: Acceptable (network databases)
- **> 50ms**: Consider optimization

### Memory Usage Guidelines

#### RSS (Resident Set Size)
- **< 50 MB**: Excellent - Minimal memory footprint
- **50-100 MB**: Good - Typical for small datasets
- **100-200 MB**: Acceptable - Medium datasets with caching
- **> 200 MB**: Monitor - Large datasets or potential leak

#### Memory Delta (Per 1000 Operations)
- **< 5 MB**: Excellent - Minimal memory growth
- **5-10 MB**: Good - Normal for data operations
- **10-20 MB**: Acceptable - Complex data structures
- **> 20 MB**: Warning - Check for memory leaks

#### Heap Usage
- **< 30 MB**: Minimal - Very efficient
- **30-60 MB**: Low - Good memory management
- **60-100 MB**: Moderate - Normal for active operations
- **> 100 MB**: High - Consider memory optimization

**Note**: Memory usage varies by:
- Data structure complexity
- Number of cached items
- Driver-specific overhead (connections, buffers)
- Node.js version and V8 optimizations

## Contributing

To add new benchmarks:

1. Create `benchmark-yourtest.js` in `/benchmarks`
2. Follow the existing format
3. Add script to `package.json`
4. Update this README

## See Also

- [Testing Guide](../TESTING.md) - Unit tests
- [Main README](../README.md) - Documentation
- [Examples](../examples/) - Usage examples
