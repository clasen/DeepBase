const PRAGMA_PROFILES = Object.freeze({
  none: null,
  safe: Object.freeze({
    journal_mode: 'WAL',
    synchronous: 'FULL',
    temp_store: 'MEMORY',
    cache_size: -2000,
    mmap_size: 0,
  }),
  balanced: Object.freeze({
    journal_mode: 'WAL',
    synchronous: 'NORMAL',
    temp_store: 'MEMORY',
    cache_size: -8000,
    mmap_size: 268435456,
  }),
  fast: Object.freeze({
    journal_mode: 'WAL',
    synchronous: 'OFF',
    temp_store: 'MEMORY',
    cache_size: -16000,
    mmap_size: 268435456,
  }),
});

export const SQLITE_CONFIG = Object.freeze({
  defaultPragma: 'balanced',
  busyTimeoutMs: 5000,
  // query() answers a leading skip()/take() window from the key index. Both
  // budgets keep that scan cheaper than reading the whole collection: how far
  // the window may reach, and how many order probes it may spend.
  queryWindowMaxRecords: 1000,
  queryWindowMaxProbes: 12000,
  // query() lets SQLite pick the records a leading where() can keep. In a
  // collection of minRows or more, its first rows tell whether that beats
  // reading it all.
  filter: Object.freeze({
    minRows: 2000,
    sampleRows: 200,
    maxKeptRatio: 0.5,
    maxStatements: 100,
  }),
  // With autoIndex, a field gets an index once queries that keep a small part of
  // the collection have visited every row often enough to have paid for it.
  index: Object.freeze({
    minRows: 10000,
    afterScans: 16,
    maxKeptRatio: 0.1,
    maxPerCollection: 4,
    maxTrackedShapes: 1000,
  }),
  // Writes queued while a commit runs share the next transaction, one SAVEPOINT
  // each. The cap bounds how long one batch holds the write lock.
  writeBatchMaxOps: 1000,
  busyRetry: Object.freeze({
    maxAttempts: 2,
    baseDelayMs: 25,
    maxDelayMs: 250,
  }),
  pragmaProfiles: PRAGMA_PROFILES,
});

function assertNonNegativeInteger(name, value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative integer`);
  }
}

export function resolveSqliteConfig({
  pragma,
  busyTimeoutMs,
  busyRetry,
  queryWindowMaxRecords,
  queryWindowMaxProbes,
  autoIndex,
} = {}) {
  const resolvedPragma = pragma ?? SQLITE_CONFIG.defaultPragma;
  if (!Object.prototype.hasOwnProperty.call(SQLITE_CONFIG.pragmaProfiles, resolvedPragma)) {
    throw new TypeError(`pragma must be one of: ${Object.keys(SQLITE_CONFIG.pragmaProfiles).join(', ')}`);
  }

  const resolvedBusyTimeoutMs = busyTimeoutMs ?? SQLITE_CONFIG.busyTimeoutMs;
  assertNonNegativeInteger('busyTimeoutMs', resolvedBusyTimeoutMs);

  if (busyRetry !== undefined && (busyRetry === null || typeof busyRetry !== 'object' || Array.isArray(busyRetry))) {
    throw new TypeError('busyRetry must be an object');
  }

  const resolvedBusyRetry = {
    ...SQLITE_CONFIG.busyRetry,
    ...(busyRetry ?? {}),
  };
  assertNonNegativeInteger('busyRetry.maxAttempts', resolvedBusyRetry.maxAttempts);
  assertNonNegativeInteger('busyRetry.baseDelayMs', resolvedBusyRetry.baseDelayMs);
  assertNonNegativeInteger('busyRetry.maxDelayMs', resolvedBusyRetry.maxDelayMs);

  if (resolvedBusyRetry.maxAttempts < 1) {
    throw new TypeError('busyRetry.maxAttempts must be at least 1');
  }
  if (resolvedBusyRetry.maxDelayMs < resolvedBusyRetry.baseDelayMs) {
    throw new TypeError('busyRetry.maxDelayMs must be greater than or equal to busyRetry.baseDelayMs');
  }

  const resolvedQueryWindowMaxRecords = queryWindowMaxRecords ?? SQLITE_CONFIG.queryWindowMaxRecords;
  assertNonNegativeInteger('queryWindowMaxRecords', resolvedQueryWindowMaxRecords);

  const resolvedQueryWindowMaxProbes = queryWindowMaxProbes ?? SQLITE_CONFIG.queryWindowMaxProbes;
  assertNonNegativeInteger('queryWindowMaxProbes', resolvedQueryWindowMaxProbes);

  const resolvedAutoIndex = autoIndex ?? false;
  if (typeof resolvedAutoIndex !== 'boolean') {
    throw new TypeError('autoIndex must be a boolean');
  }

  return {
    pragma: resolvedPragma,
    pragmaConfig: SQLITE_CONFIG.pragmaProfiles[resolvedPragma],
    busyTimeoutMs: resolvedBusyTimeoutMs,
    busyRetry: resolvedBusyRetry,
    queryWindowMaxRecords: resolvedQueryWindowMaxRecords,
    queryWindowMaxProbes: resolvedQueryWindowMaxProbes,
    autoIndex: resolvedAutoIndex,
  };
}
