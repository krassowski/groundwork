import './silenceYjsWarning';

import { Context } from '@jupyterlab/docregistry';

import { BackgroundNotebooks } from '../background';
import { StuckError } from '../stuck';
import { FakePanel } from './fakes';

jest.mock('@jupyterlab/docregistry', () => ({
  ...jest.requireActual('@jupyterlab/docregistry'),
  Context: jest.fn()
}));
jest.mock('@jupyterlab/notebook', () => ({
  ...jest.requireActual('@jupyterlab/notebook'),
  NotebookWidgetFactory: jest.fn(() => ({
    createNew: (context: any) => ({
      context,
      sessionContext: context.sessionContext,
      dispose: () => undefined
    }),
    dispose: () => undefined
  }))
}));

/** A server whose kernels have the path of their notebook as the ID. */
class FakeServer {
  /** How many open notebooks use each kernel that runs. */
  connections = new Map<string, number>();

  get running(): string[] {
    return [...this.connections.keys()];
  }

  /** JupyterLab connects to the kernel that runs, or starts one. */
  open(path: string): object {
    this._connect(path, 1);
    return {
      ...new FakePanel(null, path).context,
      initialize: async () => undefined,
      sessionContext: {
        session: { id: path, kernel: { id: path } },
        shutdown: () => this.shutdown(path)
      },
      dispose: () => this._connect(path, -1)
    };
  }

  shutdown = async (path: string): Promise<void> => {
    this.connections.delete(path);
  };

  get manager(): object {
    const refreshRunning = async (): Promise<void> => undefined;
    const kernels = [...this.connections].map(([id, connections]) => ({
      id,
      connections
    }));
    return { kernels: { refreshRunning, running: () => kernels.values() } };
  }

  private _connect(path: string, change: number): void {
    const known = this.connections.get(path);
    if (known !== undefined || change > 0) {
      this.connections.set(path, (known ?? 0) + change);
    }
  }
}

describe('BackgroundNotebooks', () => {
  let server: FakeServer;
  let limit: number;
  let contentProviderId: string | undefined;
  let notebooks: BackgroundNotebooks;

  beforeEach(() => {
    server = new FakeServer();
    limit = 1;
    contentProviderId = undefined;
    jest
      .mocked(Context)
      .mockImplementation(({ path }) => server.open(path) as any);
    notebooks = new BackgroundNotebooks({
      get manager() {
        return server.manager;
      },
      registry: {
        getModelFactory: () => undefined,
        getWidgetFactory: () => ({ contentProviderId })
      },
      limit: () => limit,
      isInTab: () => false
    } as any);
  });

  const use = (path: string): Promise<void> =>
    notebooks.use(path, async () => undefined);

  it('read a notebook from the same place as a tab', async () => {
    contentProviderId = 'rtc';
    await use('a.ipynb');
    expect(Context).toHaveBeenLastCalledWith(
      expect.objectContaining({ contentProviderId: 'rtc' })
    );
  });

  it('tell the agent that it cannot go on when JupyterLab cannot read the notebook', async () => {
    jest.mocked(Context).mockReturnValueOnce({
      ready: new Promise(() => undefined),
      initialize: () => Promise.reject(new Error('Not JSON')),
      dispose: () => undefined
    } as any);
    await expect(use('a.ipynb')).rejects.toThrow(StuckError);
  });

  it('shut down the kernel of a notebook that they close', async () => {
    await use('a.ipynb');
    await notebooks.close('a.ipynb');
    expect(server.running).toEqual([]);
  });

  it('shut down the kernel of a finished task first for another task', async () => {
    limit = 2;
    await use('a.ipynb');
    await use('b.ipynb');
    notebooks.finish('b.ipynb');
    await use('c.ipynb');
    expect(server.running).toEqual(['a.ipynb', 'c.ipynb']);
  });

  it('shut down only one kernel for another task', async () => {
    limit = 2;
    await use('a.ipynb');
    await use('b.ipynb');
    const { shutdown } = server;
    // `b` has a call while the kernel of `a` shuts down.
    server.shutdown = async path => {
      if (path === 'a.ipynb') {
        await use('b.ipynb');
      }
      await shutdown(path);
    };
    await use('c.ipynb');
    expect(server.running).toEqual(['b.ipynb', 'c.ipynb']);
  });

  describe('after the person stops the question', () => {
    let end: () => void;

    /** The first notebook uses the only kernel, and the second one waits. */
    beforeEach(() => {
      const first = new Promise<void>(resolve => {
        end = resolve;
      });
      void notebooks.use('a.ipynb', () => first);
    });

    it.each([
      ['use a kernel', 'a.ipynb'],
      ['wait for one', 'b.ipynb']
    ])('are busy while they %s', (_, path) => {
      use('b.ipynb').catch(() => undefined);
      expect(notebooks.isBusy(path)).toBe(true);
    });

    it('are not busy without any work', () => {
      expect(notebooks.isBusy('c.ipynb')).toBe(false);
    });

    it('refuse the work that waits for a kernel', async () => {
      const run = jest.fn();
      const waits = notebooks.use('b.ipynb', run);
      void notebooks.stop('b.ipynb', 'Stopped.', () => undefined);
      await expect(waits).rejects.toThrow('Stopped.');
      expect(run).not.toHaveBeenCalled();
    });

    it('shut the kernel down once its code has ended', async () => {
      await notebooks.stop('a.ipynb', 'Stopped.', () => end());
      expect(server.running).toEqual([]);
    });
  });

  it('leave a kernel that another page uses', async () => {
    await use('a.ipynb');
    server.open('a.ipynb');
    await notebooks.close('a.ipynb');
    expect(server.running).toEqual(['a.ipynb']);
  });
});
