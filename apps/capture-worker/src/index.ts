import { CaptureEngine, type CaptureEngineOptions, type CaptureSession } from './capture-engine.js';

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
