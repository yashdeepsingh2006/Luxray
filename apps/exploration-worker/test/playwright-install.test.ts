import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isMissingBrowserError } from '../dist/index.js';

describe('playwright browser installation', () => {
  it('detects the missing executable error Playwright throws on first run', () => {
    const error = new Error(
      "browserType.launch: Executable doesn't exist at " +
        'C:\\Users\\me\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1255\\chrome.exe\n' +
        'Please run the following command to download new browsers:\n  npx playwright install',
    );

    assert.equal(isMissingBrowserError(error), true);
  });

  it('detects the missing executable message when it is not an Error instance', () => {
    assert.equal(
      isMissingBrowserError("Executable doesn't exist at /home/me/.cache/ms-playwright/chromium"),
      true,
    );
  });

  it('does not treat unrelated launch failures as a missing browser', () => {
    assert.equal(
      isMissingBrowserError(new Error('Target page, context or browser has been closed')),
      false,
    );
    assert.equal(isMissingBrowserError('spawn EACCES'), false);
  });
});
