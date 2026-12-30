import './silenceYjsWarning';

import { Context } from '@jupyterlab/docregistry';
import { Signal } from '@lumino/signaling';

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
  activity = new Map<string, number>();

  get running(): string[] {
    return [...this.connections.keys()];
  }

  /** JupyterLab connects to the kernel that runs, or starts one. */
  open(path: string): { dispose: () => void } {
    this._connect(path, 1);
    this.use(path);
    // JupyterLab emits this when the kernel shuts down and when the notebook closes.
    const sessionChanged = new Signal<object, object>({});
    const sessionContext = {
      session: { id: path, kernel: { id: path } },
      sessionChanged,
      isDisposed: false,
      shutdown: async () => {
        await this.shutdown(path);
        sessionChanged.emit({ newValue: null });
      }
    };
    return {
      ...new FakePanel(null, path).context,
      initialize: async () => undefined,
      sessionContext,
      dispose: () => {
        this._connect(path, -1);
        sessionContext.isDisposed = true;
        sessionChanged.emit({ newValue: null });
      }
    };
  }

  use(path: string): void {
    this.activity.set(path, Date.now());
  }

  shutdown = async (path: string): Promise<void> => {
    this.connections.delete(path);
  };

  get manager(): object {
    const refreshRunning = async (): Promise<void> => undefined;
    const kernels = [...this.connections].map(([id, connections]) => ({
      id,
      connections,
      last_activity: new Date(this.activity.get(id)!).toISOString()
    }));
    const sessions = this.running.map(path => ({
      id: path,
      path,
      kernel: { id: path }
    }));
    return {
      kernels: { refreshRunning, running: () => kernels.values() },
      sessions: {
        refreshRunning,
        running: () => sessions.values(),
        shutdown: this.shutdown
      }
    };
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
  let minutes: number;
  let contentProviderId: string | undefined;
  let notebooks: BackgroundNotebooks;

  const openPage = (): BackgroundNotebooks =>
    new BackgroundNotebooks({
      get manager() {
        return server.manager;
      },
      registry: {
        getModelFactory: () => undefined,
        getWidgetFactory: () => ({ contentProviderId })
      },
      limit: () => limit,
      kernelMinutes: () => minutes
    } as any);

  beforeEach(() => {
    server = new FakeServer();
    limit = 1;
    minutes = 10;
    contentProviderId = undefined;
    jest
      .mocked(Context)
      .mockImplementation(({ path }) => server.open(path) as any);
    notebooks = openPage();
  });

  afterEach(() => {
    jest.useRealTimers();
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

  describe('after the last call of an agent', () => {
    const wait = (minutes: number): Promise<void> =>
      jest.advanceTimersByTimeAsync(minutes * 60_000);

    beforeEach(async () => {
      jest.useFakeTimers();
      await use('a.ipynb');
    });

    it('close the notebook, whose kernel goes on', async () => {
      await wait(2);
      expect([...server.connections]).toEqual([['a.ipynb', 0]]);
    });

    it('shut the kernel down after the minutes of the setting', async () => {
      await wait(9);
      const before = server.running;
      await wait(2);
      expect([before, server.running]).toEqual([['a.ipynb'], []]);
    });

    it('follow a change of the setting for a kernel that runs', async () => {
      await wait(9);
      minutes = 20;
      await wait(9);
      expect(server.running).toEqual(['a.ipynb']);
    });

    it('do not shut the kernel down with 0 minutes', async () => {
      minutes = 0;
      await wait(20);
      expect(server.running).toEqual(['a.ipynb']);
    });

    it('leave a kernel that another page used in the meantime', async () => {
      await wait(9);
      server.use('a.ipynb');
      await wait(9);
      expect(server.running).toEqual(['a.ipynb']);
    });

    /** The page before it is gone, with its timers. */
    const loadPage = async (type: 'reload' | 'navigate'): Promise<void> => {
      await wait(2);
      jest.clearAllTimers();
      Object.assign(performance, { getEntriesByType: () => [{ type }] });
      openPage();
      await wait(11);
    };

    it('shut the kernel down after a reload of the page', async () => {
      await loadPage('reload');
      expect(server.running).toEqual([]);
    });

    it('leave the kernels of the page that opened theirs', async () => {
      await loadPage('navigate');
      expect(server.running).toEqual(['a.ipynb']);
    });

    it('shut down the kernel that had no work for longest for another task', async () => {
      limit = 2;
      await wait(3);
      await use('b.ipynb');
      await wait(3);
      await use('c.ipynb');
      expect(server.running).toEqual(['b.ipynb', 'c.ipynb']);
    });

    it('shut the kernel down when the person stops the task', async () => {
      await wait(3);
      const before = server.running;
      await notebooks.stop('a.ipynb', 'Stopped.', () => undefined);
      expect([before, server.running]).toEqual([['a.ipynb'], []]);
    });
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

  it('close a notebook that the person opens, whose kernel goes on', async () => {
    await use('a.ipynb');
    await notebooks.handOver('a.ipynb');
    expect([...server.connections]).toEqual([['a.ipynb', 0]]);
  });

  it('leave a kernel that ran before the agent used the notebook', async () => {
    server.open('a.ipynb').dispose();
    await use('a.ipynb');
    await notebooks.close('a.ipynb');
    expect(server.running).toEqual(['a.ipynb']);
  });

  it('leave a kernel that another page uses', async () => {
    await use('a.ipynb');
    server.open('a.ipynb');
    await notebooks.close('a.ipynb');
    expect(server.running).toEqual(['a.ipynb']);
  });
});
