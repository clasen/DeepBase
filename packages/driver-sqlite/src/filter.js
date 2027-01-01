import { createHash } from 'node:crypto';

/**
 * SQL for the where() steps that open a query.
 *
 * SQLite only picks candidates, and evaluateQuery() decides. Every condition
 * here may keep a record that does not match, and must never lose one that does.
 *
 * Fields are compared through a sort key made from their JSON text. A number
 * parsed by SQLite can differ from JavaScript's in its last digits, and from one
 * SQLite version to the next, which would corrupt an index built on it.
 */

const EQUALITY_OPERATORS = new Set(['=', '==', 'in']);
const LOWER_BOUND_OPERATORS = new Set(['>', '>=']);
const UPPER_BOUND_OPERATORS = new Set(['<', '<=']);

const INDEX_PREFIX = 'deepbase_auto_';
// Longer strings are compared by their start, so an index stays small.
const TEXT_KEY_LENGTH = 64;
// Sort key of a document SQLite cannot parse, such as one nested too deep.
const OPAQUE_KEY = "x'ff'";
// SQLite orders strings by code point and JavaScript by UTF-16 unit. Both agree
// while the compared string stays below the surrogates.
const SAME_ORDER_TEXT = /^[\0-\uD7FF]*$/;
// SQLite does not reach array elements, nor their length, by property name.
const ARRAY_PROPERTY = /^(?:0|[1-9]\d*|length)$/;

const textLiteral = text => `'${text.replaceAll("'", "''")}'`;
const blobLiteral = text => `x'${Buffer.from(text).toString('hex')}'`;
const jsonPath = field => textLiteral(['$', ...field.map(segment => `"${segment}"`)].join('.'));
const digest = text => createHash('sha1').update(text).digest('hex').slice(0, 12);

/** Non-integers sort by their first three decimals, cut from the JSON text. */
function realKey(json) {
  return `CAST(CASE
    WHEN NOT instr(${json}, 'e') THEN
      rtrim(rtrim(${json}, '0123456789'), '.') || substr(${json} || '00', instr(${json}, '.') + 1, 3)
    WHEN instr(${json}, 'e-') THEN '0'
    ELSE substr(${json}, 1, 1) || '9999999999999999999' END AS INTEGER)`;
}

/** Sort key of the value at a JSON path: NULL when it is missing, an object or an array. */
function sortKey(document, path) {
  return `CASE json_type(${document}, ${path})
    WHEN 'text' THEN substr(json_extract(${document}, ${path}), 1, ${TEXT_KEY_LENGTH})
    WHEN 'integer' THEN CAST((${document} -> ${path}) || '000' AS INTEGER)
    WHEN 'real' THEN ${realKey(`(${document} -> ${path})`)}
    WHEN 'false' THEN x'00' WHEN 'true' THEN x'01' WHEN 'null' THEN x'02' END`;
}

function isSearchableField(field) {
  return field.every(segment => !ARRAY_PROPERTY.test(segment) && JSON.stringify(segment) === `"${segment}"`);
}

/** Values a stored field can equal, each one as JSON. */
function comparableValues(values) {
  return values
    .filter(value => value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value))
    .map(value => JSON.stringify(value));
}

/** Turn a where() step into a condition on a sort key, or null when SQLite cannot help. */
function compileStep({ field, operator, value }) {
  if (!isSearchableField(field)) return null;

  if (EQUALITY_OPERATORS.has(operator)) {
    return {
      field,
      equality: true,
      parameter: JSON.stringify(comparableValues(operator === 'in' ? value : [value])),
      matches: (key, parameter) => `${key} IN (SELECT ${sortKey('item.value', "'$'")} FROM json_each(${parameter}) AS item)`,
    };
  }

  const isText = typeof value === 'string' && SAME_ORDER_TEXT.test(value);
  if (!isText && !Number.isFinite(value)) return null;
  const bound = parameter => `(SELECT ${sortKey(parameter, "'$'")})`;
  const [lowest, highest] = isText ? ["''", "x''"] : ['-9223372036854775808', '9223372036854775807'];
  const range = { field, equality: false, parameter: JSON.stringify(value) };
  if (LOWER_BOUND_OPERATORS.has(operator)) {
    return { ...range, matches: (key, parameter) => `${key} BETWEEN ${bound(parameter)} AND ${highest}` };
  }
  if (UPPER_BOUND_OPERATORS.has(operator)) {
    return { ...range, matches: (key, parameter) => `${key} BETWEEN ${lowest} AND ${bound(parameter)}` };
  }
  return null;
}

/** Key range of the whole table. SQLite sorts every string before an empty blob. */
export const ROOT_RANGE = Object.freeze(['', new Uint8Array()]);

/** SQL over the rows below one path. */
class Collection {
  /** @param {Array<string|Uint8Array>} range - Half-open key range */
  constructor([start, end]) {
    this.inRange = `key >= ${textLiteral(start)} AND key < ${typeof end === 'string' ? textLiteral(end) : "x''"}`;
    this.indexPrefix = `${INDEX_PREFIX}${digest(this.inRange)}_`;

    // Bytes, because SQLite's text functions stop at a NUL character.
    this.tail = `substr(CAST(key AS BLOB), ${Buffer.byteLength(start) + 1})`;
    // instr() is NULL for the empty tail of a record whose id is "".
    this.firstDot = `ifnull(instr(${this.tail}, x'2e'), 0)`;
    const unescaped = `replace(replace(${this.tail}, '\\\\', '__'), '\\.', '__')`;
    // Levels below the record. "\." and "\\" are characters of a name.
    this.depth = `CASE ${this.firstDot} WHEN 0 THEN 0 ELSE
      length(CAST(${unescaped} AS BLOB)) - length(CAST(replace(${unescaped}, '.', '') AS BLOB)) END`;
    this.isWholeRecord = `(${this.depth} = 0 AND NOT EXISTS (
      SELECT 1 FROM deepbase AS child WHERE child.key >= record.key || '.' AND child.key < record.key || '/'))`;
  }

