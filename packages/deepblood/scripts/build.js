import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = `${process.platform}-${process.arch}`;
const outDir = path.join(root, 'prebuilds', target);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'deepblood-build-'));

function findBlood() {
  if (process.env.BLOOD) return process.env.BLOOD;
  const installed = path.join(os.homedir(), '.blood', 'bin', 'blood');
  return fs.existsSync(installed) ? installed : 'blood';
}

function findNodeHeaders() {
  const dir = process.env.NODE_INCLUDE ?? path.resolve(path.dirname(process.execPath), '..', 'include', 'node');
  if (!fs.existsSync(path.join(dir, 'node_api.h'))) {
    throw new Error(`node_api.h not found in ${dir}; set NODE_INCLUDE to Node's include directory`);
  }
  return dir;
}

// The binary has to run on other machines, and Blood targets recent Linux CPUs by default.
const env = process.platform === 'linux' ? { BLOOD_CPU: 'generic', ...process.env } : process.env;

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, env, stdio: 'inherit' });
}

try {
  const library = path.join(work, 'libengine.a');
  run(findBlood(), [
    'build', 'deepblood', '--emit', 'staticlib', '--opt', '3',
    '--emit-header', path.join(work, 'engine.h'), '-o', library,
  ], path.join(root, 'engine'));

  fs.mkdirSync(outDir, { recursive: true });
  const linking = process.platform === 'darwin'
    ? ['-undefined', 'dynamic_lookup', '-Wl,-dead_strip']
    : ['-fPIC', '-Wl,--gc-sections', '-lm', '-lpthread', '-ldl'];
  run(process.env.CC ?? 'clang', [
    '-O2', '-Wall', '-Wextra', '-std=gnu11', '-shared', '-fvisibility=hidden',
    '-I', findNodeHeaders(), '-I', work,
    path.join(root, 'native', 'addon.c'), library, ...linking,
    '-o', path.join(work, 'deepblood.node'),
  ]);
  // Replaced by rename: overwriting a loaded library in place crashes the process that uses it.
  fs.copyFileSync(path.join(work, 'deepblood.node'), path.join(outDir, 'deepblood.node.new'));
  fs.renameSync(path.join(outDir, 'deepblood.node.new'), path.join(outDir, 'deepblood.node'));
  console.log(`built prebuilds/${target}/deepblood.node`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
