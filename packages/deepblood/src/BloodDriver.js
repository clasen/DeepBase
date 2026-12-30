import { DeepBaseDriver, evaluateQuery } from 'deepbase';
import fs from 'node:fs';
import * as pathModule from 'node:path';
import { isBusyError, withBusyRetry } from './busy.js';
import { Decoder, encodeKey } from './codec.js';
import { BLOOD_CONFIG, resolveBloodConfig } from './config.js';
import { native } from './native.js';
import { splitQuery } from './query.js';

// First byte of a read, as written by engine/read.blood.
const FOUND_VALUE = 1;
const FOUND_ANCESTOR = 2;

function isObject(value) {
  return value !== null && typeof value === 'object';
}

function isPlainObject(value) {
  return isObject(value) && !Array.isArray(value);
}

function toJson(value) {
  const json = JSON.stringify(value);
  if (json === undefined) {
    throw new TypeError(`deepblood: cannot store a value of type ${typeof value}`);
  }
  return json;
}

function readOwn(value, path) {
  let current = value;
  for (const segment of path) {
    if (current === null || current === undefined || !Object.hasOwn(Object(current), segment)) return null;
    current = current[segment];
  }
  return current;
}

export class BloodDriver extends DeepBaseDriver {
  constructor({ name, path, durability, busyTimeoutMs, busyRetry, autoIndex, ...opts } = {}) {
    super(opts);
    this._supportsRootReplacement = true;

    if (typeof path !== 'string' || path.trim() === '' || !pathModule.isAbsolute(path)) {
      throw new TypeError('BloodDriver requires an absolute "path" option.');
    }

    const config = resolveBloodConfig({ durability, busyTimeoutMs, busyRetry, autoIndex });
    this.name = name || 'default';
    this.path = pathModule.resolve(path);
    this.fileName = pathModule.join(this.path, `${this.name}.dblood`);
    this.durability = config.durability;
    this.busyTimeoutMs = config.busyTimeoutMs;
    this.busyRetry = config.busyRetry;
    this.autoIndex = config.autoIndex;

    this._handle = null;
    this._buffer = null;
    this._decoder = null;
    this._opChanged = false;
    this._connectPromise = null;
    this._pendingWrites = [];
    this._drainingWrites = false;
    this._indexing = false;
  }

  _openSync() {
    if (this._connected) return;

    fs.mkdirSync(this.path, { recursive: true });
    this._handle = this._openHandle(this.fileName);
    this._buffer = native.buffer(this._handle, 0);
    this._decoder = new Decoder(id => native.shape(this._handle, id));
    this._connected = true;
  }

  _openHandle(fileName) {
    const { log, reclaimBytes, index, readBuffer, durabilityLevels } = BLOOD_CONFIG;
    return native.open(
      fileName,
      this.busyTimeoutMs,
      durabilityLevels[this.durability],
      log.checkpointBytes,
      reclaimBytes,
      log.reservedBytes,
      readBuffer.initialBytes,
      index.minRecords,
      index.afterScans,
      this.autoIndex ? index.maxPerCollection : 0,
    );
  }

  async connect() {
    if (this._connected) return;
    if (!this._connectPromise) {
      this._connectPromise = withBusyRetry(() => this._openSync(), this.busyRetry)
        .finally(() => {
          this._connectPromise = null;
        });
    }
    return this._connectPromise;
  }

  async disconnect() {
    return this._runExclusive(async () => {
      if (this._connectPromise) {
        await this._connectPromise;
      }
      this._closeConnection();
    });
  }

  _closeConnection() {
    if (!this._connected) return;
    const handle = this._handle;
    this._handle = null;
    this._buffer = null;
    this._decoder = null;
    this._connected = false;
    native.close(handle);
  }

  /**
   * Queue a synchronous write. Writes that pile up while a commit runs are
   * committed together, so concurrent callers share one transaction.
   * @param {Function} operation - Runs inside the write transaction
   * @returns {Promise<unknown>} Resolves with operation's result after the commit
   */
  _runWrite(operation) {
    return this._enqueueWrite(operation, true);
  }

  /**
   * Queue an async operation that must run alone, outside any transaction,
   * after every write queued before it.
   * @param {Function} operation - Async operation
   * @returns {Promise<unknown>} Operation's result
   */
  _runExclusive(operation) {
    return this._enqueueWrite(operation, false);
  }

