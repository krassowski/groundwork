import './silenceYjsWarning';

import { CodeCell } from '@jupyterlab/cells';
import { Signal } from '@lumino/signaling';

import type { TaskKernel } from '../subshell';
import { TaskKernels } from '../subshell';

class FakeConnection {
  constructor(public supportsSubshells = true) {}

  statusChanged = new Signal<any, string>(this);
  disposed = new Signal<any, void>(this);
  info = Promise.resolve({});
  open = 0;
  opened = 0;
  /** The most subshells that the page asked for at the same time. */
  mostAsked = 0;
  /** The page gets the outputs and the idle status, but no reply. */
  isLossy = false;
  /** What each code prints. */
  prints: Record<string, string> = {};
  /** The code that each shell got. The main shell has no ID. */
  requests: [string | null, string][] = [];

  requestCreateSubshell(): object {
    const reply = { content: { subshell_id: `s${++this.opened}` } };
    this.open += 1;
    this._asked += 1;
    this.mostAsked = Math.max(this.mostAsked, this._asked);
    const future = { onReply: (_: object): void => undefined };
    void Promise.resolve().then(() => {
      this._asked -= 1;
      future.onReply(reply);
    });
    return future;
  }

  requestDeleteSubshell(): void {
    this.open -= 1;
  }

  sendShellMessage({ header, content }: any, expectReply: boolean): object {
    this.requests.push([header.subshell_id, content.code]);
    const isLost = this.isLossy && expectReply;
    const future = {
      onIOPub: (_: object): void => undefined,
      done: Promise.resolve().then(() => {
        const text = this.prints[content.code];
        const stream = { header: { msg_type: 'stream' }, content: { text } };
        if (text) {
          future.onIOPub(stream);
        }
        return isLost ? new Promise(() => undefined) : undefined;
      })
    };
    return future;
  }

  private _asked = 0;
}