  /**
   * Sort key of a field from any row that can hold it: the record, the field
   * itself, or an object between them.
   */
  fieldKey(field, escapeName) {
    const levels = field.map((_, index) => {
      const suffix = field.slice(0, index + 1).map(segment => `.${escapeName(segment)}`).join('');
      return {
        reached: `substr(CAST(key AS BLOB), -${Buffer.byteLength(suffix)}) = ${blobLiteral(suffix)}`,
        key: sortKey('value', jsonPath(field.slice(index + 1))),
      };
    });
    const inRecord = sortKey('value', jsonPath(field));
    // Most rows are settled by the first two cases, without working out their depth.
    return `CASE
      WHEN NOT json_valid(value) THEN ${OPAQUE_KEY}
      WHEN NOT ${this.firstDot} THEN ${inRecord}
      WHEN NOT instr(${this.tail}, x'5c') AND NOT (${levels.map(level => level.reached).join(' OR ')}) THEN NULL
      ELSE CASE ${this.depth} WHEN 0 THEN ${inRecord}
        ${levels.map(({ reached, key }, index) => `WHEN ${index + 1} THEN CASE WHEN ${reached} THEN ${key} END`).join(' ')} END END`;
  }
}

/**
 * Compile the where() steps that open a chain.
 * @param {object[]} steps - Query descriptor steps
 * @param {Array<string|Uint8Array>} range - Key range of the collection
 * @param {Function} escapeName - Escapes one path segment as it is stored
 * @returns {Filter|null} Null when no step narrows the records
 */
export function compileFilter(steps, range, escapeName) {
  if (range[0].includes('\0')) return null;
  const end = steps.findIndex(step => step.type !== 'where');
  const conditions = (end === -1 ? steps : steps.slice(0, end)).map(compileStep).filter(Boolean);
  return conditions.length === 0 ? null : new Filter(conditions, new Collection(range), escapeName);
}

class Filter {
  constructor(conditions, collection, escapeName) {
    this._collection = collection;
    this._conditions = conditions.map(({ field, equality, parameter, matches }, position) => {
      const key = collection.fieldKey(field, escapeName);
      return {
        name: `kept${position}`,
        equality,
        parameter,
        key,
        matches: matches(key, `?${position + 1}`),
        index: `${collection.indexPrefix}${digest(key)}`,
      };
    });
    this.parameters = this._conditions.map(condition => condition.parameter);
    this.indexPrefix = collection.indexPrefix;
    /** Identifies the collection and the filtered fields, whatever the values. */
    this.shape = this._conditions.map(condition => condition.index).join();
  }

  /** Condition an index of the file can answer, equality first. */
  findIndexed(indexes) {
    const indexed = this._conditions.filter(condition => indexes.has(condition.index));
    return indexed.find(condition => condition.equality) ?? indexed[0];
  }

  /** Count the first rows, up to the limit in the last parameter, and those each condition keeps. */
  measure() {
    const kept = this._conditions.map(({ matches, name }) => `TOTAL(${matches}) AS ${name}`);
    return `SELECT COUNT(*) AS total, ${kept.join(', ')} FROM (
      SELECT key, value FROM deepbase WHERE ${this._collection.inRange} ORDER BY key LIMIT ?${kept.length + 1})`;
  }

  /** Condition that keeps the fewest rows, from the counts of measure(). */
  findNarrowest(counts) {
    return this._conditions.reduce((best, other) => (counts[other.name] < counts[best.name] ? other : best));
  }

  /** Candidates read through the index of a condition. */
  selectIndexed(condition) {
    const source = `INDEXED BY ${condition.index}`;
    return `${this._select(source, `${condition.key} IS NOT NULL AND ${condition.matches}`, condition)}
      UNION ALL
      ${this._select(source, `${condition.key} IS NOT NULL AND ${condition.key} = ${OPAQUE_KEY}`, condition)}`;
  }

  /** Candidates read by visiting every row of the collection. */
  selectScanned(condition) {
    return this._select('', this._keeps(condition), condition);
  }

  /**
   * `whole` tells the rows that hold a complete record. Those have to pass every
   * condition. Any other row makes its record a candidate through `first` alone.
   */
  _select(source, keepsFirst, first) {
    const { inRange, isWholeRecord } = this._collection;
    const others = this._conditions.filter(condition => condition !== first).map(other => this._keeps(other));
    return `SELECT key, value, ${isWholeRecord} AS whole FROM deepbase AS record ${source}
      WHERE ${inRange} AND ${keepsFirst}
      ${others.length > 0 ? `AND ((${others.join(' AND ')}) OR NOT ${isWholeRecord})` : ''}`;
  }

  _keeps({ matches }) {
    return `(${matches} OR NOT json_valid(value))`;
  }

  createIndex({ index, key }) {
    return `CREATE INDEX IF NOT EXISTS ${index} ON deepbase(${key})
      WHERE ${this._collection.inRange} AND ${key} IS NOT NULL`;
  }
}

/** Names of the automatic indexes in the file. */
export function listIndexes(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND substr(name, 1, ?) = ?")
    .all(INDEX_PREFIX.length, INDEX_PREFIX)
    .map(row => row.name);
}

export function dropIndexes(db) {
  for (const name of listIndexes(db)) db.exec(`DROP INDEX IF EXISTS ${name}`);
}