  _enqueueWrite(operation, batchable) {
    return new Promise((resolve, reject) => {
      this._pendingWrites.push({ operation, batchable, resolve, reject });
      if (!this._drainingWrites) {
        this._drainingWrites = true;
        queueMicrotask(() => this._drainWrites());
      }
    });
  }

  async _drainWrites() {
    try {
      while (this._pendingWrites.length > 0) {
        if (!this._pendingWrites[0].batchable) {
          const entry = this._pendingWrites.shift();
          try {
            entry.resolve(await entry.operation());
          } catch (error) {
            entry.reject(error);
          }
          continue;
        }

        // Awaiting the connection also yields, so writes issued in the same
        // tick join this batch.
        let connectError = null;
        try {
          await this.connect();
        } catch (error) {
          connectError = error;
        }
        const batch = this._takeWriteBatch();
        if (connectError) {
          for (const entry of batch) entry.reject(connectError);
          continue;
        }

        let results;
        try {
          results = await withBusyRetry(() => this._commitWriteBatch(batch), this.busyRetry);
        } catch (error) {
          for (const entry of batch) entry.reject(error);
          continue;
        }
        batch.forEach((entry, index) => {
          const result = results[index];
          if (result.ok) entry.resolve(result.value);
          else entry.reject(result.error);
        });
      }
    } finally {
      this._drainingWrites = false;
    }
  }

  _takeWriteBatch() {
    const pending = this._pendingWrites;
    let count = 0;
    while (count < pending.length && count < BLOOD_CONFIG.writeBatchMaxOps && pending[count].batchable) {
      count += 1;
    }
    return pending.splice(0, count);
  }

  /**
   * Run a batch in one transaction. A write that fails before changing
   * anything only rejects itself. One that fails half way forces a rollback,
   * and the batch runs again without it.
   */
  _commitWriteBatch(batch) {
    const results = new Array(batch.length);
    for (;;) {
      try {
        native.begin(this._handle);
        if (this._runBatch(batch, results)) {
          native.commit(this._handle);
          return results;
        }
      } catch (error) {
        if (error?.code !== 'DEEPBLOOD_FAULT') this._rollback();
        throw this._afterError(error);
      }
      this._rollback();
    }
  }

  _runBatch(batch, results) {
    for (let index = 0; index < batch.length; index++) {
      if (results[index]?.ok === false) continue;
      this._opChanged = false;
      try {
        results[index] = { ok: true, value: batch[index].operation() };
      } catch (error) {
        if (error?.code === 'DEEPBLOOD_FAULT') throw error;
        results[index] = { ok: false, error };
        if (this._opChanged) return false;
      }
    }
    return true;
  }

  _rollback() {
    // Shape ids handed out by the undone transaction will be used again.
    this._decoder.forgetShapes();
    native.rollback(this._handle);
  }

  /** After an engine fault its memory, open transaction included, is rebuilt from the files. */
  _afterError(error) {
    if (error?.code === 'DEEPBLOOD_FAULT') {
      this._decoder.forgetShapes();
      native.reopen(this._handle);
    }
    return error;
  }

  /**
   * Finish a native read: position the decoder on its result.
   * @param {number} length - Result length, negative when it is in a new buffer
   * @returns {number} Result length
   */
  _receive(length) {
    if (length < 0) this._buffer = native.buffer(this._handle, 0);
    this._decoder.start(this._buffer, 0);
    return Math.abs(length);
  }

  /** Drop the buffer that a very large read needed. */
  _releaseBuffer() {
    const { initialBytes, keepBytes } = BLOOD_CONFIG.readBuffer;
    if (this._buffer.length > keepBytes) this._buffer = native.buffer(this._handle, initialBytes);
  }

  /**
   * @param {Array<string|number>} path - Path to read
   * @returns {{found: number, depth: number, value: any}} What is stored at the
   *   path; for FOUND_ANCESTOR, the value stored at its first `depth` segments
   */
  _read(path) {
    try {
      this._receive(native.get(this._handle, encodeKey(path)));
      const decoder = this._decoder;
      const found = decoder.value();
      const depth = found === FOUND_ANCESTOR ? decoder.varint() : 0;
      const value = found === 0 ? null : decoder.value();
      this._releaseBuffer();
      return { found, depth, value };
    } catch (error) {
      throw this._afterError(error);
    }
  }

