import type { ISharedCodeCell } from '@jupyter/ydoc';
import type { ISessionContext } from '@jupyterlab/apputils';
import type { INotebookCellExecutor } from '@jupyterlab/notebook';
import { PromiseDelegate } from '@lumino/coreutils';

type IRunOptions = Omit<
  INotebookCellExecutor.IRunCellOptions,
  'onCellExecuted' | 'onCellExecutionScheduled'
> & { sessionContext: ISessionContext };

/** In milliseconds. */
const CHECK_INTERVAL = 1000;

/** The server starts a cell immediately when the kernel is idle. */
const MAX_IDLE_CHECKS = 3;

/**
 * Resolves once the cell has ended, to false when it failed or did not run.
 * JupyterLab's own executor does the same, but one that lets the server run the
 * cell, as jupyter-collaboration can, returns as soon as the server has it.
 */
export async function runToEnd(
  executor: INotebookCellExecutor,
  options: IRunOptions,
  onServerHasIt: () => void
): Promise<boolean> {
  const ended = new PromiseDelegate<boolean>();
  let isScheduled = false;
  let result: boolean | undefined;
  const isAccepted = await executor.runCell({
    ...options,
    onCellExecuted: ({ success }) => {
      result = success;
      ended.resolve(success);
    },
    onCellExecutionScheduled: () => {
      isScheduled = true;
    }
  });
  if (!isAccepted || !isScheduled || result !== undefined) {
    return isAccepted && result !== false;
  }
  onServerHasIt();
  const code = options.cell.model.sharedModel as ISharedCodeCell;
  let idle = 0;
  // Nothing tells this page that the server lost a cell with the kernel.
  const timer = setInterval(() => {
    const status = options.sessionContext.session?.kernel?.status;
    const isIdle = status === 'idle' && code.executionState === 'idle';
    idle = isIdle ? idle + 1 : 0;
    if (!status || options.cell.isDisposed || idle === MAX_IDLE_CHECKS) {
      ended.resolve(false);
    }
  }, CHECK_INTERVAL);
  try {
    // A cell that a restart of the kernel ended has no count.
    return (await ended.promise) && code.execution_count !== null;
  } finally {
    clearInterval(timer);
  }
}
