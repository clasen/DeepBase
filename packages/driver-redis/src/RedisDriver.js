import { DeepBaseDriver, evaluateQuery, removeKey } from 'deepbase';
import { createClient, WatchError } from 'redis';

const UNCHANGED = Symbol('unchanged');

export class RedisDriver extends DeepBaseDriver {
  constructor({name, prefix, url, ...opts} = {}) {
    super(opts);
    
    this.name = name || prefix || "db";
    this.url = url || "redis://localhost:6379";
    
    this.client = createClient({ url: this.url });
    this._locks = new Map(); // Lock map for concurrent operations on same key
  }
  
  async connect() {
    if (this._connected) return;
    this._connecting ??= this.client.connect().finally(() => { this._connecting = null; });
    await this._connecting;
    this._connected = true;
  }

  async disconnect() {
    if (this._connecting) await this._connecting;
    if (this.client.isOpen) await this.client.disconnect();
    this._connected = false;
  }

  async get(...args) {
    if (args.length === 0) {
      const dic = {};
      for (let key of await this._zeroKeys()) {
        dic[key] = await this.get(key);
      }
      return dic;
    }
    
    const key = args.shift();
    const redisKey = this.name + ":" + key;
    
    const value = await this.client.get(redisKey);
    if (value === null) return null;
    let data = JSON.parse(value);
    for (const segment of args) {
      if (data == null) return null;
      data = data[segment];
    }
    return data;
  }

  /**
   * Run a query descriptor over the object stored at ...path.
   * The value is read from Redis and evaluated in memory; filters are not
   * pushed to the server and no indexes are used.
   * @param {Array<string|number>} path - Path to the queried object
   * @param {object[]} steps - Query descriptor steps
   * @returns {Promise<Array<{id: string, value: any}>>} Matching records
   */
  async query(path, steps) {
    return evaluateQuery(await this.get(...path), steps, { path });
  }
  
  async _queueWrite(key, operation) {
    const previous = this._locks.get(key) ?? Promise.resolve();
    const pending = previous.then(operation, operation);
    this._locks.set(key, pending);
    try {
      await pending;
    } finally {
      if (this._locks.get(key) === pending) this._locks.delete(key);
    }
  }

  // WATCH belongs to a connection. Keep it isolated from writes to other keys.
  async _updateKey(key, edit, replayable) {
    return this.client.executeIsolated(async client => {
      for (;;) {
        await client.watch(key);
        const raw = await client.get(key);
        const value = edit(raw === null ? null : JSON.parse(raw));
        if (value === UNCHANGED) {
          await client.unwatch();
          return;
        }
        const transaction = client.multi();
        if (value === undefined) transaction.del(key);
        else transaction.set(key, JSON.stringify(value));
        try {
          await transaction.exec();
          return;
        } catch (error) {
          // Only retry a confirmed conflict. Never replay a user callback.
          if (!replayable || !(error instanceof WatchError)) throw error;
        }
      }
    });
  }

  async _mutate(path, update, replayable) {
    const [key, ...parts] = path;
    const redisKey = this.name + ':' + key;
    await this._queueWrite(redisKey, () => this._updateKey(redisKey, current => {
      if (!parts.length) return update(current);
      const data = current !== null && typeof current === 'object' ? current : {};
      let parent = data;
      for (const segment of parts.slice(0, -1)) {
        if (!Object.hasOwn(parent, segment) || parent[segment] === null || typeof parent[segment] !== 'object') {
          Object.defineProperty(parent, segment, { value: {}, writable: true, enumerable: true, configurable: true });
        }
        parent = parent[segment];
      }
      const last = parts.at(-1);
      const value = update(Object.hasOwn(parent, last) ? parent[last] : undefined);
      if (value === undefined) delete parent[last];
      else Object.defineProperty(parent, last, { value, writable: true, enumerable: true, configurable: true });
      return data;
    }, replayable));
    return path;
  }

  async set(...args) {
    if (args.length < 2) return;
    const value = args.pop();
    if (args.length > 1) return this._mutate(args, () => value, true);

    const key = this.name + ':' + args[0];
    await this._queueWrite(key, () => value === undefined
      ? this.client.del(key)
      : this.client.set(key, JSON.stringify(value)));
    return args;
  }

  async inc(...args) {
    const amount = args.pop();
    if (args.length > 1) return this._mutate(args, n => (n ?? 0) + amount, true);
    const key = this.name + ':' + args[0];
    await this._queueWrite(key, () => this.client.incrByFloat(key, amount));
    return args;
  }

  async dec(...args) {
    const amount = args.pop();
    return this.inc(...args, -amount);
  }

  async del(...args) {
    if (args.length === 0) {
      for (const key of await this._zeroKeys()) await this.del(key);
      return;
    }
    const key = this.name + ':' + args[0];
    if (args.length === 1) {
      await this._queueWrite(key, () => this.client.del(key));
      return [args[0]];
    }
    await this._queueWrite(key, () => this._updateKey(key, data => {
      let parent = data;
      for (const segment of args.slice(1, -1)) {
        if (parent == null || !Object.hasOwn(parent, segment)) return UNCHANGED;
        parent = parent[segment];
      }
      return removeKey(parent, args.at(-1)) ? data : UNCHANGED;
    }, true));
    return args;
  }

  async add(...keys) {
    const value = keys.pop();
    const id = this.nanoid();
    await this.set(...[...keys, id], value);
    return [...keys, id];
  }
  
  async upd(...args) {
    const func = args.pop();
    return this._mutate(args, func, false);
  }

  async first(...args) {
    const value = await this.get(...args);
    if (value === null || typeof value !== 'object') {
      return undefined;
    }

    for (const key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        return key;
      }
    }

    return undefined;
  }

  async last(...args) {
    const value = await this.get(...args);
    if (value === null || typeof value !== 'object') {
      return undefined;
    }

    let last;
    for (const key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        last = key;
      }
    }

    return last;
  }
  
  async _zeroKeys() {
    const scan = {
      MATCH: this.name + ":*",
      COUNT: 1000,
    };
    
    const keys = [];
    for await (let key of this.client.scanIterator(scan)) {
      keys.push(key.substring(this.name.length + 1));
    }
    
    return keys;
  }
}

export default RedisDriver;
