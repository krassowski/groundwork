import './silenceYjsWarning';

import { Signal } from '@lumino/signaling';

import type { TaskKernel } from '../subshell';
import { TaskKernels } from '../subshell';

class FakeConnection {
  constructor(
    public supportsSubshells = true,
    private _main?: FakeConnection
  ) {}

  subshellId: string | null = null;
  statusChanged = new Signal<any, string>(this);
  disposed = new Signal<any, void>(this);
  info = Promise.resolve({});
  open = 0;
  opened = 0;
  requests: string[] = [];

  requestCreateSubshell(): object {
    const reply = { content: { subshell_id: `s${++this.opened}` } };
    this.open += 1;
    const future = { onReply: (_: object): void => undefined };
    void Promise.resolve().then(() => future.onReply(reply));
    return future;
  }

  requestKernelInfo = async (): Promise<object> => ({});

  requestExecute({ code }: { code: string }): object {
    this.requests.push(code);
    return { done: Promise.resolve() };
  }

  clone(): FakeConnection {
    const clone = new FakeConnection(true, this);
    clone.requests = this.requests;
    return clone;
  }

  dispose(): void {
    if (this.subshellId) {
      this._main!.open -= 1;
    }
  }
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
      'get_ipython().groundwork_tasks.stop("q/Chile")'
    ]);
  });

  it('stops a task in a new subshell while the other shells run code', async () => {
    ['a', 'b'].forEach(id => void start(id));
    await settle();
    const request = jest.spyOn(kernel, 'requestExecute');
    kernels.stop(kernel as any, 'a');
    await settle();
    expect([request.mock.calls, kernel.opened, kernel.open]).toEqual([
      [],
      3,
      2
    ]);
  });
});
