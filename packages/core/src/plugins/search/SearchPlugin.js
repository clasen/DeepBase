import { normalizeQueryField } from '../../query.js';

const BM25_K1 = 1.2;
const BM25_B = 0.75;

function validatePath(path, label) {
  if (!Array.isArray(path)
    || !path.every((segment) => typeof segment === 'string' || typeof segment === 'number')) {
    throw new TypeError(`${label} must be an array of string or number segments`);
  }
  return path.map(String);
}

/**
 * Split text into lowercase, accent-free terms of letters and digits.
 * @param {string} text - Text to tokenize
 * @returns {string[]} Terms in order of appearance
 */
export function tokenize(text) {
  return foldCase(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

function foldCase(text) {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

function normalizeFields(fields, label, name) {
  if (!Array.isArray(fields)) {
    throw new TypeError(`Search index ${name} ${label} must be an array`);
  }
  return fields.map((field) => normalizeQueryField(field, 'fullTextSearch'));
}

function readTexts(record, field) {
  let current = record;
  for (const segment of field) {
    if (current === null || typeof current !== 'object'
      || !Object.prototype.hasOwnProperty.call(current, segment)) {
      return [];
    }
    current = current[segment];
  }
  if (typeof current === 'string') return [current];
  if (Array.isArray(current)) return current.filter((item) => typeof item === 'string');
  return [];
}

function compareHits(left, right) {
  return right.score - left.score || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
}

class SearchIndex {
  constructor(name, { path, fields = [], tags = [] }) {
    this.name = name;
    this.path = validatePath(path, `Search index ${name} path`);
    this.fields = normalizeFields(fields, 'fields', name);
    this.tagFields = new Map(
      normalizeFields(tags, 'tags', name).map((field) => [field.join('.'), field]),
    );
    if (this.tagFields.size !== tags.length) {
      throw new TypeError(`Search index ${name} tags must not repeat a field`);
    }
    if (this.fields.length === 0 && this.tagFields.size === 0) {
      throw new TypeError(`Search index ${name} requires fields or tags`);
    }
    this.stale = true;
    this.dirty = new Set();
    this.refreshing = Promise.resolve();
    this.reset();
  }

  reset() {
    this.postings = new Map();
    this.vocabulary = null;
    this.tagPostings = new Map([...this.tagFields.keys()].map((field) => [field, new Map()]));
    this.documents = new Map();
    this.totalLength = 0;
  }

  invalidate(path, deleting) {
    const shared = Math.min(path.length, this.path.length);
    for (let index = 0; index < shared; index++) {
      const segment = String(path[index]);
      if (segment === this.path[index]) continue;
      // Deleting a preceding array element can move the collection itself.
      if (deleting && index === path.length - 1 && /^\d+$/.test(segment)
        && /^\d+$/.test(this.path[index]) && Number(segment) < Number(this.path[index])) {
        this.stale = true;
      }
      return;
    }
    if (path.length <= this.path.length
      || (deleting && path.length === this.path.length + 1 && this.isArray !== false)) {
      this.stale = true;
    } else {
      this.dirty.add(String(path[this.path.length]));
    }
  }

  remove(key) {
    const document = this.documents.get(key);
    if (!document) return;
    for (const term of document.terms.keys()) {
      const posting = this.postings.get(term);
      posting.delete(key);
      if (posting.size === 0) {
        this.postings.delete(term);
        this.vocabulary = null;
      }
    }
    for (const [field, values] of document.tags) {
      const postings = this.tagPostings.get(field);
      for (const value of values) {
        const keys = postings.get(value);
        keys.delete(key);
        if (keys.size === 0) postings.delete(value);
      }
    }
    this.totalLength -= document.length;
    this.documents.delete(key);
  }

  add(key, record) {
    const terms = new Map();
    let length = 0;
    for (const field of this.fields) {
      for (const text of readTexts(record, field)) {
        for (const term of tokenize(text)) {
          terms.set(term, (terms.get(term) ?? 0) + 1);
          length++;
        }
      }
    }

    const tags = new Map();
    for (const [name, field] of this.tagFields) {
      const values = new Set(readTexts(record, field).map(foldCase));
      if (values.size > 0) tags.set(name, values);
    }
    if (length === 0 && tags.size === 0) return;

    for (const [term, frequency] of terms) {
      if (!this.postings.has(term)) {
        this.postings.set(term, new Map());
        this.vocabulary = null;
      }
      this.postings.get(term).set(key, frequency);
    }
    for (const [field, values] of tags) {
      const postings = this.tagPostings.get(field);
      for (const value of values) {
        if (!postings.has(value)) postings.set(value, new Set());
        postings.get(value).add(key);
      }
    }
    this.documents.set(key, { terms, tags, length });
    this.totalLength += length;
  }

  matchTags(tags) {
    let candidates = null;
    for (const [field, requested] of Object.entries(tags)) {
      const postings = this.tagPostings.get(field);
      for (const value of typeof requested === 'string' ? [requested] : requested) {
        const keys = postings.get(foldCase(value)) ?? new Set();
        candidates = candidates === null
          ? new Set(keys)
          : new Set([...candidates].filter((key) => keys.has(key)));
      }
    }
    return candidates;
  }

  async refresh(db) {
    if (this.stale) {
      this.stale = false;
      this.isArray = undefined;
      this.dirty.clear();
      let collection;
      try {
        collection = await db.get(...this.path);
      } catch (error) {
        this.stale = true;
        throw error;
      }
      this.reset();
      this.isArray = Array.isArray(collection);
      if (collection !== null && typeof collection === 'object') {
        for (const [key, record] of Object.entries(collection)) this.add(key, record);
      }
      return;
    }

    const keys = [...this.dirty];
    if (keys.length === 0) return;
    this.dirty.clear();
    let records;
    try {
      records = await Promise.all(keys.map((key) => db.get(...this.path, key)));
    } catch (error) {
      for (const key of keys) this.dirty.add(key);
      throw error;
    }
    keys.forEach((key, index) => {
      this.remove(key);
      this.add(key, records[index]);
    });
  }

  expand(term, prefix) {
    if (!prefix) return this.postings.has(term) ? [term] : [];
    const words = this.vocabulary ??= [...this.postings.keys()].sort();
    let low = 0;
    let high = words.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (words[mid] < term) low = mid + 1;
      else high = mid;
    }
    let end = low;
    while (end < words.length && words[end].startsWith(term)) end++;
    return words.slice(low, end);
  }

  score(text, { limit, prefix = false, tags = {} }) {
    if (limit === 0) return [];
    const tokens = tokenize(text);
    const candidates = this.matchTags(tags);
    if (candidates?.size === 0 || (!tokens.length && !candidates)) return [];
    const scores = tokens.length ? this.textScores(tokens, prefix, candidates) : null;
    const hits = [];
    for (const key of scores ? scores.keys() : candidates) {
      hits.push({ key, score: scores ? scores.get(key) : 0 });
      // Discard the lower half in batches, bounding the sort and allocation.
      if (limit !== undefined && hits.length === 2 * limit) {
        hits.sort(compareHits);
        hits.length = limit;
      }
    }
    hits.sort(compareHits);
    if (limit !== undefined && hits.length > limit) hits.length = limit;
    return hits.map(({ key, score }) => ({ key, path: [...this.path, key], score }));
  }

  textScores(tokens, prefix, candidates) {
    const prefixTerm = prefix ? tokens.at(-1) : undefined;
    const terms = [...new Set(tokens)];
    if (this.documents.size === 0) return new Map();

    const count = this.documents.size;
    const averageLength = this.totalLength / count;
    let scores = null;

    for (const term of terms) {
      if (scores?.size === 0) break;
      const allowed = scores ?? candidates;
      const termScores = new Map();
      const expansions = this.expand(term, term === prefixTerm);
      for (const expansion of expansions) {
        const posting = this.postings.get(expansion);
        const idf = Math.log(1 + (count - posting.size + 0.5) / (posting.size + 0.5));
        const keys = allowed && allowed.size < posting.size ? allowed.keys() : posting.keys();
        for (const key of keys) {
          if (allowed && !allowed.has(key)) continue;
          const frequency = posting.get(key);
          if (frequency === undefined) continue;
          const length = this.documents.get(key).length;
          const weight = idf * (frequency * (BM25_K1 + 1))
            / (frequency + BM25_K1 * (1 - BM25_B + BM25_B * length / averageLength));
          termScores.set(key, Math.max(termScores.get(key) ?? 0, weight));
        }
      }

      if (scores === null) {
        scores = termScores;
        continue;
      }
      for (const [key, total] of scores) {
        if (termScores.has(key)) scores.set(key, total + termScores.get(key));
        else scores.delete(key);
      }
    }
    return scores;
  }
}

export class SearchPlugin {
  constructor({ indexes } = {}) {
    if (!indexes || typeof indexes !== 'object' || Array.isArray(indexes)
      || Object.keys(indexes).length === 0) {
      throw new TypeError('fullTextSearch() requires at least one index');
    }
    this.name = 'search';
    this._indexes = new Map(
      Object.entries(indexes).map(([name, options]) => [name, new SearchIndex(name, options ?? {})]),
    );
    this._db = null;
  }

  setup(db) {
    if (this._db && this._db !== db) {
      throw new Error('Search plugin instances cannot be shared between DeepBase instances');
    }
    if (db._plugins.some((plugin) => plugin.execute || plugin.executeSync)) {
      throw new Error('Search plugin must be registered before other middleware plugins to see logical write paths');
    }
    this._db = db;
  }

  dispose() {
    this._db = null;
    for (const index of this._indexes.values()) {
      index.reset();
      index.stale = true;
      index.dirty.clear();
    }
  }

  async execute(context, next) {
    if (context.kind !== 'write') return next();
    // del() args are all path; every other write carries a trailing value.
    const path = context.operation === 'del' ? context.args : context.args.slice(0, -1);
    try {
      return await next();
    } finally {
      for (const index of this._indexes.values()) index.invalidate(path, context.operation === 'del');
    }
  }

  executeSync(context, next) {
    return next();
  }

  _index(name) {
    const index = this._indexes.get(name);
    if (!index) throw new Error(`Search index ${name} is not defined`);
    return index;
  }

  _refresh(index) {
    if (!this._db) {
      throw new Error('Search plugin must be registered with db.use() before searching');
    }
    const db = this._db;
    const run = () => index.refresh(db);
    const result = index.refreshing.then(run, run);
    index.refreshing = result.then(() => undefined, () => undefined);
    return result;
  }

  async query(name, text, options = {}) {
    const index = this._index(name);
    if (typeof text !== 'string') throw new TypeError('search query requires a string');
    const { limit, prefix, tags } = options;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
      throw new TypeError('search limit must be a non-negative integer');
    }
    if (prefix !== undefined && typeof prefix !== 'boolean') {
      throw new TypeError('search prefix must be a boolean');
    }
    if (tags !== undefined) {
      if (tags === null || typeof tags !== 'object' || Array.isArray(tags)) {
        throw new TypeError('search tags must be an object of tag fields');
      }
      for (const [field, values] of Object.entries(tags)) {
        if (!index.tagFields.has(field)) {
          throw new Error(`Search index ${name} has no tag field ${field}`);
        }
        if (typeof values !== 'string'
          && !(Array.isArray(values) && values.every((value) => typeof value === 'string'))) {
          throw new TypeError(`search tags.${field} must be a string or an array of strings`);
        }
      }
    }
    await this._refresh(index);
    return index.score(text, { limit, prefix, tags });
  }

  async rebuild(name) {
    const indexes = name === undefined ? [...this._indexes.values()] : [this._index(name)];
    for (const index of indexes) index.stale = true;
    await Promise.all(indexes.map((index) => this._refresh(index)));
  }
}

export function fullTextSearch(options) {
  return new SearchPlugin(options);
}
