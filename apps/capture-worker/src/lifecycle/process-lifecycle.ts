export type ShutdownHandler = (signal: string) => Promise<void>;

/**
 * Manages clean OS signal trapping, exception monitoring, and orderly exit.
 */
export class ProcessLifecycle {
  private static isShuttingDown = false;

  public static register(handler: ShutdownHandler): () => void {
    const onSignal = (signal: string) => {
      if (this.isShuttingDown) return;
      this.isShuttingDown = true;
      console.log(`\n[ProcessLifecycle] Received ${signal}. Initiating orderly teardown...`);

      handler(signal)
        .then(() => {
          process.exit(0);
        })
        .catch((err) => {
          console.error('[ProcessLifecycle] Error during teardown:', err);
          process.exit(1);
        });
    };

    const sigintListener = () => onSignal('SIGINT');
    const sigtermListener = () => onSignal('SIGTERM');

    const unhandledRejectionListener = (reason: unknown) => {
      console.error('[ProcessLifecycle] Unhandled Rejection:', reason);
    };

    const uncaughtExceptionListener = (error: Error) => {
      console.error('[ProcessLifecycle] Uncaught Exception:', error);
      onSignal('uncaughtException');
    };

    process.on('SIGINT', sigintListener);
    process.on('SIGTERM', sigtermListener);
    process.on('unhandledRejection', unhandledRejectionListener);
    process.on('uncaughtException', uncaughtExceptionListener);

    return () => {
      process.off('SIGINT', sigintListener);
      process.off('SIGTERM', sigtermListener);
      process.off('unhandledRejection', unhandledRejectionListener);
      process.off('uncaughtException', uncaughtExceptionListener);
    };
  }

  public static resetForTesting(): void {
    this.isShuttingDown = false;
  }
}

