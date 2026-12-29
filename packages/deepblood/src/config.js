const KB = 1024;
const MB = 1024 * KB;

export const BLOOD_CONFIG = Object.freeze({
  defaultDurability: 'balanced',
  // fast never waits for the disk, balanced orders the writes of a checkpoint
  // so a power cut cannot damage the file, safe also syncs every commit.
  durabilityLevels: Object.freeze({ fast: 0, balanced: 1, safe: 2 }),
  busyTimeoutMs: 5000,
  busyRetry: Object.freeze({
    maxAttempts: 2,
    baseDelayMs: 25,
    maxDelayMs: 250,
  }),
  // Writes queued while a commit runs share the next transaction. The cap
  // bounds how long one batch holds the write lock.
  writeBatchMaxOps: 1000,
  log: Object.freeze({
    // A commit that leaves the log past this size folds it into the main file.
    checkpointBytes: 4 * MB,
    // Address space reserved for the log. It is sparse: only written parts use disk.
    reservedBytes: 5 * MB,
  }),
  // Free space at the end of the main file worth giving back while it is open.
  reclaimBytes: 1 * MB,
  readBuffer: Object.freeze({
    initialBytes: 16 * KB,
    // A larger buffer, grown by one big read, is dropped once that read is decoded.
    keepBytes: 1 * MB,
  }),
});

function assertNonNegativeInteger(name, value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative integer`);
  }
}

export function resolveBloodConfig({ durability, busyTimeoutMs, busyRetry } = {}) {
  const resolvedDurability = durability ?? BLOOD_CONFIG.defaultDurability;
  if (!Object.hasOwn(BLOOD_CONFIG.durabilityLevels, resolvedDurability)) {
    throw new TypeError(`durability must be one of: ${Object.keys(BLOOD_CONFIG.durabilityLevels).join(', ')}`);
  }

  const resolvedBusyTimeoutMs = busyTimeoutMs ?? BLOOD_CONFIG.busyTimeoutMs;
  assertNonNegativeInteger('busyTimeoutMs', resolvedBusyTimeoutMs);

  if (busyRetry !== undefined && (busyRetry === null || typeof busyRetry !== 'object' || Array.isArray(busyRetry))) {
    throw new TypeError('busyRetry must be an object');
  }
  const resolvedBusyRetry = { ...BLOOD_CONFIG.busyRetry, ...(busyRetry ?? {}) };
  assertNonNegativeInteger('busyRetry.maxAttempts', resolvedBusyRetry.maxAttempts);
  assertNonNegativeInteger('busyRetry.baseDelayMs', resolvedBusyRetry.baseDelayMs);
  assertNonNegativeInteger('busyRetry.maxDelayMs', resolvedBusyRetry.maxDelayMs);
  if (resolvedBusyRetry.maxAttempts < 1) {
    throw new TypeError('busyRetry.maxAttempts must be at least 1');
  }
  if (resolvedBusyRetry.maxDelayMs < resolvedBusyRetry.baseDelayMs) {
    throw new TypeError('busyRetry.maxDelayMs must be greater than or equal to busyRetry.baseDelayMs');
  }

  return {
    durability: resolvedDurability,
    busyTimeoutMs: resolvedBusyTimeoutMs,
    busyRetry: resolvedBusyRetry,
  };
}
