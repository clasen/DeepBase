# DeepBase Examples

This folder contains examples demonstrating the DeepBase multi-driver system.

## Running Examples

### Example 1: Simple JSON Driver
```bash
bun run example1
```
Demonstrates basic usage with a single JSON driver.

### Example 2: Multi-Driver (SQLite + JSON)
```bash
bun run example2
```
Shows how to use multiple drivers with automatic fallback.

### Example 3: Migration from JSON to SQLite
```bash
bun run example3
```
Demonstrates migrating existing data from JSON to SQLite.

### Example 4: Three-Tier Architecture
```bash
bun run example4
```
Advanced setup with SQLite (primary), a JSON backup, and a second JSON copy meant for another disk.

### Example 8: Concurrency-Safe Operations
```bash
node 08-concurrency-safe.js
```
Demonstrates race condition protection in concurrent operations (banking, inventory, orders).

## What You'll Learn

- **Single driver usage**: Basic operations with JSON filesystem driver
- **Multi-driver setup**: Combining drivers with priorities
- **Data migration**: Moving data between different backends
- **Automatic fallback**: How the system handles driver failures
- **Three-tier architecture**: Building resilient systems with multiple backends
- **Concurrency safety**: How DeepBase prevents race conditions in concurrent operations

## Notes

- All examples create data in the `./data` directory
- The system gracefully handles missing drivers and provides fallback

