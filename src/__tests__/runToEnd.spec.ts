import './silenceYjsWarning';

import type { ISharedCodeCell } from '@jupyter/ydoc';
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

  const run = (executor: INotebookCellExecutor): Promise<boolean> => {
    const { content, sessionContext } = panel;
    const [cell] = content.widgets;
    const { model: notebook, notebookConfig } = content;
    const options = { cell, notebook, notebookConfig, sessionContext };
    return runToEnd(executor, options);
  };
  const code = (): ISharedCodeCell =>
    panel.notebook.cells[0] as ISharedCodeCell;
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
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives the result of the executor of JupyterLab', async () => {
    expect(await run(new FakeExecutor({ x: [failure('KeyError')] }))).toBe(
      false
    );
  });

  it('is false immediately when that executor throws the error of the code', async () => {
    const throws: INotebookCellExecutor = {
      runCell: async options => {
        options.onCellExecutionScheduled(options);
        code().setOutputs([failure('KeyError')]);
        code().execution_count = 1;
        throw new Error('KeyError');
      }
    };
    expect(await after(0, run(throws))).toBe(false);
  });

  it('waits while JupyterLab starts a kernel for the cell', async () => {
    const { runCell } = new FakeExecutor();
    const starts: INotebookCellExecutor = {
      runCell: async options => {
        panel.kernel = null;
        await new Promise(resolve => setTimeout(resolve, 5000));
        panel.kernel = kernel;
        return runCell(options);
      }
    };
    expect(await after(5, run(starts))).toBe(true);
  });

  it('does not wait for an empty cell', async () => {
    code().setSource('');
    const skips: INotebookCellExecutor = {
      runCell: async options => {
        options.onCellExecutionScheduled(options);
        return true;
      }
    };
    expect(await after(0, run(skips))).toBe(true);
  });

  describe('with an executor that lets the server run the cell', () => {
    let executor: FakeServerExecutor;

    beforeEach(() => {
      executor = new FakeServerExecutor();
    });

    it('waits until the cell has finished', async () => {
      const result = run(executor);
      expect(await after(60, result)).toBeUndefined();
      executor.finish();
      expect(await after(0, result)).toBe(true);
    });

    it('is false when the code failed', async () => {
      executor = new FakeServerExecutor({ x: [failure('KeyError')] });
      const result = run(executor);
      await after(0, result);
      executor.finish();
      expect(await after(0, result)).toBe(false);
    });

    it('is false when a restart of the kernel stopped the cell', async () => {
      const result = run(executor);
      await after(0, result);
      panel.statusChanged.emit('restarting');
      expect(await after(0, result)).toBe(false);
    });

    it('waits while the cell is behind another one in the queue', async () => {
      const result = run(executor);
      code().executionState = 'idle';
      expect(await after(60, result)).toBeUndefined();
      executor.finish();
    });

    it('is false when the server lost the cell from its queue', async () => {
      const result = run(executor);
      code().executionState = 'idle';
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

  describe('with an executor that reports success when the server has the cell', () => {
    const early = (outputs = {}): FakeServerExecutor =>
      new FakeServerExecutor(outputs, 'when the server has the cell');

    it('waits until the cell has finished', async () => {
      const executor = early();
      const result = run(executor);
      expect(await after(60, result)).toBeUndefined();
      executor.finish();
      expect(await after(0, result)).toBe(true);
    });

    it('is false when the code failed', async () => {
      const executor = early({ x: [failure('KeyError')] });
      const result = run(executor);
      executor.finish();
      expect(await after(0, result)).toBe(false);
    });

    it('does not take the result of an earlier run for this one', async () => {
      code().execution_count = 4;
      const executor = early();
      const result = run(executor);
      // The notebook of this page is behind the server.
      code().executionState = 'idle';
      expect(await after(0, result)).toBeUndefined();
      executor.finish();
    });
  });

  describe('with an executor that replies when the cell has finished', () => {
    let executor: FakeServerExecutor;

    beforeEach(() => {
      executor = new FakeServerExecutor(
        {},
        'when the cell has finished, with its reply'
      );
    });

    it('waits for the output that comes after the reply', async () => {
      const result = run(executor);
      executor.reply();
      expect(await after(1, result)).toBeUndefined();
      executor.finish();
      expect(await after(0, result)).toBe(true);
    });

    it('does not wait for the reply', async () => {
      const result = run(executor);
      executor.finish();
      expect(await after(0, result)).toBe(true);
    });

    it('waits until the cell has finished, even without a connection', async () => {
      const result = run(executor);
      executor.fail();
      expect(await after(60, result)).toBeUndefined();
      executor.finish();
      expect(await after(0, result)).toBe(true);
    });

    it('is false when the kernel restarts and no reply comes', async () => {
      const result = run(executor);
      await after(0, result);
      panel.statusChanged.emit('restarting');
      expect(await after(0, result)).toBe(false);
    });

    it('is false when the kernel is gone and no reply comes', async () => {
      const result = run(executor);
      await after(0, result);
      panel.kernel = null;
      expect(await after(5, result)).toBe(false);
    });
  });
});
