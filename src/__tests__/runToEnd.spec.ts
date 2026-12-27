import './silenceYjsWarning';

import type { INotebookCellExecutor } from '@jupyterlab/notebook';

import { runToEnd } from '../runToEnd';
import {
  failure,
  FakeExecutor,
  FakeKernel,
  FakePanel,
  FakeServerExecutor
} from './fakes';

describe('runToEnd', () => {
  let kernel: FakeKernel;
  let panel: FakePanel;
  let onServerHasIt: jest.Mock;

  const run = (executor: INotebookCellExecutor): Promise<boolean> => {
    const { content, sessionContext } = panel;
    const [cell] = content.widgets;
    const { model: notebook, notebookConfig } = content;
    const options = { cell, notebook, notebookConfig, sessionContext };
    return runToEnd(executor, options, onServerHasIt);
  };
  /** The result once it is known, after some seconds. */
  const after = async (
    seconds: number,
    result: Promise<boolean>
  ): Promise<boolean | undefined> => {
    let known: boolean | undefined;
    void result.then(value => (known = value));
    await jest.advanceTimersByTimeAsync(seconds * 1000);
    return known;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    kernel = new FakeKernel();
    kernel.status = 'busy';
    panel = new FakePanel(kernel);
    panel.notebook.insertCell(0, { cell_type: 'code', source: 'x' });
    onServerHasIt = jest.fn();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives the result of the executor of JupyterLab', async () => {
    expect(await run(new FakeExecutor({ x: [failure('KeyError')] }))).toBe(
      false
    );
    expect(onServerHasIt).not.toHaveBeenCalled();
  });

  describe('with an executor that lets the server run the cell', () => {
    let executor: FakeServerExecutor;

    beforeEach(() => {
      executor = new FakeServerExecutor();
    });

    it('waits for the end of the cell', async () => {
      const result = run(executor);
      expect(await after(60, result)).toBeUndefined();
      executor.end();
      expect(await after(0, result)).toBe(true);
    });

    it('reports that the server has the cell', async () => {
      void run(executor);
      await after(0, Promise.resolve(true));
      expect(onServerHasIt).toHaveBeenCalledTimes(1);
      executor.end();
    });

    it('is false when the code failed', async () => {
      executor = new FakeServerExecutor({ x: [failure('KeyError')] });
      const result = run(executor);
      await after(0, result);
      executor.end();
      expect(await after(0, result)).toBe(false);
    });

    it('is false when the code failed before the server replied', async () => {
      const failed: INotebookCellExecutor = {
        runCell: async options => {
          options.onCellExecutionScheduled(options);
          options.onCellExecuted({ ...options, success: false });
          return true;
        }
      };
      expect(await run(failed)).toBe(false);
    });

    it('is false when a restart of the kernel ended the cell', async () => {
      const result = run(executor);
      await after(0, result);
      const [cell] = panel.notebook.cells as any[];
      jest.spyOn(cell, 'execution_count', 'get').mockReturnValue(null);
      executor.end();
      expect(await after(0, result)).toBe(false);
    });

    it('waits while the cell is behind another one in the queue', async () => {
      const result = run(executor);
      (panel.notebook.cells[0] as any).executionState = 'idle';
      expect(await after(60, result)).toBeUndefined();
      executor.end();
    });

    it('is false when the server lost the cell from its queue', async () => {
      const result = run(executor);
      (panel.notebook.cells[0] as any).executionState = 'idle';
      kernel.status = 'idle';
      expect(await after(5, result)).toBe(false);
    });

    it('is false when the kernel is gone', async () => {
      const result = run(executor);
      await after(0, result);
      panel.kernel = null;
      expect(await after(5, result)).toBe(false);
    });

    it('is false when the person removed the cell', async () => {
      const [cell] = panel.content.widgets;
      const result = run(executor);
      cell.isDisposed = true;
      expect(await after(5, result)).toBe(false);
    });
  });
});
