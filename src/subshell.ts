import type { ISessionContext } from '@jupyterlab/apputils';
import { CodeCell } from '@jupyterlab/cells';
import type { IOutput } from '@jupyterlab/nbformat';
import type { Kernel, KernelMessage } from '@jupyterlab/services';

import type { IIsolatedResult } from './kernel';
import {
  callTasks,
  INSTALL_TASKS,
  join,
  outputsOf,
  requestWithoutHistory
} from './kernel';

const SUBSHELL_TIMEOUT = 15_000;

const WAKE_INTERVAL = 1000;

const IDLE_TIMEOUT = 60_000;

export class TaskKernel {
  constructor(
    readonly connection: Kernel.IKernelConnection,
    private _id: string,
    private _signal?: AbortSignal
  ) {}

  install(): Promise<IOutput[]> {
    return this._send(INSTALL_TASKS);
  }

  /** `before` runs when the task has no variables. Returns its outputs. */
  prepare(isFresh: boolean, before: string[] = []): Promise<IOutput[]> {
    return this._send(callTasks('prepare', this._id, isFresh, before));
  }

  async runCell(cell: CodeCell): Promise<void> {
    this._signal?.throwIfAborted();
    const kernel: Pick<Kernel.IKernelConnection, 'requestExecute'> = {
      requestExecute: ({ code }, _, metadata) =>
        requestWithoutHistory(
          {
            requestExecute: content =>
              this.connection.requestExecute(content, false, metadata)
          },
          callTasks('run', this._id, code),
          true
        )
    };
    const context = { session: { kernel } } as unknown as ISessionContext;
    await CodeCell.execute(cell, context);
    // The count would be the one of the last cell of the person.
    cell.model.executionCount = null;
  }

  /** Run code whose changes the task does not keep, and then a check. */
  runIsolated(code: string, check?: string): Promise<IIsolatedResult> {
    const outputs = this._send(
      callTasks('run_isolated', this._id, code, check !== undefined)
    );
    return join(
      outputs,
      check === undefined
        ? null
        : this._send(callTasks('check', this._id, check))
    );
  }

  /** The next cell that the person runs uses the variables of the task. */
  useForNextCell(code: string, isFresh: boolean, before: string[]): void {
    void this.install().catch(() => undefined);
    void this.prepare(isFresh, before).catch(() => undefined);
    void this._send(callTasks('use_for_next_cell', this._id, code)).catch(
      () => undefined
    );
  }

  private async _send(code: string): Promise<IOutput[]> {
    this._signal?.throwIfAborted();
    return outputsOf(requestWithoutHistory(this.connection, code, true));
  }
}

/** Without subshells, a kernel runs one task after another. */
export class TaskKernels {
  /** `_limit` returns how many tasks can run at the same time. */
  constructor(private _limit: () => number) {}

  async use<T>(
    kernel: Kernel.IKernelConnection,
    id: string,
    run: (task: TaskKernel) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const pool =
      this._pools.get(kernel) ?? new SubshellPool(kernel, this._limit);
    this._pools.set(kernel, pool);
    const connection = await pool.acquire(signal);
    try {
      signal?.throwIfAborted();
      return await run(new TaskKernel(connection, id, signal));
    } finally {
      pool.release(connection);
    }
  }

  stop(kernel: Kernel.IKernelConnection, id: string): void {
    const pool = this._pools.get(kernel);
    if (pool?.isBusy) {
      pool.send(callTasks('stop', id)).catch(reason => {
        console.error('The code of a task was not interrupted.', reason);
      });
    }
  }

  forget(kernel: Kernel.IKernelConnection, id: string): void {
    const pool = this._pools.get(kernel);
    if (pool) {
      requestWithoutHistory(
        pool.idle ?? kernel,
        callTasks('forget', id),
        true
      ).done.catch(() => undefined);
    }
  }

  private _pools = new WeakMap<Kernel.IKernelConnection, SubshellPool>();
}

class SubshellPool {
  constructor(
    private _kernel: Kernel.IKernelConnection,
    private _limit: () => number
  ) {
    _kernel.statusChanged.connect(this._onStatus, this);
    _kernel.disposed.connect(this._reset, this);
  }

  get isBusy(): boolean {
    return this._used.size > 0;
  }

  get idle(): Kernel.IKernelConnection | undefined {
    return this._idle[this._idle.length - 1]?.connection;
  }