  _getSync(path) {
    const { found, depth, value } = this._read(path);
    if (found === FOUND_VALUE) return value;
    return isObject(value) ? readOwn(value, path.slice(depth)) : null;
  }

  async get(...args) {
    if (!this._connected) await this.connect();
    return this._getSync(args);
  }

  getSync(...args) {
    this._openSync();
    return this._getSync(args);
  }

  async query(path, steps) {
    await this.connect();
    const plan = splitQuery(steps);
    const records = this._queryNative(path, plan.native);
    if (records === null) return evaluateQuery(this._getSync(path), steps, { path });
    if (plan.rest.length === 0) return records;

    // evaluateQuery() sorts by id, so ids that sort like the current order stand in for the real ones.
    const width = String(records.length).length;
    const ordered = Object.fromEntries(
      records.map((record, index) => [`#${String(index).padStart(width, '0')}`, record.value]),
    );
    return evaluateQuery(ordered, plan.rest, { path })
      .map(({ id, value }) => ({ id: records[Number(id.slice(1))].id, value }));
  }

  /**
   * @param {Array<string|number>} path - Queried path
   * @param {string} steps - Encoded steps
   * @returns {{id: string, value: any}[]|null} Records, or null when only evaluateQuery() can tell
   */
  _queryNative(path, steps) {
    try {
      const length = native.query(this._handle, encodeKey(path), steps);
      if (length === null) return null;
      this._receive(length);
      const decoder = this._decoder;
      const records = new Array(decoder.varint());
      for (let i = 0; i < records.length; i++) records[i] = { id: decoder.value(), value: decoder.value() };
      this._releaseBuffer();
      if (native.wish(this._handle)) this._buildIndex();
      return records;
    } catch (error) {
      throw this._afterError(error);
    }
  }

  /** Build the index that recent scans call for. Reads go on meanwhile, and writes wait. */
  _buildIndex() {
    if (this._indexing) return;
    this._indexing = true;
    this._runExclusive(async () => {
      if (this._connected) await native.buildIndex(this._handle);
    }).catch(error => {
      // No caller waits for this. A busy database gets its index once more scans call for it.
      if (!isBusyError(error)) process.emitWarning(`deepblood could not build an index: ${error.message}`, { code: error.code });
    }).finally(() => {
      this._indexing = false;
    });
  }

  async set(...args) {
    if (args.length === 0) {
      throw new Error('set() requires at least one argument');
    }

    if (args.length === 1) {
      const rows = this._toRows(args[0]);
      return this._runWrite(() => {
        this._replaceRoot(rows);
        return [];
      });
    }

    const json = toJson(args.pop());
    const key = encodeKey(args);
    return this._runWrite(() => {
      this._put(args, key, json);
      return args;
    });
  }

  async del(...keys) {
    if (keys.length === 0) {
      return this._runWrite(() => {
        native.clear(this._handle);
        this._opChanged = true;
      });
    }

    const key = encodeKey(keys);
    return this._runWrite(() => {
      while (native.del(this._handle, key) === 1) {
        if (this._openAncestor(keys, null)) break;
      }
      this._opChanged = true;
    });
  }

  _replaceRoot(rows) {
    native.clear(this._handle);
    this._opChanged = true;
    this._putRows(rows);
  }

  _put(path, key, json) {
    while (native.set(this._handle, key, json) === 1) {
      if (this._openAncestor(path, json)) break;
    }
    this._opChanged = true;
  }

  _putRows(rows) {
    for (const [key, json] of rows) native.set(this._handle, key, json);
  }

