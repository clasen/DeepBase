// Value tags, as written by engine/value.blood.
const NULL = 0x80;
const TRUE = 0x81;
const FALSE = 0x82;
const UINT = 0x83;
const NEG = 0x84;
const F64 = 0x85;
const LONG_STR = 0x86;
const UTF16 = 0x87;
const ARRAY = 0x88;
const SHAPE8 = 0x89;
const OBJECT = 0x8a;
const SHAPE16 = 0x8b;

// Longer strings decode faster through the runtime than one character at a time.
const SHORT_STRING = 24;

const ESCAPED = /[\0\x01]/;

function escapeSegment(segment) {
  return segment.replace(/[\0\x01]/g, char => (char === '\0' ? '\x01\x01' : '\x01\x02'));
}

/**
 * Encode path segments as an engine key: each segment closed by U+0000.
 * @param {Array<string|number>} path - Path segments
 * @param {number} [length] - Segments to use, all by default
 * @returns {string} Engine key
 */
export function encodeKey(path, length = path.length) {
  let key = '';
  for (let i = 0; i < length; i++) {
    const segment = String(path[i]);
    key += (ESCAPED.test(segment) ? escapeSegment(segment) : segment) + '\0';
  }
  return key;
}

function defineField(object, name, value) {
  if (name === '__proto__') {
    Object.defineProperty(object, name, { value, writable: true, enumerable: true, configurable: true });
  } else {
    object[name] = value;
  }
}

function damaged() {
  const error = new Error('deepblood: a stored value is damaged');
  error.code = 'DEEPBLOOD_CORRUPT';
  return error;
}

/**
 * Decode engine values. Objects that share a shape are built by a constructor
 * compiled once for it, which keeps them as fast to read as object literals.
 */
export class Decoder {
  /** @param {(id: number) => Buffer} readShape - Returns the encoded field names of a shape */
  constructor(readShape) {
    let shapes = [];
    let buf = null;
    let at = 0;

    const varint = () => {
      let byte = buf[at++];
      if (byte < 128) return byte;
      let value = byte & 127;
      let scale = 128;
      do {
        byte = buf[at++];
        value += (byte & 127) * scale;
        scale *= 128;
      } while (byte > 127);
      return value;
    };

    // Steps over `length` bytes and returns where they start.
    const take = length => {
      const start = at;
      at += length;
      if (!(at <= buf.length)) throw damaged();
      return start;
    };

    const text = length => {
      const start = take(length);
      const end = at;
      if (length < SHORT_STRING) {
        let out = '';
        let i = start;
        for (; i < end; i++) {
          const byte = buf[i];
          if (byte > 127) break;
          out += String.fromCharCode(byte);
        }
        if (i === end) return out;
      }
      return buf.utf8Slice(start, end);
    };

    const compile = id => {
      const outer = buf;
      const outerAt = at;
      buf = readShape(id);
      at = 0;
      const names = [];
      while (at < buf.length) names.push(value());
      buf = outer;
      at = outerAt;
      // A computed key makes "__proto__" an own field, as JSON.parse does.
      const fields = names.map(name => `${name === '__proto__' ? '["__proto__"]' : JSON.stringify(name)}: value()`);
      return new Function('value', `return () => ({ ${fields.join(', ')} });`)(value);
    };

    const shaped = id => (shapes[id] ??= compile(id))();

    const value = () => {
      const tag = buf[at++];
      if (tag < 0x40) return tag;
      if (tag < 0x80) return text(tag & 0x3f);
      switch (tag) {
        case NULL: return null;
        case TRUE: return true;
        case FALSE: return false;
        case UINT: return varint();
        case NEG: return -varint();
        case F64: return buf.readDoubleLE(take(8));
        case LONG_STR: return text(varint());
        case UTF16: return buf.ucs2Slice(take(varint()), at);
        case ARRAY: {
          const length = varint();
          const array = [];
          for (let i = 0; i < length; i++) array.push(value());
          return array;
        }
        case SHAPE8: return shaped(buf[at++]);
        case SHAPE16: at += 2; return shaped(buf[at - 2] | (buf[at - 1] << 8));
        case OBJECT: {
          const length = varint();
          const names = [];
          for (let i = 0; i < length; i++) names.push(value());
          const object = {};
          for (let i = 0; i < length; i++) defineField(object, names[i], value());
          return object;
        }
        default: throw damaged();
      }
    };

    this.start = (buffer, offset) => {
      buf = buffer;
      at = offset;
    };
    this.varint = varint;
    this.value = value;
    this.forgetShapes = () => {
      shapes = [];
    };
  }
}
