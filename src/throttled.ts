import { Throttler } from '@lumino/polling';

/**
 * Runs `work` at most once in `limit` milliseconds, and never twice at the same
 * time. `work` does not reject.
 */
export function throttled(work: () => Promise<void>, limit: number): Throttler {
  let isRunning = false;
  let isWanted = false;
  const run = async (): Promise<void> => {
    isWanted = true;
    if (isRunning) {
      return;
    }
    isRunning = true;
    while (isWanted) {
      isWanted = false;
      await work();
    }
    isRunning = false;
  };
  // The throttler drops each call that comes before its function has ended.
  return new Throttler(() => void run(), { limit, edge: 'trailing' });
}