  /**
   * Resolve a write below a value stored in one piece. Arrays are edited in
   * place; an object becomes one row per field so the write can be tried again.
   * @param {Array<string|number>} path - Written path
   * @param {string|null} json - New value, or null for a deletion
   * @returns {boolean} True when nothing is left to write
   */
  _openAncestor(path, json) {
    const { depth, value } = this._read(path);
    const parentKey = encodeKey(path, depth);
    if (Array.isArray(value)) {
      const edited = this._editArrayRow(value, path.slice(depth), json);
      if (edited !== null) native.set(this._handle, parentKey, edited);
      return true;
    }

    if (json === null && !(isObject(value) && Object.hasOwn(value, path[depth]))) return true;
    const rows = isObject(value) ? this._toRows(value, parentKey) : [];
    native.split(this._handle, parentKey);
    this._opChanged = true;
    this._putRows(rows);
    return false;
  }

  /** One [key, json] row per leaf of an object; empty objects count as leaves. */
  _toRows(object, prefix = '', rows = []) {
    for (const [name, value] of Object.entries(object)) {
      const key = prefix + encodeKey([name]);
      if (isPlainObject(value) && Object.keys(value).length > 0) {
        this._toRows(value, key, rows);
      } else {
        rows.push([key, toJson(value)]);
      }
    }
    return rows;
  }

  async inc(...args) {
    const i = args.pop();
    return this.upd(...args, n => n + i);
  }

  async dec(...args) {
    const i = args.pop();
    return this.upd(...args, n => n - i);
  }

  async add(...keys) {
    const value = keys.pop();
    const id = this.nanoid();
    await this.set(...[...keys, id], value);
    return [...keys, id];
  }

  async upd(...args) {
    const func = args.pop();
    const key = encodeKey(args);
    return this._runWrite(() => {
      const value = func(this._getSync(args));
      if (args.length === 0) this._replaceRoot(this._toRows(value));
      else this._put(args, key, toJson(value));
      return args;
    });
  }

  /**
   * Verify every piece of the database file through a temporary connection.
   * @returns {Promise<string>} "ok", or what is wrong
   */
  async checkIntegrity() {
    return this._runExclusive(() => withBusyRetry(() => this._checkFile(this.fileName), this.busyRetry));
  }

  /**
   * Copy the database to `destination` while it stays in use, and verify the copy.
   * @param {string} destination - File to create
   * @returns {Promise<string>} destination
   */
  async backup(destination) {
    return this._runExclusive(async () => {
      const target = pathModule.resolve(destination);
      if (target === this.fileName) throw new TypeError('deepblood: backup destination is the database itself');
      const source = await withBusyRetry(() => this._openExisting(this.fileName), this.busyRetry);
      try {
        fs.mkdirSync(pathModule.dirname(target), { recursive: true });
        await native.copy(source, target);
      } finally {
        native.close(source);
      }

      // Opening the copy folds its log, which leaves a single file.
      const status = this._checkFile(target);
      if (status !== 'ok') {
        const error = new Error(
          `deepblood: backup verification failed for ${destination}: ${status}. ` +
          'The corrupt file was left in place for inspection; do not restore from it.',
        );
        error.code = 'DEEPBLOOD_BACKUP_CORRUPT';
        throw error;
      }
      return destination;
    });
  }

  /** Pack every row again and give the free space back to the system. */
  async vacuum() {
    return this._checkpoint(true);
  }

  /** Fold the log into the main file. */
  async checkpoint() {
    return this._checkpoint(false);
  }

  _checkpoint(pack) {
    return this._runExclusive(async () => {
      await this.connect();
      try {
        await withBusyRetry(() => native.checkpoint(this._handle, pack ? 2 : 0), this.busyRetry);
      } catch (error) {
        throw this._afterError(error);
      }
    });
  }

  _openExisting(fileName) {
    fs.accessSync(fileName);
    return this._openHandle(fileName);
  }

  _checkFile(fileName) {
    const handle = this._openExisting(fileName);
    try {
      return native.check(handle);
    } finally {
      native.close(handle);
    }
  }

  async first(...args) {
    await this.connect();
    return this._boundaryKey(args, false);
  }

  async last(...args) {
    await this.connect();
    return this._boundaryKey(args, true);
  }

  _boundaryKey(path, newest) {
    try {
      const length = this._receive(native.boundary(this._handle, encodeKey(path), newest ? 1 : 0));
      if (length > 0) return this._decoder.value();
    } catch (error) {
      throw this._afterError(error);
    }
    const value = this._getSync(path);
    return isObject(value) ? Object.keys(value).at(newest ? -1 : 0) : undefined;
  }
}

export default BloodDriver;
