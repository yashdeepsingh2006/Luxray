/**
 * Standalone smoke test for the capture worker.
 *
 * This intentionally lives outside `index.ts`: the CLI bundles the capture
 * worker library into a single file, and a direct-execution check based on
 * `import.meta.url === process.argv[1]` would be true for that bundle. Keeping
 * the smoke test in its own entry point means importing the library never
 * launches a browser.
 */
import { CaptureEngine } from './capture-engine.js';
import { ProcessLifecycle } from './lifecycle/process-lifecycle.js';

const engine = new CaptureEngine({ headless: true });
ProcessLifecycle.register(() => engine.stop());

console.log('[CaptureEngine] Starting Luxray Capture Engine standalone process...');
engine
  .start()
  .then(async () => {
    console.log('[CaptureEngine] Performing capture smoke verification...');
    const session = await engine.createCaptureSession();
    // Verify CDP communication
    const { protocolVersion } = (await session.cdpSession.send('Browser.getVersion')) as {
      protocolVersion: string;
    };
    console.log(`[CaptureEngine] Active CDP protocol version: ${protocolVersion}`);

    await session.close();
    await engine.stop();
    console.log('[CaptureEngine] Smoke verification completed successfully.');
    process.exit(0);
  })
  .catch((err) => {
    console.error('[CaptureEngine] Smoke verification failed:', err);
    process.exit(1);
  });
