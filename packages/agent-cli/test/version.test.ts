import { test, describe } from 'node:test';
import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

const cliPath = fileURLToPath(new URL('../dist/bin/luxray-agent.js', import.meta.url));
const packagePath = fileURLToPath(new URL('../package.json', import.meta.url));
const { version } = JSON.parse(readFileSync(packagePath, 'utf8')) as { version: string };

/**
 * A release is only useful if the installed package agrees with itself. These
 * tests exercise the real built binary, so a version bump that misses the
 * constant in `luxray-agent.ts` fails here instead of shipping.
 */
describe('version output', () => {
  for (const flag of ['-v', '--version', 'version']) {
    test(`"${flag}" prints the package version`, async () => {
      const { stdout, stderr } = await run(process.execPath, [cliPath, flag]);
      assert.equal(stdout.trim(), `luxray-agent ${version}`);
      assert.equal(stderr, '');
    });
  }

  test('--help announces the same version', async () => {
    const { stdout } = await run(process.execPath, [cliPath, '--help']);
    assert.match(stdout, new RegExp(`Luxray Local Exploration Agent CLI ${version.replaceAll('.', '\\.')}`));
  });
});
