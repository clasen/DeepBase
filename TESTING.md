# Testing Guide

DeepBase includes comprehensive unit tests for the core library and drivers.

## Running Tests

### Install Dependencies

```bash
bun install
```

### Run All Tests

```bash
bun run test
```

This runs tests for:
- `deepbase` - Core orchestration layer (includes deepbase-json)
- `deepbase-json` - JSON filesystem driver
- `deepbase-sqlite` - SQLite driver

### Run Specific Package Tests

```bash
# Core only
bun run test:core

# JSON driver only
bun run test:json

# SQLite driver only
bun run test:sqlite

# deepblood only
bun run test:blood
```

### Run Tests in Individual Packages

```bash
# Core tests
cd packages/core
bun run test

# JSON driver tests
cd packages/driver-json
bun run test
```

The IndexedDB driver has no Node test runner: its suite is a browser page.
Serve the repository over HTTP (`python3 -m http.server 8791`) and open
`http://127.0.0.1:8791/packages/driver-indexeddb/test/test.html`, or run it
headless with `node packages/driver-indexeddb/test/run-headless.js` (needs a
local Chrome/Chromium, no npm dependency).

## Test Coverage

Total: **99 tests** across all packages

### deepbase (20 tests)

Tests the core orchestration layer:

✅ **Constructor** (5 tests)
- Single driver initialization
- Multiple driver initialization
- Driver validation
- Default options
- Custom options

✅ **Connect/Disconnect** (2 tests)
- Connect all drivers
- Disconnect all drivers

✅ **Single Driver Operations** (4 tests)
- Set and get values
- Delete values
- Increment values
- Add items with auto-generated IDs

✅ **Multi-Driver Operations** (4 tests)
- Write to all drivers (writeAll: true)
- Write to primary only (writeAll: false)
- Read from first available driver
- Automatic fallback to secondary driver

✅ **Migration** (3 tests)
- Migrate data between drivers
- Clear target before migration
- Preserve existing data in target

✅ **Driver Management** (2 tests)
- Get driver by index
- Get all drivers

### deepbase-json (21 tests)

Tests the JSON filesystem driver:

✅ **Basic Operations** (4 tests)
- Set and get simple values
- Set and get nested values
- Get entire nested objects
- Return null for non-existent keys

✅ **Delete Operations** (3 tests)
- Delete specific keys
- Delete nested keys
- Clear all data

✅ **Add Operation** (2 tests)
- Add items with auto-generated IDs
- Generate unique IDs for multiple items

✅ **Increment/Decrement** (3 tests)
- Increment numeric values
- Decrement numeric values
- Increment nested values

✅ **Update Operation** (2 tests)
- Update values with functions
- Update nested values with functions

✅ **Keys, Values, Entries** (3 tests)
- Get all keys at path
- Get all values at path
- Get all entries at path

✅ **Persistence** (2 tests)
- Persist data to JSON file
- Load existing data on connect

✅ **Singleton Pattern** (2 tests)
- Return same instance for same file
- Return different instances for different files

### deepbase-sqlite

Tests the SQLite driver across all PRAGMA profiles, including nested data,
atomic updates, independent connection lifecycle, minimal legacy schema setup,
bounded lock retries, and real same-host concurrency using child processes.

```bash
bun run --filter deepbase-sqlite test
```

### deepblood

Tests the client and the driver with every durability level, queries, damaged
files and insertion order, compares random operations against `deepbase-sqlite`,
and kills processes while they write. The engine has its own tests.

```bash
bun run --filter deepblood test
bun run --filter deepblood test:engine
```

The first needs the compiled binary, and the second needs Blood 0.0.26. See
[building from source](packages/deepblood/README.md#building-from-source).

## Test Framework

Tests use:
- **Mocha** - Test framework
- **Node.js Assert** - Assertion library
- **ES Modules** - Modern JavaScript imports

## Writing New Tests

To add tests for a new driver:

1. Create `test/test.js` in driver package:
```javascript
import assert from 'assert';
import { DeepBase } from 'deepbase';
import { MyDriver } from '../src/MyDriver.js';

describe('MyDriver', function() {
  it('should work', async function() {
    const db = new DeepBase(new MyDriver());
    await db.connect();
    await db.set('key', 'value');
    const result = await db.get('key');
    assert.strictEqual(result, 'value');
  });
});
```

2. Add test script to `package.json`:
```json
{
  "scripts": {
    "test": "mocha test/test.js"
  },
  "devDependencies": {
    "mocha": "^10.8.2"
  }
}
```

3. Run tests:
```bash
bun run test
```

## Continuous Integration

Tests can be run in CI/CD pipelines:

```yaml
# .github/workflows/test.yml
name: Tests

on: [push, pull_request]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - uses: actions/setup-node@v3
        with:
          node-version: 18
      - uses: oven-sh/setup-bun@v2
      - run: bun install --frozen-lockfile
      - run: bun run test
```

## Test Best Practices

1. **Isolation**: Each test should be independent
2. **Cleanup**: Clean up test data in `afterEach`
3. **Unique names**: Use unique database names per test
4. **Async/await**: All operations are async
5. **Descriptive names**: Test names should describe behavior

## Debugging Tests

Run tests with more verbose output:

```bash
# With stack traces
bun run test --reporter spec

# Run specific test
bun run test --grep "should set and get values"

# Run in watch mode (requires mocha globally)
mocha test/test.js --watch
```

## Code Coverage (Future)

To add code coverage:

```bash
bun add -d c8

# Update package.json
"scripts": {
  "test": "c8 mocha test/test.js"
}

# Run with coverage
bun run test
```

For questions or issues with tests, please open an issue on GitHub.
