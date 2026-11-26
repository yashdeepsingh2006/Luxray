import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * Playwright ships its browser binaries separately from the npm package, so a
 * fresh `npx luxray-agent` install has no Chromium until it downloads one.
 * These helpers turn that first-run failure into a one-time install.
 */

const MISSING_BROWSER_PATTERN =
  /Executable doesn't exist|Executable does not exist|playwright install/i;

export function isMissingBrowserError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return MISSING_BROWSER_PATTERN.test(message);
}

let installPromise: Promise<void> | null = null;

/**
 * Downloads the Chromium build matching this Playwright version.
 *
 * Concurrent jobs share one download. A failed attempt is not cached, so the
 * next launch retries instead of permanently disabling the browser.
 */
export function installChromium(): Promise<void> {
  if (installPromise === null) {
    installPromise = runPlaywrightInstall().catch((error: unknown) => {
      installPromise = null;
      throw error;
    });
  }
  return installPromise;
}

async function runPlaywrightInstall(): Promise<void> {
  const cliPath = resolvePlaywrightCli();

  console.error(
    '[Luxray] Chromium is not installed yet. Downloading it now (one-time, about 150 MB)...',
  );

  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, 'install', 'chromium'], {
      stdio: 'inherit',
    });

    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(
        new Error(
          `Playwright could not install Chromium (${
            signal ? `signal ${signal}` : `exit code ${code}`
          }). Run "npx playwright install chromium" and try again.`,
        ),
      );
    });
  });
}

/** Resolves the Playwright CLI from the installed package, not from npx. */
function resolvePlaywrightCli(): string {
  try {
    const require = createRequire(import.meta.url);
    return join(dirname(require.resolve('playwright/package.json')), 'cli.js');
  } catch (error) {
    throw new Error(
      'Playwright is not installed. Reinstall luxray-agent, then run ' +
        '"npx playwright install chromium" and try again.',
      { cause: error },
    );
  }
}