  async acquire(signal?: AbortSignal): Promise<Kernel.IKernelConnection> {
    for (;;) {
      signal?.throwIfAborted();
      const idle = this._idle.pop();
      if (idle) {
        this._used.add(idle.connection);
        return idle.connection;
      }
      await this._kernel.info;
      const limit = this._kernel.supportsSubshells ? this._limit() : 1;
      if (this._used.size + this._opening < Math.max(1, limit)) {
        const connection = await this._open();
        if (connection) {
          return connection;
        }
      } else {
        await new Promise<void>(resolve => {
          this._waiting.push(resolve);
          signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      }
    }
  }

  /** Runs the code even while every shell of the kernel is busy. */
  async send(code: string): Promise<void> {
    const { idle } = this;
    const connection =
      idle ??
      (this._kernel.supportsSubshells
        ? await openSubshell(this._kernel)
        : this._kernel);
    try {
      await requestWithoutHistory(connection, code, true).done;
    } finally {
      if (connection !== idle && connection !== this._kernel) {
        // The connection deletes its subshell.
        connection.dispose();
      }
    }
  }

  release(connection: Kernel.IKernelConnection): void {
    // The subshell ended with the restart of the kernel.
    if (this._used.delete(connection)) {
      const idle = { connection };
      this._idle.push(idle);
      setTimeout(() => this._close(idle), IDLE_TIMEOUT);
    }
    this._wake();
  }

  /** All of them, because a task that the person stopped takes no subshell. */
  private _wake(): void {
    this._waiting.splice(0).forEach(wake => wake());
  }

  private async _open(): Promise<Kernel.IKernelConnection | null> {
    const restarts = this._restarts;
    this._opening += 1;
    try {
      const connection = this._kernel.supportsSubshells
        ? await openSubshell(this._kernel)
        : this._kernel;
      this._installed ??= new TaskKernel(connection, '').install();
      await this._installed;
      if (restarts !== this._restarts) {
        disposeConnection(this._kernel, connection);
        return null;
      }
      this._used.add(connection);
      return connection;
    } catch (reason) {
      this._installed = null;
      this._wake();
      throw reason;
    } finally {
      if (restarts === this._restarts) {
        this._opening -= 1;
      }
    }
  }

  private _close(idle: { connection: Kernel.IKernelConnection }): void {
    const place = this._idle.indexOf(idle);
    if (place !== -1) {
      this._idle.splice(place, 1);
      if (idle.connection !== this._kernel) {
        // The connection deletes its subshell.
        idle.connection.dispose();
      }
    }
  }

  private _onStatus(_: unknown, status: KernelMessage.Status): void {
    if (['restarting', 'autorestarting', 'dead'].includes(status)) {
      this._reset();
    }
  }

  /** The subshells end with their kernel. */
  private _reset(): void {
    this._restarts += 1;
    const known = [
      ...this._used,
      ...this._idle.map(({ connection }) => connection)
    ];
    this._used.clear();
    this._idle = [];
    this._opening = 0;
    this._installed = null;
    known.forEach(connection => disposeConnection(this._kernel, connection));
    this._wake();
  }

  private _idle: { connection: Kernel.IKernelConnection }[] = [];
  private _installed: Promise<unknown> | null = null;
  /** The number of restarts that this page has seen. */
  private _restarts = 0;
  private _opening = 0;
  private _used = new Set<Kernel.IKernelConnection>();
  private _waiting: (() => void)[] = [];
}

/** Sends no request to the subshell, which no longer exists. */
function disposeConnection(
  kernel: Kernel.IKernelConnection,
  connection: Kernel.IKernelConnection
): void {
  if (connection !== kernel) {
    connection.subshellId = null;
    connection.dispose();
  }
}

/** Open a connection whose requests go to a new subshell. */
async function openSubshell(
  kernel: Kernel.IKernelConnection
): Promise<Kernel.IKernelConnection> {
  const creating = kernel.requestCreateSubshell({});
  const reply = await withTimeout(
    // The idle status after the reply can get lost while the kernel restarts.
    new Promise<KernelMessage.ICreateSubshellReplyMsg>(resolve => {
      creating.onReply = resolve;
    })
  );
  const connection = kernel.clone({ handleComms: false });
  // Set before the connection opens, so that its first request has it.
  connection.subshellId = reply.content.subshell_id ?? null;
  // ipykernel 7.3 reads the first request of a new connection only when another
  // request comes: https://github.com/ipython/ipykernel/issues/1554
  const waking = setInterval(() => {
    kernel.requestKernelInfo().catch(() => undefined);
  }, WAKE_INTERVAL);
  try {
    await withTimeout(connection.info);
    return connection;
  } catch (reason) {
    disposeConnection(kernel, connection);
    throw reason;
  } finally {
    clearInterval(waking);
  }
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('The kernel did not open a subshell.')),
      SUBSHELL_TIMEOUT
    );
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
