# deepbase/plugins/search

Full-text search included in DeepBase. The plugin keeps an in-memory inverted
index per collection, ranks matches with BM25, and has no dependencies.

## Installation

```bash
npm install deepbase
```

## Usage

```javascript
import DeepBase from 'deepbase';
import { fullTextSearch } from 'deepbase/plugins/search';

const search = fullTextSearch({
  indexes: {
    posts: { path: ['posts'], fields: ['title', 'body', 'author.name', 'tags'] },
  },
});
const db = new DeepBase(driver).use(search);

await db.set('posts', 'a1', { title: 'Búsqueda en DeepBase', tags: ['node'] });

const hits = await search.query('posts', 'busqueda deepbase', { limit: 10 });
// [{ key: 'a1', path: ['posts', 'a1'], score: 0.58 }]
const post = await db.get(...hits[0].path);
```

Each index covers the direct children of `path`, so nested collections such as
`['users', userId, 'notes']` work the same way. `fields` accepts dot-separated
names or arrays of segments. String values and the strings inside arrays are
indexed; other values are ignored.

`query(index, text, options)` returns hits sorted by score, with these options:

- `limit`: maximum number of hits. Without it, every match is returned.
- `prefix`: when `true`, the last term also matches longer terms (`sea` finds
  `search`), for search-as-you-type.

Every term must match. Matching ignores case and accents, and terms are runs of
letters and digits. `tokenize(text)` exposes the same rules.

## Index maintenance

The index is built from a full read of the collection on the first query.
Writes only mark what changed: the next query re-reads the changed records, or
the whole collection when a write replaces it. Writes therefore pay no extra
cost, and queries made before any write read each record once.

Register the search plugin before other middleware plugins such as encryption,
so it sees the logical paths of each write. `use()` throws otherwise. Records
are read through `db.get()`, so encrypted documents are indexed decrypted, and
the in-memory index holds that plaintext.

`migrate()`, `syncAll()`, direct `getDriver()` writes, and other processes
writing to the same storage bypass plugins. Call `rebuild()` (all indexes) or
`rebuild(index)` after them.

CommonJS is also supported:

```javascript
const { fullTextSearch } = require('deepbase/plugins/search');
```
