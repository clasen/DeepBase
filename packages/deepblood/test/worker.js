import assert from 'node:assert';
import { native } from '../src/native.js';
import { BloodDriver } from '../src/BloodDriver.js';

const options = JSON.parse(process.argv[2]);

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const driver = new BloodDriver({
  name: options.name,
  path: options.path,
  durability: options.durability,
  busyTimeoutMs: options.busyTimeoutMs,
  busyRetry: options.busyRetry,
});

const where = (field, value) => [{ type: 'where', field: [field], operator: '=', value }];

const tasks = {
  async inc() {
    for (let i = 0; i < options.iterations; i += 1) await driver.inc('counter', 1);
  },

  async mixed() {
    for (let i = 0; i < options.iterations; i += 1) {
      await driver.set('entries', `${options.workerId}-${i}`, i);
      await driver.add('items', { workerId: options.workerId, index: i });
      await driver.set('temporary', `${options.workerId}-${i}`, true);
      await driver.del('temporary', `${options.workerId}-${i}`);
    }
  },

  async 'hold-lock'() {
    await driver.connect();
    native.begin(driver._handle);
    process.send({ type: 'locked' });
    await wait(options.holdMs);
    native.rollback(driver._handle);
  },

  // Writes the same number to two places in one transaction, and reports it once committed.
  async pairs() {
    const filler = 'x'.repeat(options.fillerLength);
    for (let i = options.from; ; i += 1) {
      driver.set('pairs', options.workerId, 'left', i);
      driver.set('filler', `${options.workerId}-${i % options.fillers}`, filler);
      await driver.set('pairs', options.workerId, 'right', i);
      process.send({ type: 'committed', value: i });
      if (i % 50 === 0) await wait(0);
    }
  },

  async checkpoints() {
    for (let i = 1; ; i += 1) {
      await driver.set('checkpointed', i);
      process.send({ type: 'committed', value: i });
      await driver.checkpoint();
    }
  },

  // Moves its own records from one value to the next, and finds them by that value each time.
  async 'indexed-moves'() {
    const { workerId, ids, from } = options;
    for (let i = from; ; i += 1) {
      const id = `${workerId}-${i % ids}`;
      const code = `${workerId}:${i}`;
      const before = driver.query(['records'], where('code', `${workerId}:${i - ids}`));
      assert.deepStrictEqual((await before).map(record => record.id), i - ids >= from ? [id] : []);
      await driver.set('records', id, { code, turn: i });
      const after = await driver.query(['records'], where('code', code));
      assert.deepStrictEqual(after, [{ id, value: { code, turn: i } }]);
      process.send({ type: 'committed', value: i });
      if (i % 20 === 0) await wait(0);
    }
  },

  // Leaves the process while the index is being built.
  async 'exit-indexing'() {
    while (!driver._indexing) await driver.query(['records'], where('code', 'none'));
    await wait(options.delayMs);
    process.exit(0);
  },

  // Reads until told to stop; every pair has to come from one transaction.
  async 'check-pairs'() {
    let running = true;
    process.once('message', () => { running = false; });
    let reads = 0;
    while (running) {
      // The whole database, so that a read takes long enough for checkpoints to start under it.
      const { pairs = {}, filler = {} } = (await driver.get()) ?? {};
      for (const [id, { left, right }] of Object.entries(pairs)) {
        if (left !== right) throw new Error(`torn read of ${id}: ${left} and ${right}`);
      }
      for (const [id, text] of Object.entries(filler)) {
        if (text !== 'x'.repeat(options.fillerLength)) throw new Error(`torn read of filler ${id}`);
      }
      reads += 1;
      if (reads % 10 === 0) await wait(0);
    }
    process.send({ type: 'reads', value: reads });
  },
};

await tasks[options.task]();
await driver.disconnect();
process.disconnect();
