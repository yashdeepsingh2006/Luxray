import { fileURLToPath } from 'node:url';
import { CaptureEngine, type CaptureEngineOptions, type CaptureSession } from './capture-engine.js';
import { ProcessLifecycle } from './lifecycle/process-lifecycle.js';

export * from './capture-engine.js';
export * from './browser/browser-manager.js';
export * from './interceptor/network-interceptor.js';
export * from './interceptor/body-resolver.js';
export * from './transaction/transaction-correlator.js';
export * from './storage/transaction-storage.js';
export * from './storage/memory-storage.js';
export * from './lifecycle/process-lifecycle.js';
export * from './cdp/cdp-events.js';

/**
 * CaptureWorker class wrapping CaptureEngine for backwards compatibility and clean service abstraction.
 */
export class CaptureWorker extends CaptureEngine {
  constructor(options?: CaptureEngineOptions) {
    super(options);
  }
}

// Minimal direct executable entry point
const isDirectExecution =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectExecution) {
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
}
