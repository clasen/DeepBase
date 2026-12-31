# DeepBase Performance Benchmarks

Comprehensive performance benchmarks for all DeepBase drivers.

The Drizzle, MongoDB, Redis and Redis-JSON drivers are
[deprecated](../README.md#deprecated-drivers). Their benchmarks and results stay as a reference.

## Quick Start

```bash
# Run all benchmarks
bun run bench:all

# Or run the same sequence via one script (from repo root)
node benchmarks/run-all.js

# Or run individual benchmarks
bun run bench:json        # JSON driver only
bun run bench:mongodb     # MongoDB driver only
bun run bench:redis       # Redis driver (vanilla) only
bun run bench:redis-json  # Redis-JSON driver only
bun run bench:sqlite      # SQLite (node:sqlite) driver only
bun run bench:drizzle     # Drizzle ORM + SQLite driver only
bun run bench:blood       # deepblood against deepbase-sqlite
bun run bench:compare     # Compare all drivers (includes Drizzle)
bun run bench:migration   # Migration performance
```

## Prerequisites

For MongoDB and Redis benchmarks:

```bash
# Start MongoDB
docker start mongodb

# Start Redis (vanilla) - for deepbase-redis
docker start redis

# Start Redis Stack (with RedisJSON) - for deepbase-redis-json
docker start redis-stack-server-6379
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

### Driver Comparison (500 iterations)

| Operation | JSON | SQLite | Drizzle | MongoDB | Redis | RedisJSON |
|-----------|------|--------|---------|---------|-------|-----------|
| **Write** | ~2.7k | ~46.4k | ~13.5k | ~3.8k | ~2.8k | ~5.1k |
| **Read** | ~719.1k | ~245.4k | ~27.5k | ~1.8k | ~4.3k | ~11.1k |
| **Increment** | ~2.0k | ~73.5k | ~10.7k | ~4.9k | ~3.0k | ~11.3k |
| **Update** | ~2.0k | ~69.8k | ~10.2k | ~1.2k | ~1.5k | ~3.8k |
| **Delete** | ~2.1k | ~76.4k | ~17.3k | ~5.3k | ~1.8k | ~10.9k |
| **Stack** | ~2.1k | ~40.9k | ~9.7k | ~2.3k | ~3.0k | ~3.9k |
| **Queue** | ~2.1k | ~44.5k | ~9.8k | ~2.6k | ~2.5k | ~3.9k |

_Results in operations per second._

_Drizzle results refreshed on 2026-08-05 after the indexed descendant-range and `seq` index optimization. Values are medians from five local `balanced` runs with 500 iterations per operation and 200 push/pop operations for stack and queue._

### Key Findings

#### 🏆 Redis Stack
- **Fastest** for write-heavy operations
- **Best** for atomic operations (increment/decrement)
- **Excellent** for high-throughput scenarios
- ~3-4x faster than MongoDB for most operations
- Sub-millisecond latency for individual operations

#### 📁 JSON Driver
- **Extremely fast reads** from in-memory cache
- 100x faster reads than other drivers (cached)
- Perfect for development and testing
- Good for small to medium datasets
- Simple deployment (no external dependencies)

#### 🍃 MongoDB
- **Balanced** performance across operations
- Best for complex queries and aggregations
- Excellent for production workloads
- Built-in replication and sharding
- Atomic operations with `$inc` operator

### Migration Performance

| Source → Target | 100 items | 500 items | 1000 items |
|----------------|-----------|-----------|------------|
| JSON → MongoDB | ~2,500 items/sec | ~2,550 items/sec | ~2,300 items/sec |
| JSON → Redis | ~6,600 items/sec | ~6,800 items/sec | ~6,600 items/sec |
| MongoDB → Redis | ~5,600 items/sec | ~6,000 items/sec | ~6,400 items/sec |

**Note**: Migration includes nested object serialization and complex data structures.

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

### Drizzle ORM + SQLite (500 iterations)

```
Write:        13,468 ops/sec
Read:         27,518 ops/sec
Update:       10,196 ops/sec
Increment:    10,742 ops/sec
Delete:       17,346 ops/sec
Stack:         9,657 ops/sec
Queue:         9,839 ops/sec
```

**Characteristics:**
- Uses the SQLite primary-key index for descendant ranges
- Uses a covering `seq` index for sequence allocation and ordered reads
- Results are medians from five runs with `pragma=balanced`
- Keeps escaped `LIKE` matching on dialects without a verified binary key collation

### MongoDB Driver (1000 iterations)

```
Write:        2,285 ops/sec
Read:         1,647 ops/sec
Update:       934 ops/sec
Increment:    2,677 ops/sec (atomic $inc)
Delete:       2,926 ops/sec
Batch Write:  Parallel operations supported

Memory Usage: Includes MongoDB client memory overhead
- Tracks connection pooling memory
- Shows driver-specific memory usage
- Memory delta for operation sequences
```

**Characteristics:**
- Atomic operations with MongoDB operators
- Network latency included in measurements
- Document-based storage
- Scales to millions of records
- Moderate memory footprint with connection pooling

### Redis Driver (Vanilla) - 1000 iterations

```
Write:        ~5,000+ ops/sec
Read:         ~5,000+ ops/sec
Update:       ~3,000+ ops/sec
Increment:    ~5,000+ ops/sec (read-modify-write)
Delete:       ~6,000+ ops/sec
Batch Write:  High throughput

Memory Usage: Node.js client memory only
- Server-side memory separate (Redis manages)
- Client memory typically very low
- Efficient for high-throughput scenarios
```

**Characteristics:**
- In-memory storage (fast)
- Standard Redis string operations
- Works with any Redis installation
- JSON serialization/deserialization
- Network latency included
- Optional persistence (RDB/AOF)
- Minimal client memory footprint

### Redis-JSON Driver (1000 iterations)

```
Write:        6,014 ops/sec
Read:         6,880 ops/sec
Update:       3,491 ops/sec
Increment:    6,912 ops/sec (JSON.NUMINCRBY - atomic)
Delete:       7,786 ops/sec
Batch Write:  High throughput

Memory Usage: Node.js client memory only
- Server-side memory separate (Redis manages)
- Client memory typically very low
- More efficient for nested operations
```

**Characteristics:**
- In-memory storage (fastest)
- RedisJSON module for native JSON operations
- Atomic JSON path operations
- More efficient for large nested objects
- Network latency included
- Optional persistence (RDB/AOF)
- Minimal client memory footprint

## Performance Tips

### For JSON Driver
- Use for development and testing
- Keep datasets under 10,000 records
- Reads are nearly free (in-memory cache)
- Consider for read-heavy workloads

### For MongoDB Driver
- Ideal for production workloads
- Use indexes for frequently queried fields
- Leverage aggregation pipeline for complex queries
- Enable retryWrites for reliability
- Use transactions for atomic multi-document operations

### For Redis Drivers

**Redis (Vanilla) Driver:**
- Works with any Redis installation
- Best for small to medium objects
- Simple deployment (standard Redis)
- Good for caching and session storage
- Use when RedisJSON is not available

**Redis-JSON Driver:**
- Requires Redis Stack or RedisJSON module
- Best for large nested objects
- Atomic JSON path operations
- More efficient for partial updates
- Ideal for high-throughput scenarios
- Configure persistence (AOF) for durability
- Monitor memory usage
- Consider as cache layer with MongoDB backend

## Multi-Driver Architecture

Combine drivers for maximum performance and reliability:

```javascript
// High-performance with redundancy
const db = new DeepBase([
  new RedisDriver({ url: 'redis://...' }),    // Fast cache
  new MongoDriver({ url: 'mongodb://...' }),  // Persistent storage
  new JsonDriver({ path: '/var/lib/myapp/backup' })        // Local backup
]);
```

**Benefits:**
- Redis handles 90%+ of reads (sub-ms latency)
- MongoDB provides persistence
- JSON provides local backup
- Automatic failover between layers

## Benchmark Environment

- **Node.js**: v18+
- **MongoDB**: Community Server 8.0
- **Redis**: Redis Stack 7.4
- **Machine**: MacOS (Darwin 24.4.0)
- **Iterations**: 500-1000 per test
- **Data**: Complex nested objects with metadata

## Running Custom Benchmarks

Create your own benchmark with memory tracking:

```javascript
import DeepBase from 'deepbase';
import RedisDriver from 'deepbase-redis';

function getMemoryUsage() {
  const used = process.memoryUsage();
  return {
    rss: (used.rss / 1024 / 1024).toFixed(2),
    heapUsed: (used.heapUsed / 1024 / 1024).toFixed(2)
  };
}

const db = new DeepBase(new RedisDriver({ url: 'redis://localhost:6379' }));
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
