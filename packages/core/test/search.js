import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DeepBase } from 'deepbase';
import { encryptedDocument } from 'deepbase/plugins/encryption';
import { fullTextSearch, tokenize } from 'deepbase/plugins/search';
import { MemoryDriver } from './memory-driver.js';

const require = createRequire(import.meta.url);

class CountingDriver extends MemoryDriver {
  constructor() {
    super();
    this.reads = [];
  }

  async get(...path) {
    this.reads.push(path);
    return super.get(...path);
  }
}

function postsSearch() {
  return fullTextSearch({
    indexes: {
      posts: { path: ['posts'], fields: ['title', 'body', 'author.name', 'tags'] },
    },
  });
}

function keys(hits) {
  return hits.map((hit) => hit.key);
}

describe('deepbase/plugins/search', function() {
  it('requires explicit indexes with path and fields', function() {
    assert.throws(() => fullTextSearch(), /at least one index/);
    assert.throws(() => fullTextSearch({ indexes: {} }), /at least one index/);
    assert.throws(() => fullTextSearch({ indexes: { posts: { fields: ['title'] } } }), /path/);
    assert.throws(() => fullTextSearch({ indexes: { posts: { path: ['posts'], fields: [] } } }), /fields/);
  });

  it('tokenizes without case or accents', function() {
    assert.deepStrictEqual(tokenize('Canción de AÑO, v2.0!'), ['cancion', 'de', 'ano', 'v2', '0']);
    assert.deepStrictEqual(tokenize('  ... '), []);
  });

  it('ranks records matching every term across nested and array fields', async function() {
    const search = postsSearch();
    const db = new DeepBase(new MemoryDriver()).use(search);
    await db.set('posts', 'a', { title: 'Búsqueda en DeepBase', body: 'plugin de búsqueda', tags: ['node'] });
    await db.set('posts', 'b', { title: 'Drivers', body: 'deepbase con sqlite y una búsqueda larga de varias palabras más' });
    await db.set('posts', 'c', { title: 'Otro tema', author: { name: 'Búsqueda Pérez' } });
    await db.set('posts', 'd', { title: 42 });

    assert.deepStrictEqual(keys(await search.query('posts', 'BUSQUEDA deepbase')), ['a', 'b']);
    assert.deepStrictEqual(keys(await search.query('posts', 'perez')), ['c']);
    assert.deepStrictEqual(keys(await search.query('posts', 'node')), ['a']);
    assert.deepStrictEqual(keys(await search.query('posts', 'búsqueda', { limit: 1 })), ['a']);
    assert.deepStrictEqual(await search.query('posts', 'missing'), []);
    assert.deepStrictEqual(await search.query('posts', '  '), []);

    const [hit] = await search.query('posts', 'node');
    assert.deepStrictEqual(hit.path, ['posts', 'a']);
    assert.ok(hit.score > 0);
  });

  it('matches the last term by prefix only when requested', async function() {
    const search = postsSearch();
    const db = new DeepBase(new MemoryDriver()).use(search);
    await db.set('posts', 'a', { title: 'plugin search' });
    await db.set('posts', 'b', { title: 'plugins everywhere' });

    assert.deepStrictEqual(keys(await search.query('posts', 'plug')), []);
    assert.deepStrictEqual((keys(await search.query('posts', 'plug', { prefix: true }))).sort(), ['a', 'b']);
    assert.deepStrictEqual(keys(await search.query('posts', 'sear plugin', { prefix: false })), []);
    assert.deepStrictEqual(keys(await search.query('posts', 'plugin sea', { prefix: true })), ['a']);
    await assert.rejects(search.query('posts', 'x', { prefix: 'yes' }), /boolean/);
    await assert.rejects(search.query('posts', 'x', { limit: -1 }), /non-negative/);
    await assert.rejects(search.query('nope', 'x'), /not defined/);
  });

  it('filters by whole tag values across tag fields', async function() {
    const search = fullTextSearch({
      indexes: {
        posts: { path: ['posts'], fields: ['title'], tags: ['tags', 'meta.category'] },
      },
    });
    const db = new DeepBase(new MemoryDriver()).use(search);
    await db.set('posts', 'a', { title: 'deepbase intro', tags: ['Node', 'SQLite'], meta: { category: 'Guías' } });
    await db.set('posts', 'b', { title: 'deepbase drivers', tags: ['node-js', 'sqlite'] });
    await db.set('posts', 'c', { title: 'untitled', tags: 'node' });
    await db.set('posts', 'd', { tags: ['node'] });

    assert.deepStrictEqual(keys(await search.query('posts', 'deepbase', { tags: { tags: 'node' } })), ['a']);
    assert.deepStrictEqual(keys(await search.query('posts', 'deepbase', { tags: { tags: ['sqlite'] } })), ['a', 'b']);
    assert.deepStrictEqual(
      keys(await search.query('posts', 'deepbase', { tags: { tags: ['sqlite', 'node-js'] } })),
      ['b'],
    );
    assert.deepStrictEqual(
      keys(await search.query('posts', '', { tags: { 'meta.category': 'guias', tags: 'node' } })),
      ['a'],
    );
    assert.deepStrictEqual(await search.query('posts', '', { tags: { tags: 'node' } }), [
      { key: 'a', path: ['posts', 'a'], score: 0 },
      { key: 'c', path: ['posts', 'c'], score: 0 },
      { key: 'd', path: ['posts', 'd'], score: 0 },
    ]);
    assert.deepStrictEqual(keys(await search.query('posts', 'node')), []);
    assert.deepStrictEqual(keys(await search.query('posts', 'deepbase', { tags: { tags: [] } })).sort(), ['a', 'b']);
    assert.deepStrictEqual(await search.query('posts', '', { tags: {} }), []);
    assert.deepStrictEqual(await search.query('posts', '', { tags: { tags: 'missing' } }), []);

    await db.set('posts', 'd', 'tags', ['rust']);
    await db.del('posts', 'c');
    assert.deepStrictEqual(keys(await search.query('posts', '', { tags: { tags: 'node' } })), ['a']);
    assert.deepStrictEqual(keys(await search.query('posts', '', { tags: { tags: 'rust' } })), ['d']);

    await assert.rejects(search.query('posts', '', { tags: { author: 'x' } }), /no tag field author/);
    await assert.rejects(search.query('posts', '', { tags: { tags: [1] } }), /string or an array/);
    await assert.rejects(search.query('posts', '', { tags: ['node'] }), /object of tag fields/);
  });

  it('accepts tag-only indexes and rejects repeated tag fields', async function() {
    assert.throws(
      () => fullTextSearch({ indexes: { posts: { path: ['posts'], tags: ['tags', 'tags'] } } }),
      /must not repeat/,
    );
    const search = fullTextSearch({ indexes: { posts: { path: ['posts'], tags: ['tags'] } } });
    const db = new DeepBase(new MemoryDriver()).use(search);
    await db.set('posts', 'a', { tags: ['x'] });
    assert.deepStrictEqual(keys(await search.query('posts', '', { tags: { tags: 'X' } })), ['a']);
    assert.deepStrictEqual(await search.query('posts', 'x'), []);
  });

  it('follows every write operation that reaches the index path', async function() {
    const search = postsSearch();
    const db = new DeepBase(new MemoryDriver()).use(search);
    await db.set('posts', 'a', { title: 'alpha' });
    assert.deepStrictEqual(keys(await search.query('posts', 'alpha')), ['a']);

    await db.set('posts', 'a', 'title', 'beta');
    assert.deepStrictEqual(keys(await search.query('posts', 'alpha')), []);
    assert.deepStrictEqual(keys(await search.query('posts', 'beta')), ['a']);

    await db.upd('posts', 'a', (post) => ({ ...post, body: 'gamma' }));
    assert.deepStrictEqual(keys(await search.query('posts', 'beta gamma')), ['a']);

    const [, id] = await db.add('posts', { title: 'delta' });
    assert.deepStrictEqual(keys(await search.query('posts', 'delta')), [id]);

    await db.pop('posts');
    assert.deepStrictEqual(keys(await search.query('posts', 'delta')), []);

    await db.del('posts', 'a');
    assert.deepStrictEqual(keys(await search.query('posts', 'beta')), []);

    await db.set('posts', { x: { title: 'epsilon' } });
    assert.deepStrictEqual(keys(await search.query('posts', 'epsilon')), ['x']);

    await db.del();
    assert.deepStrictEqual(keys(await search.query('posts', 'epsilon')), []);
  });

  it('reindexes shifted array records and removes obsolete paths', async function() {
    const search = postsSearch();
    const db = new DeepBase(new MemoryDriver()).use(search);
    await db.set('posts', ['one', 'two', 'three'].map(title => ({ title })));
    await search.query('posts', 'one');
    await db.shift('posts');
    assert.deepStrictEqual(keys(await search.query('posts', 'two')), ['0']);
    assert.deepStrictEqual(keys(await search.query('posts', 'three')), ['1']);
    await db.del('posts', 0);
    assert.deepStrictEqual(keys(await search.query('posts', 'three')), ['0']);
  });

  it('refreshes an indexed path when an ancestor array shifts', async function() {
    const search = fullTextSearch({
      indexes: { posts: { path: ['users', 1, 'posts'], fields: ['title'] } },
    });
    const db = new DeepBase(new MemoryDriver()).use(search);
    await db.set('users', ['one', 'two', 'three'].map(title => ({ posts: { a: { title } } })));
    assert.deepStrictEqual(keys(await search.query('posts', 'two')), ['a']);
    await db.shift('users');
    assert.deepStrictEqual(keys(await search.query('posts', 'two')), []);
    assert.deepStrictEqual(keys(await search.query('posts', 'three')), ['a']);
  });

  it('keeps prefix, tag and limited rankings equivalent after vocabulary changes', async function() {
    const search = fullTextSearch({
      indexes: { posts: { path: ['posts'], fields: ['title'], tags: ['tags'] } },
    });
    const db = new DeepBase(new MemoryDriver()).use(search);
    for (let i = 40; i >= 0; i--) {
      await db.set('posts', i, { title: 'topic search' + (i % 5), tags: i % 2 ? 'odd' : 'even' });
    }
    const query = options => search.query('posts', 'topic se', { prefix: true, ...options });
    const expected = (await query()).filter(hit => Number(hit.key) % 2);
    for (const limit of [0, 1, 5, 30]) {
      assert.deepStrictEqual(await query({ limit, tags: { tags: 'odd' } }), expected.slice(0, limit));
    }
    await db.set('posts', 'new', { title: 'topic second' });
    assert.ok(keys(await query()).includes('new'));
    await db.del('posts', 'new');
    assert.ok(!keys(await query()).includes('new'));
  });

  it('builds lazily and re-reads only the records that changed', async function() {
    const driver = new CountingDriver();
    const search = postsSearch();
    const db = new DeepBase(driver).use(search);
    await db.set('posts', 'a', { title: 'one' });
    await db.set('posts', 'b', { title: 'two' });
    await db.set('other', 'z', { title: 'one' });
    assert.deepStrictEqual(driver.reads, []);

    await search.query('posts', 'one');
    assert.deepStrictEqual(driver.reads, [['posts']]);

    driver.reads = [];
    await db.set('other', 'z', 'title', 'two');
    await db.set('posts', 'b', 'title', 'one');
    await search.query('posts', 'one');
    await search.query('posts', 'one');
    assert.deepStrictEqual(driver.reads, [['posts', 'b']]);
  });

  it('indexes nested collections without reacting to sibling paths', async function() {
    const driver = new CountingDriver();
    const search = fullTextSearch({
      indexes: { notes: { path: ['users', 7, 'notes'], fields: ['text'] } },
    });
    const db = new DeepBase(driver).use(search);
    await db.set('users', '7', 'notes', 'n1', { text: 'shopping list' });
    await db.set('users', '8', 'notes', 'n1', { text: 'shopping list' });
    assert.deepStrictEqual(await search.query('notes', 'shopping'), [
      { key: 'n1', path: ['users', '7', 'notes', 'n1'], score: (await search.query('notes', 'list'))[0].score },
    ]);

    driver.reads = [];
    await db.set('users', '8', 'notes', 'n2', { text: 'shopping' });
    await search.query('notes', 'shopping');
    assert.deepStrictEqual(driver.reads, []);

    await db.set('users', { 7: { notes: { n3: { text: 'garden' } } } });
    assert.deepStrictEqual(keys(await search.query('notes', 'garden')), ['n3']);
  });

  it('searches decrypted values when registered before encryption', async function() {
    const driver = new MemoryDriver();
    const encryption = () => encryptedDocument({
      activeKeyId: 'primary',
      keys: { primary: Buffer.alloc(32, 0x44) },
    });
    const search = postsSearch();
    const db = new DeepBase(driver).use(search).use(encryption());

    await db.set('posts', 'a', { title: 'secret recipe' });
    assert.deepStrictEqual(Object.keys(driver.data), ['$deepbase']);
    assert.deepStrictEqual(keys(await search.query('posts', 'recipe')), ['a']);

    await db.set('posts', 'a', 'title', 'public notes');
    assert.deepStrictEqual(keys(await search.query('posts', 'recipe')), []);
    assert.deepStrictEqual(keys(await search.query('posts', 'notes')), ['a']);

    assert.throws(
      () => new DeepBase(new MemoryDriver()).use(encryption()).use(postsSearch()),
      /registered before other middleware plugins/,
    );
  });

  it('picks up writes that bypass plugins after rebuild()', async function() {
    const driver = new MemoryDriver();
    const search = postsSearch();
    const db = new DeepBase(driver).use(search);
    await db.set('posts', 'a', { title: 'before' });
    assert.deepStrictEqual(keys(await search.query('posts', 'before')), ['a']);

    await db.getDriver().set('posts', 'a', { title: 'after' });
    assert.deepStrictEqual(keys(await search.query('posts', 'after')), []);

    await search.rebuild();
    assert.deepStrictEqual(keys(await search.query('posts', 'after')), ['a']);
  });

  it('retries a refresh that failed to read', async function() {
    const driver = new MemoryDriver();
    const search = postsSearch();
    const db = new DeepBase(driver).use(search);
    await db.set('posts', 'a', { title: 'stable' });
    await search.query('posts', 'stable');
    await db.set('posts', 'a', 'title', 'changed');

    const get = driver.get;
    driver.get = async () => { throw new Error('read failed'); };
    await assert.rejects(search.query('posts', 'changed'), /read failed/);
    driver.get = get;
    assert.deepStrictEqual(keys(await search.query('posts', 'changed')), ['a']);
  });

  it('passes getSync() through and is bound to one instance', async function() {
    const search = postsSearch();
    await assert.rejects(search.query('posts', 'x'), /must be registered/);

    const driver = new MemoryDriver();
    driver.getSync = (...path) => driver._read(path);
    const db = new DeepBase(driver).use(search);
    await db.set('posts', 'a', { title: 'sync' });
    assert.deepStrictEqual(db.getSync('posts', 'a'), { title: 'sync' });
    assert.throws(() => new DeepBase(new MemoryDriver()).use(search), /cannot be shared/);
  });

  it('exports the factory through CommonJS', function() {
    const commonjs = require('deepbase/plugins/search');
    assert.strictEqual(commonjs, fullTextSearch);
    assert.strictEqual(commonjs.fullTextSearch, fullTextSearch);
    assert.strictEqual(commonjs.tokenize, tokenize);
  });
});
