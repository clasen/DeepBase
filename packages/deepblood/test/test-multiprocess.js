import assert from 'node:assert';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { BloodDriver } from '../src/BloodDriver.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workerPath = path.join(__dirname, 'worker.js');
const testDataPath = path.join(__dirname, 'test-data-multiprocess');
const retryOptions = {
  busyTimeoutMs: 50,
  busyRetry: { maxAttempts: 20, baseDelayMs: 2, maxDelayMs: 20 },
};

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function startWorker(args) {
  const child = fork(workerPath, [JSON.stringify({ path: testDataPath, ...args })], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr.on('data', data => {
    stderr += data.toString();
  });
  const worker = { child, last: {} };
  child.on('message', message => {
    worker.last[message.type] = message.value ?? true;
  });
  worker.exited = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0 || signal === 'SIGKILL') resolve();
      else reject(new Error(`Worker ended with ${signal ?? code}: ${stderr}`));
    });
  });
  return worker;
}

async function untilReported(worker, type) {
  while (worker.last[type] === undefined) {
    await Promise.race([wait(5), worker.exited.then(() => { throw new Error(`Worker left before "${type}"`); })]);
  }
}

// Returns while a checkpoint changes the files, the moment when a dead writer leaves most behind.
// Commits raise the same flag, but are over before a second look.
async function untilCheckpoint(name) {
  const DIRTY_FLAG_AT = 8;
  const shared = fs.openSync(path.join(testDataPath, `${name}.dblood-shm`), 'r');
  const flag = Buffer.alloc(4);
  const isDirty = () => fs.readSync(shared, flag, 0, 4, DIRTY_FLAG_AT) === 4 && flag.readUInt32LE() === 1;
  try {
    for (;;) {
      for (let i = 0; i < 2000; i += 1) {
        let looks = 0;
        while (looks < 20 && isDirty()) looks += 1;
        if (looks === 20) return;
      }
      await wait(0);
    }
  } finally {
    fs.closeSync(shared);
  }
}

// Returns as soon as a checkpoint has written its header, which it only announces to the other
// processes after a sync.
async function untilNewHeader(fileName) {
  const HEADER_SLOTS = [0, 2048];
  const GENERATION_AT = 8;
  const file = fs.openSync(fileName, 'r');
  const field = Buffer.alloc(8);
  const newest = () => HEADER_SLOTS.reduce((max, slot) => {
    const read = fs.readSync(file, field, 0, 8, slot + GENERATION_AT);
    return read === 8 && field.readBigUInt64LE() > max ? field.readBigUInt64LE() : max;
  }, 0n);
  try {
    const before = newest();
    for (let looks = 1; newest() === before; looks += 1) {
      if (looks % 2000 === 0) await wait(0);
    }
  } finally {
    fs.closeSync(file);
  }
}

