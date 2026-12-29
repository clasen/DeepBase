import { createRequire } from 'node:module';

const target = `${process.platform}-${process.arch}`;

function load() {
  try {
    return createRequire(import.meta.url)(`../prebuilds/${target}/deepblood.node`);
  } catch (cause) {
    // Missing for this platform, or built against another C library, as on Alpine.
    const error = new Error(
      `deepblood: no engine binary that runs on this ${target} system. ` +
      'Supported: macOS arm64 and glibc Linux (x64, arm64).',
      { cause },
    );
    error.code = 'DEEPBLOOD_UNSUPPORTED_PLATFORM';
    throw error;
  }
}

export const native = load();
