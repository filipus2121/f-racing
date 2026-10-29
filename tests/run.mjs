/**
 * Test harness. Builds the core to CommonJS and the UI to a single bundle, then
 * runs both suites under Node. The UI suite mounts the real application under
 * jsdom, so a screen that throws fails the build rather than the user's browser.
 *
 *   npm test
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const run = (cmd, args) =>
  execFileSync(cmd, args, { cwd: root, stdio: 'inherit', env: process.env });

const step = (label) => console.log(`\n\u001b[1m${label}\u001b[0m`);

try {
  step('build · core');
  mkdirSync(join(here, '.out/core'), { recursive: true });
  writeFileSync(join(here, '.out/core/package.json'), '{"type":"commonjs"}\n');
  run('npx', ['tsc', '-p', 'tests/tsconfig.core.json']);

  step('build · ui');
  run('npx', ['vite', 'build', '--config', 'tests/vite.ui.config.mjs']);

  step('typecheck');
  run('npx', ['tsc', '--noEmit']);

  step('test · core');
  run('node', ['tests/core.test.cjs']);

  step('test · render');
  run('node', ['tests/render.test.cjs']);

  step('test · audio');
  run('node', ['tests/audio.test.cjs']);

  step('test · sim');
  run('node', ['tests/sim.test.cjs']);

  step('test · drive');
  run('node', ['tests/drive.test.cjs']);

  step('test · ui');
  run('node', ['tests/ui.test.cjs']);

  console.log('\n\u001b[32mall suites passed\u001b[0m');
} catch (error) {
  console.error('\n\u001b[31msuite failed\u001b[0m');
  process.exitCode = 1;
}