describe('TaskKernels', () => {
  let kernel: FakeConnection;
  let kernels: TaskKernels;
  let running: Set<string>;
  let ends: Map<string, () => void>;

  const settle = (): Promise<void> =>
    new Promise(resolve => setTimeout(resolve, 0));

  /** Run code that ends when the test calls the function in `ends`. */
  const start = (
    id: string,
    {
      main = kernel,
      signal
    }: { main?: FakeConnection; signal?: AbortSignal } = {}
  ): Promise<TaskKernel> =>
    kernels.use(
      main as any,
      id,
      async task => {
        running.add(id);
        await new Promise<void>(resolve => ends.set(id, resolve));
        running.delete(id);
        return task;
      },
      signal
    );

  beforeEach(() => {
    kernel = new FakeConnection();
    kernels = new TaskKernels(() => 2);
    running = new Set();
    ends = new Map();
  });

  it('runs as many tasks at the same time as the person allows', async () => {
    ['a', 'b', 'c'].forEach(id => void start(id));
    await settle();
    expect([...running]).toEqual(['a', 'b']);
  });

  it('starts the next task when one ends', async () => {
    ['a', 'b', 'c'].forEach(id => void start(id));
    await settle();
    ends.get('a')!();
    await settle();
    expect([...running]).toEqual(['b', 'c']);
  });

  // With jupyter-server-documents, only the last connection gets replies.
  it('sends the code of each task over the connection of the notebook', async () => {
    const [a, b] = ['a', 'b'].map(id => start(id));
    await settle();
    kernel.requests.length = 0;
    ends.get('a')!();
    ends.get('b')!();
    await (await a).runIsolated('x');
    await (await b).runIsolated('y');
    expect(kernel.requests.map(([shell]) => shell)).toEqual(['s1', 's2']);
  });

  // With jupyter-server-documents, a reply can get lost during a request.
  it('asks for one subshell after another', async () => {
    ['a', 'b'].forEach(id => void start(id));
    await settle();
    expect([kernel.opened, kernel.mostAsked]).toEqual([2, 1]);
  });

  describe('when replies of the kernel get lost', () => {
    let task: TaskKernel;

    beforeEach(async () => {
      kernel.isLossy = true;
      void kernels.use(kernel as any, 'a', async each => {
        task = each;
      });
      await settle();
    });

    it('leaves a cell idle and without a count', async () => {
      jest
        .spyOn(CodeCell, 'execute')
        .mockImplementation(async (_, { session }) => {
          const reply = await session!.kernel!.requestExecute({ code: 'x' })
            .done;
          return reply!.content && undefined;
        });
      const model = { executionCount: 7, executionState: 'running' };
      void task.runCell({ model } as any);
      await settle();
      expect(model).toEqual({ executionCount: null, executionState: 'idle' });
    });

    it('is new when the kernel has run no cell', async () => {
      kernel.prints['print(get_ipython().execution_count)'] = '1\n';
      expect(await Promise.race([task.isNew(), settle()])).toBe(true);
    });
  });

  it('uses the subshell again after a task ends', async () => {
    void start('a');
    await settle();
    ends.get('a')!();
    await settle();
    void start('b');
    await settle();
    expect(kernel.opened).toBe(1);
  });

  it('runs one task after another in a kernel without subshells', async () => {
    const old = new FakeConnection(false);
    ['a', 'b'].forEach(id => void start(id, { main: old }));
    await settle();
    expect([[...running], old.opened]).toEqual([['a'], 0]);
  });

  it('opens a new subshell after the kernel restarted', async () => {
    void start('a');
    await settle();
    kernel.statusChanged.emit('restarting');
    void start('b');
    await settle();
    expect(kernel.opened).toBe(2);
  });

  it('starts the tasks that waited when the kernel restarts', async () => {
    ['a', 'b', 'c'].forEach(id => void start(id));
    await settle();
    kernel.statusChanged.emit('restarting');
    await settle();
    expect(running).toContain('c');
  });

  it('sends no interrupt to a kernel that runs no task', () => {
    kernels.stop(kernel as any, 'q/Chile');
    expect(kernel.requests).toEqual([]);
  });

  describe('a task that the person stopped while it waited', () => {
    let person: AbortController;
    let stopped: Promise<unknown>;

    beforeEach(async () => {
      person = new AbortController();
      ['a', 'b'].forEach(id => void start(id));
      await settle();
      stopped = start('c', { signal: person.signal }).catch(reason => reason);
      void start('d');
      await settle();
      person.abort(new Error('The person stopped it.'));
    });

    it('gets the reason without waiting', async () => {
      expect(await stopped).toEqual(new Error('The person stopped it.'));
    });

    it('does not start when another task ends', async () => {
      ends.get('a')!();
      await settle();
      expect([...running]).toEqual(['b', 'd']);
    });
  });

  it('sends no more code of a task that the person stopped', async () => {
    const person = new AbortController();
    const done = start('a', { signal: person.signal });
    await settle();
    kernel.requests.length = 0;
    person.abort(new Error('The person stopped it.'));
    ends.get('a')!();
    const task = await done;
    await expect(task.runIsolated('x')).rejects.toThrow('stopped it');
  });

  it('stops the code of one task', async () => {
    void start('q/Chile');
    await settle();
    kernel.requests.length = 0;
    kernels.stop(kernel as any, 'q/Chile');
    await settle();
    expect(kernel.requests).toEqual([
      ['s2', 'get_ipython().groundwork_tasks.stop("q/Chile")']
    ]);
  });

  it('stops a task in a new subshell while the other shells run code', async () => {
    ['a', 'b'].forEach(id => void start(id));
    await settle();
    kernel.requests.length = 0;
    kernels.stop(kernel as any, 'a');
    await settle();
    expect([kernel.requests[0][0], kernel.opened, kernel.open]).toEqual([
      's3',
      3,
      2
    ]);
  });
});
