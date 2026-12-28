import type { ISessionContext } from '@jupyterlab/apputils';
import { CodeCell } from '@jupyterlab/cells';
import type { IOutput } from '@jupyterlab/nbformat';
import type { Kernel } from '@jupyterlab/services';
import { KernelMessage } from '@jupyterlab/services';

import type { ExecuteFuture } from './kernel';
import {
  callTasks,
  hasStopped,
  INSTALL_TASKS,
  outputsOf,
  requestWithoutHistory
} from './kernel';
import { textOf } from './outputs';

const SUBSHELL_TIMEOUT = 15_000;

const IDLE_TIMEOUT = 60_000;

/** What JupyterLab reads in the reply to a cell. */
const NO_REPLY = { content: {}, header: {}, metadata: {} };

/**
 * A subshell, or the main shell without an ID. Its requests use the connection
 * of the notebook, as the comms of JupyterLab do, because with
 * jupyter-server-documents a second connection takes the replies of the first.
 */
export class Shell {
  constructor(
    private _kernel: Kernel.IKernelConnection,
    private _id: string | null = null
  ) {}

  requestExecute: Kernel.IKernelConnection['requestExecute'] = (
    content,
    disposeOnDone,
    metadata
  ) => {
    const message =
      KernelMessage.createMessage<KernelMessage.IExecuteRequestMsg>({
        msgType: 'execute_request',
        channel: 'shell',
        username: this._kernel.username,
        session: this._kernel.clientId,
        subshellId: this._id,
        content,
        metadata
      });
    // Only the main shell drops code, so only its reply tells more than the
    // idle status. With jupyter-server-documents, a reply can get lost:
    // https://github.com/jupyter/jupyter_client/pull/1145
    return this._kernel.sendShellMessage(
      message,
      this._id === null,
      disposeOnDone
    ) as ExecuteFuture;
  };

  close(): void {
    if (this._id && !this._kernel.isDisposed) {
      this._kernel.requestDeleteSubshell({ subshell_id: this._id });
    }
  }
}

export class TaskKernel {
  constructor(
    private _shell: Shell,
    private _id: string,
    private _signal?: AbortSignal
  ) {}

  install(): Promise<IOutput[]> {
    return this._send(INSTALL_TASKS);
  }

  /** Whether no cell of the notebook has run. Works while one runs. */
  async isNew(): Promise<boolean> {
    const count = 'print(get_ipython().execution_count)';
    return textOf(await this._send(count)) === '1';
  }

  /** `before` runs when the task has no variables. Returns its outputs. */
  prepare(isFresh: boolean, before: string[] = []): Promise<IOutput[]> {
    return this._send(callTasks('prepare', this._id, isFresh, before));
  }

  async runCell(cell: CodeCell): Promise<void> {
    this._signal?.throwIfAborted();
    const requestExecute: Shell['requestExecute'] = ({ code }, _, metadata) => {
      const future = requestWithoutHistory(
        {
          requestExecute: content =>
            this._shell.requestExecute(content, false, metadata)
        },
        callTasks('run', this._id, code),
        true
      );
      const done = future.done.then(reply => reply ?? NO_REPLY);
      return Object.defineProperty(future, 'done', { value: done });
    };
    const context = {
      session: { kernel: { requestExecute } }
    } as unknown as ISessionContext;
    await CodeCell.execute(cell, context);
    // The count would be the one of the last cell of the person.
    cell.model.executionCount = null;
    cell.model.executionState = 'idle';
  }

  /** Run code whose changes the task does not keep. */
  runIsolated(code: string): Promise<IOutput[]> {
    return this._send(callTasks('run_isolated', this._id, code));
  }

  private async _send(code: string): Promise<IOutput[]> {
    this._signal?.throwIfAborted();
    return outputsOf(requestWithoutHistory(this._shell, code, true));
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
    const shell = await pool.acquire(signal);
    try {
      signal?.throwIfAborted();
      return await run(new TaskKernel(shell, id, signal));
    } finally {
      pool.release(shell);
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

  get idle(): Shell | undefined {
    return this._idle[this._idle.length - 1]?.shell;
  }

  async acquire(signal?: AbortSignal): Promise<Shell> {
    for (;;) {
      signal?.throwIfAborted();
      const idle = this._idle.pop();
      if (idle) {
        this._used.add(idle.shell);
        return idle.shell;
      }
      await this._kernel.info;
      const limit = this._kernel.supportsSubshells ? this._limit() : 1;
      if (this._used.size + this._opening < Math.max(1, limit)) {
        const shell = await this._open();
        if (shell) {
          return shell;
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
    const shell = idle ?? (await openShell(this._kernel));
    try {
      await requestWithoutHistory(shell, code, true).done;
    } finally {
      if (shell !== idle) {
        shell.close();
      }
    }
  }

  release(shell: Shell): void {
    // The subshell ended with the restart of the kernel.
    if (this._used.delete(shell)) {
      const idle = { shell };
      this._idle.push(idle);
      setTimeout(() => this._close(idle), IDLE_TIMEOUT);
    }
    this._wake();
  }

  /** All of them, because a task that the person stopped takes no subshell. */
  private _wake(): void {
    this._waiting.splice(0).forEach(wake => wake());
  }

  private async _open(): Promise<Shell | null> {
    const restarts = this._restarts;
    this._opening += 1;
    try {
      // One after another, because jupyter-server-documents can lose the reply
      // to a request while it sends the next one. Drop this once it cannot:
      // https://github.com/jupyter/jupyter_client/pull/1145
      const opened = this._last.then(() => openShell(this._kernel));
      this._last = opened.catch(() => undefined);
      const shell = await opened;
      this._installed ??= new TaskKernel(shell, '').install();
      await this._installed;
      if (restarts !== this._restarts) {
        return null;
      }
      this._used.add(shell);
      return shell;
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

  private _close(idle: { shell: Shell }): void {
    const place = this._idle.indexOf(idle);
    if (place !== -1) {
      this._idle.splice(place, 1);
      idle.shell.close();
    }
  }

  private _onStatus(_: unknown, status: KernelMessage.Status): void {
    if (hasStopped(status)) {
      this._reset();
    }
  }

  /** The subshells end with their kernel. */
  private _reset(): void {
    this._restarts += 1;
    this._used.clear();
    this._idle = [];
    this._opening = 0;
    this._last = Promise.resolve();
    this._installed = null;
    this._wake();
  }

  private _idle: { shell: Shell }[] = [];
  private _last: Promise<unknown> = Promise.resolve();
  private _installed: Promise<unknown> | null = null;
  /** The number of restarts that this page has seen. */
  private _restarts = 0;
  private _opening = 0;
  private _used = new Set<Shell>();
  private _waiting: (() => void)[] = [];
}

/** Opens a new subshell, when the kernel has subshells. */
async function openShell(kernel: Kernel.IKernelConnection): Promise<Shell> {
  if (!kernel.supportsSubshells) {
    return new Shell(kernel);
  }
  // The idle status after the reply can get lost while the kernel restarts.
  const reply = await withTimeout(
    new Promise<KernelMessage.ICreateSubshellReplyMsg>(resolve => {
      kernel.requestCreateSubshell({}).onReply = resolve;
    })
  );
  return new Shell(kernel, reply.content.subshell_id);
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
