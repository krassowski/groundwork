import type { ISharedCodeCell } from '@jupyter/ydoc';
import type { ISessionContext } from '@jupyterlab/apputils';
import type { INotebookCellExecutor } from '@jupyterlab/notebook';
import type { Kernel } from '@jupyterlab/services';
import { PromiseDelegate } from '@lumino/coreutils';

import { hasFinished } from './cells';
import { hasStopped } from './kernel';
import { errorOf } from './outputs';

type IRunOptions = Omit<
  INotebookCellExecutor.IRunCellOptions,
  'onCellExecuted' | 'onCellExecutionScheduled'
> & { sessionContext: ISessionContext };

/** In milliseconds. */
const CHECK_INTERVAL = 1000;

/** The server starts a cell immediately when the kernel is idle. */
const MAX_IDLE_CHECKS = 3;

/**
 * Resolves once the cell has finished running, to false when it failed or did
 * not run. The notebook shows this. An executor that lets the server run the cell
 * can reply too early, too late, or never when the kernel restarts:
 * https://github.com/datalayer/jupyter-server-nbmodel/pull/96
 */
export async function runToEnd(
  executor: INotebookCellExecutor,
  options: IRunOptions
): Promise<boolean> {
  const { cell, notebook, sessionContext } = options;
  const code = cell.model.sharedModel as ISharedCodeCell;
  // With the count of an earlier run, the cell would look finished.
  notebook.sharedModel.transact(() => {
    code.execution_count = null;
  }, false);
  const finished = new PromiseDelegate<void>();
  const onChange = (): void => {
    if (hasFinished(code)) {
      finished.resolve();
    }
  };
  const onStatus = (_: unknown, status: Kernel.Status): void => {
    if (hasStopped(status)) {
      finished.resolve();
    }
  };
  let isScheduled = false;
  let idle = 0;
  // Nothing tells this page that the server lost a cell with the kernel.
  const timer = setInterval(() => {
    const status = sessionContext.session?.kernel?.status;
    const isIdle = status === 'idle' && code.executionState === 'idle';
    idle = isScheduled && isIdle ? idle + 1 : 0;
    const isGone = isScheduled && (!status || cell.isDisposed);
    if (isGone || idle === MAX_IDLE_CHECKS) {
      finished.resolve();
    }
  }, CHECK_INTERVAL);
  code.changed.connect(onChange);
  sessionContext.statusChanged.connect(onStatus);
  try {
    const isAccepted = await Promise.race([
      executor
        .runCell({
          ...options,
          onCellExecuted: () => undefined,
          onCellExecutionScheduled: () => {
            isScheduled = true;
          }
        })
        // A request that fails does not stop a cell that the server has.
        .catch(() => isScheduled),
      finished.promise.then(() => hasFinished(code))
    ]);
    // The kernel does not get an empty cell.
    if (!isAccepted || !isScheduled || !code.getSource().trim()) {
      return isAccepted;
    }
    await finished.promise;
    return hasFinished(code) && !errorOf(code.getOutputs());
  } finally {
    clearInterval(timer);
    code.changed.disconnect(onChange);
    sessionContext.statusChanged.disconnect(onStatus);
  }
}