describe('BloodDriver multi-process safety', function () {
  this.timeout(60000);

  beforeEach(function () {
    fs.rmSync(testDataPath, { recursive: true, force: true });
  });

  afterEach(function () {
    fs.rmSync(testDataPath, { recursive: true, force: true });
  });

  it('validates concurrency options eagerly', function () {
    assert.throws(
      () => new BloodDriver({ path: testDataPath, durability: 'invalid' }),
      /durability must be one of/,
    );
    assert.throws(
      () => new BloodDriver({ path: testDataPath, busyTimeoutMs: -1 }),
      /busyTimeoutMs must be a non-negative integer/,
    );
    assert.throws(
      () => new BloodDriver({ path: testDataPath, busyRetry: { maxAttempts: 0 } }),
      /maxAttempts must be at least 1/,
    );
  });

  it('keeps increments atomic across processes', async function () {
    const name = 'concurrent-inc';
    const driver = new BloodDriver({ name, path: testDataPath, ...retryOptions });
    await driver.set('counter', 0);

    await Promise.all(Array.from({ length: 4 }, () =>
      startWorker({ task: 'inc', iterations: 2000, name, ...retryOptions }).exited));

    assert.strictEqual(await driver.get('counter'), 8000);
    await driver.disconnect();
  });

  it('preserves mixed writes from processes that open and close together', async function () {
    const name = 'mixed-writes';
    await Promise.all(Array.from({ length: 6 }, (_, workerId) =>
      startWorker({ task: 'mixed', workerId, iterations: 50, name, ...retryOptions }).exited));

    assert.deepStrictEqual(fs.readdirSync(testDataPath), [`${name}.dblood`]);
    const verify = new BloodDriver({ name, path: testDataPath });
    assert.strictEqual(Object.keys(await verify.get('entries')).length, 300);
    assert.strictEqual(Object.keys(await verify.get('items')).length, 300);
    assert.strictEqual(await verify.get('temporary'), null);
    assert.strictEqual(await verify.checkIntegrity(), 'ok');
    await verify.disconnect();
  });

  it('retries a batch of writes until a short external lock is released', async function () {
    const name = 'short-lock';
    const driver = new BloodDriver({ name, path: testDataPath, ...retryOptions });
    await driver.connect();

    const holder = startWorker({ task: 'hold-lock', name, holdMs: 150 });
    await untilReported(holder, 'locked');
    await Promise.all(Array.from({ length: 50 }, () => driver.upd('counter', n => (n ?? 0) + 1)));
    await holder.exited;

    assert.strictEqual(await driver.get('counter'), 50);
    await driver.disconnect();
  });

  it('surfaces DEEPBLOOD_BUSY after the configured retry budget, and still reads', async function () {
    const name = 'long-lock';
    const driver = new BloodDriver({
      name,
      path: testDataPath,
      busyTimeoutMs: 10,
      busyRetry: { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0 },
    });
    await driver.set('free', true);

    const holder = startWorker({ task: 'hold-lock', name, holdMs: 300 });
    await untilReported(holder, 'locked');
    await assert.rejects(driver.set('blocked', true), { code: 'DEEPBLOOD_BUSY' });
    assert.strictEqual(await driver.get('free'), true);
    await holder.exited;
    await driver.disconnect();
  });

  it('refuses to join a database whose shared file was removed', async function () {
    const name = 'no-shared-file';
    const first = new BloodDriver({ name, path: testDataPath });
    await first.set('key', 1);
    fs.unlinkSync(`${first.fileName}-shm`);

    const second = new BloodDriver({ name, path: testDataPath });
    await assert.rejects(second.get('key'), /-shm was removed, or another version of deepblood has the database open/);
    await first.disconnect();
    assert.strictEqual(await second.get('key'), 1);
    await second.disconnect();
  });

  it('shares a database between threads of one process', async function () {
    const name = 'threads';
    const driver = new BloodDriver({ name, path: testDataPath });
    await driver.set('counter', 0);
    const threads = [true, false, true].map(close => new Worker(`
      const { workerData } = require('node:worker_threads');
      import(workerData.module).then(async ({ BloodDriver }) => {
        const driver = new BloodDriver(workerData.options);
        for (let i = 0; i < 500; i += 1) await driver.inc('counter', 1);
        // One of them leaves without closing.
        if (workerData.close) await driver.disconnect();
      });
    `, {
      eval: true,
      workerData: {
        module: new URL('../src/BloodDriver.js', import.meta.url).href,
        options: { name, path: testDataPath },
        close,
      },
    }));
    await Promise.all(threads.map(thread => new Promise((resolve, reject) => {
      thread.on('error', reject);
      thread.on('exit', resolve);
    })));

    assert.strictEqual(await driver.get('counter'), 1500);
    await driver.disconnect();
    assert.deepStrictEqual(fs.readdirSync(testDataPath), [`${name}.dblood`]);
  });

  // The survivors keep the shared state alive in one case; in the other every process dies, so the
  // next one starts from the files alone.
  for (const survivors of [true, false]) {
    it(`loses no committed write when writers are killed ${survivors ? 'one at a time' : 'all at once'}`, async function () {
      const name = `killed-${survivors}`;
      const writers = 3;
      // Enough filler for a checkpoint every few hundred transactions.
      const task = { task: 'pairs', name, fillerLength: 8000, fillers: 200 };
      const reached = new Array(writers).fill(0);
      const start = workerId => startWorker({ ...task, workerId, from: reached[workerId] + 1 });
      const readers = survivors ? [0, 1].map(() => startWorker({ ...task, task: 'check-pairs' })) : [];
      let running = reached.map((_, workerId) => start(workerId));

      const verify = async () => {
        const driver = new BloodDriver({ name, path: testDataPath });
        const pairs = await driver.get('pairs');
        for (const [workerId, worker] of running.entries()) {
          const { left, right } = pairs[workerId];
          const reported = worker.last.committed ?? reached[workerId];
          assert.strictEqual(left, right);
          assert.ok(left >= reported, `worker ${workerId} committed ${reported}, found ${left}`);
          if (worker.child.killed) reached[workerId] = left;
        }
        assert.strictEqual(await driver.checkIntegrity(), 'ok');
        await driver.disconnect();
      };

      await Promise.all(running.map(worker => untilReported(worker, 'committed')));
      for (let round = 0; round < 12; round += 1) {
        if (round % 2 === 0) await wait(60 + round * 13);
        else await untilCheckpoint(name);
        const victims = survivors ? [running[round % writers]] : running;
        for (const worker of victims) worker.child.kill('SIGKILL');
        await Promise.all(victims.map(worker => worker.exited));
        await verify();
        running = running.map((worker, workerId) => (worker.child.killed ? start(workerId) : worker));
        await Promise.all(running.map(worker => untilReported(worker, 'committed')));
      }

      for (const worker of running) worker.child.kill('SIGKILL');
      await Promise.all(running.map(worker => worker.exited));
      for (const reader of readers) reader.child.send('stop');
      await Promise.all(readers.map(reader => reader.exited));
      for (const reader of readers) assert.ok(reader.last.reads > 0);
      await verify();
    });
  }

  it('keeps what a survivor commits after a writer died inside a checkpoint', async function () {
    const name = 'survivor';
    const driver = new BloodDriver({ name, path: testDataPath });
    await driver.connect();
    for (let round = 0; round < 8; round += 1) {
      const writer = startWorker({ task: 'checkpoints', name, durability: 'safe' });
      await untilReported(writer, 'committed');
      await untilNewHeader(driver.fileName);
      writer.child.kill('SIGKILL');
      await writer.exited;
      await driver.set('survivor', round);

      // The files as they are now are what a crash of every process would leave.
      for (const suffix of ['', '-wal']) {
        fs.copyFileSync(`${driver.fileName}${suffix}`, path.join(testDataPath, `crashed-${round}.dblood${suffix}`));
      }
      const crashed = new BloodDriver({ name: `crashed-${round}`, path: testDataPath });
      assert.strictEqual(await crashed.get('survivor'), round);
      assert.ok(await crashed.get('checkpointed') >= writer.last.committed);
      assert.strictEqual(await crashed.checkIntegrity(), 'ok');
      await crashed.disconnect();
    }
    await driver.disconnect();
  });
});
