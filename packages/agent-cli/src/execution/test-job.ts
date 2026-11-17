/**
 * Deterministic test job executed by the M3 agent.
 *
 * It intentionally touches no network and no browser. Its purpose is to prove
 * the execution pipeline end-to-end: lease acknowledgement, progress, durable
 * checkpoints, cancellation, timeout and completion reporting. Real browser
 * exploration arrives with the isolated worker in M4.
 */

export interface TestJobContext {
  readonly signal: AbortSignal;
  readonly reportProgress: (percent: number, message: string) => void;
  readonly checkpoint: (label: string, state: Record<string, unknown>) => void;
  readonly sleep: (ms: number) => Promise<void>;
}

export interface TestJobResult {
  readonly steps: number;
  readonly completedSteps: number;
  readonly durationMs: number;
}

export interface TestJobOptions {
  readonly steps?: number;
  readonly stepDelayMs?: number;
}

export const DEFAULT_TEST_JOB_STEPS = 5;
export const DEFAULT_TEST_STEP_DELAY_MS = 200;

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const error = new Error('Job aborted.');
  error.name = 'AbortError';
  throw error;
}

/**
 * Runs a fixed number of steps with deterministic progress. The checkpoint is
 * written once, in the middle, so recovery has a meaningful recovery point
 * without pretending the job has real state to restore.
 */
export async function runTestJob(
  context: TestJobContext,
  options: TestJobOptions = {},
): Promise<TestJobResult> {
  const steps = Math.max(1, options.steps ?? DEFAULT_TEST_JOB_STEPS);
  const stepDelayMs = Math.max(0, options.stepDelayMs ?? DEFAULT_TEST_STEP_DELAY_MS);
  const startedAt = Date.now();
  let completedSteps = 0;

  for (let step = 1; step <= steps; step++) {
    throwIfAborted(context.signal);

    await context.sleep(stepDelayMs);
    throwIfAborted(context.signal);

    completedSteps = step;
    const percent = Math.min(95, Math.round((step / steps) * 90));
    context.reportProgress(percent, `step ${step}/${steps}`);

    if (step === Math.ceil(steps / 2)) {
      context.checkpoint('test-job-halfway', {
        step,
        totalSteps: steps,
        completedSteps,
      });
    }
  }

  context.reportProgress(99, 'finalizing');
  return {
    steps,
    completedSteps,
    durationMs: Date.now() - startedAt,
  };
}
