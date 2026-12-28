import { YNotebook } from '@jupyter/ydoc';
import type { IOutput } from '@jupyterlab/nbformat';
import type {
  INotebookCellExecutor,
  NotebookPanel
} from '@jupyterlab/notebook';
import type { Kernel } from '@jupyterlab/services';
import { Signal } from '@lumino/signaling';
import * as Y from 'yjs';

import { isNew } from '../kernel';

/** What another person does in a shared notebook while it stays as it is here. */
export function changeElsewhere(
  notebook: YNotebook,
  change: (theirs: YNotebook) => void
): void {
  const theirs = new YNotebook();
  Y.applyUpdate(theirs.ydoc, Y.encodeStateAsUpdate(notebook.ydoc));
  change(theirs);
  Y.applyUpdate(notebook.ydoc, Y.encodeStateAsUpdate(theirs.ydoc));
}

/** A kernel that replies with the outputs that a test gives for each code. */
export class FakeKernel {
  constructor(public outputs: Record<string, IOutput[]> = {}) {}

  /** The code that ran outside of the cells, as the answer has it. */
  requests: string[] = [];
  language = 'R';
  implementation = 'xeus-r';
  status: Kernel.Status = 'idle';
  count = 1;
  /** How many of the next requests the kernel drops. */
  drops = 0;
  interrupt = jest.fn(async () => undefined);
  disposed = new Signal<any, void>(this);

  get info(): Promise<object> {
    return Promise.resolve({
      implementation: this.implementation,
      language_info: { name: this.language }
    });
  }

  requestExecute(content: { code: string }): {
    onIOPub: (message: any) => void;
    done: Promise<{ content: object }>;
  } {
    const [, inside] =
      /eval\(quote\(\{\n([^]*)\n\}\), new\.env/.exec(content.code) ?? [];
    const code = inside ?? content.code;
    if (code) {
      this.requests.push(code);
    }
    const future = {
      onIOPub: (message: any): void => undefined,
      done: Promise.resolve().then(() => {
        if (code && this.drops > 0) {
          this.drops -= 1;
          return { content: { status: 'aborted' } };
        }
        for (const { output_type, ...rest } of this.outputs[code] ?? []) {
          future.onIOPub({ header: { msg_type: output_type }, content: rest });
        }
        return { content: { execution_count: this.count } };
      })
    };
    return future;
  }

  get connection(): Kernel.IKernelConnection {
    return this as unknown as Kernel.IKernelConnection;
  }
}

export const value = (text: string): IOutput => ({
  output_type: 'execute_result',
  execution_count: null,
  metadata: {},
  data: { 'text/plain': text }
});

export const printed = (text: string): IOutput => ({
  output_type: 'stream',
  name: 'stdout',
  text
});

export const failure = (ename: string): IOutput => ({
  output_type: 'error',
  ename,
  evalue: '',
  traceback: [ename]
});

export const unknownName = (name: string): IOutput =>
  failure(`NameError: name '${name}' is not defined`);

/** JupyterLab leaves out the content when the options do not ask for it. */
export function contentFor(
  options: { content?: boolean } | undefined,
  content: unknown
): any {
  return !options || options.content ? content : null;
}

export class FakeCell {
  constructor(
    private _panel: FakePanel,
    public model: { id: string; sharedModel: any }
  ) {}

  classes = new Set<string>();
  isHidden = false;
  ready = Promise.resolve();

  get editor(): any {
    return {
      model: this.model,
      focus: () => undefined,
      getPositionAt: (offset: number) => offset,
      setCursorPosition: (offset: number) => {
        this._panel.cursor = { cell: this.model.id, offset };
      }
    };
  }

  get inputHidden(): boolean {
    return this._panel.hidden.get(this.model.id) ?? false;
  }

  set inputHidden(value: boolean) {
    this._panel.hidden.set(this.model.id, value);
  }

  addClass(name: string): void {
    this.classes.add(name);
  }

  removeClass(name: string): void {
    this.classes.delete(name);
  }

  hasClass(name: string): boolean {
    return this.classes.has(name);
  }

  setHidden(value: boolean): void {
    this.isHidden = value;
  }
}

/** Runs the code of tasks by writing the outputs that a test gives for it. */
export class FakeTasks {
  constructor(private _outputs: Record<string, IOutput[]> = {}) {}

  /** The ID of the task and the code, for each execution. */
  ran: [string, string][] = [];
  onRun: (code: string) => void = () => undefined;
  stop = jest.fn();
  forget = jest.fn();

  use = async (
    connection: Kernel.IKernelConnection,
    id: string,
    run: (task: any) => Promise<any>,
    signal?: AbortSignal
  ): Promise<any> => {
    const outputsOf = (code: string): IOutput[] => {
      signal?.throwIfAborted();
      this.ran.push([id, code]);
      this.onRun(code);
      return this._outputs[code] ?? [];
    };
    return run({
      isNew: () => isNew(connection),
      prepare: async (_: boolean, before: string[] = []) =>
        before.flatMap(outputsOf),
      runCell: async ({ model }: FakeCell) =>
        model.sharedModel.setOutputs(outputsOf(model.sharedModel.getSource())),
      runIsolated: async (code: string) => outputsOf(code)
    });
  };
}

/** What JupyterLab knows about the file of a notebook. */
class FakeModel {
  constructor(private _notebook: () => YNotebook) {}

  collaborative = false;
  dirty = true;
  stateChanged = new Signal<any, void>(this);

  get sharedModel(): YNotebook {
    return this._notebook();
  }
}

/** A notebook panel with a shared notebook and no page. */
export class FakePanel {
  constructor(
    public kernel: FakeKernel | null = new FakeKernel(),
    public path = 'visits.ipynb'
  ) {}

  notebook = YNotebook.create() as YNotebook;
  modelContentChanged = new Signal<any, void>(this);
  hidden = new Map<string, boolean>();
  isVisible = true;
  isDisposed = false;
  node = document.createElement('div');
  pathChanged = new Signal<any, string>(this);
  statusChanged = new Signal<any, Kernel.Status>(this);
  disposed = new Signal<any, void>(this);
  model = new FakeModel(() => this.notebook);
  /** Settles when JupyterLab has loaded the notebook. */
  ready = Promise.resolve();

  get context(): any {
    const path = (): string => this.path;
    return {
      get localPath() {
        return path();
      },
      isDisposed: false,
      model: this.model,
      pathChanged: this.pathChanged,
      ready: this.ready,
      save: () => this.save()
    };
  }

  save = async (): Promise<void> => undefined;

  activeCellIndex = -1;
  /** Where the code under test put the cursor. */
  cursor: { cell: string; offset: number } | null = null;

  get content(): any {
    const widgets = this.notebook.cells.map(cell => {
      const model = { id: cell.id, sharedModel: cell };
      const known = this._cells.get(cell.id);
      const isSame = known?.model.sharedModel === cell;
      const widget = isSame ? known : new FakeCell(this, model);
      this._cells.set(cell.id, widget);
      return widget;
    });
    const content = {
      model: { sharedModel: this.notebook },
      modelContentChanged: this.modelContentChanged,
      disposed: this.disposed,
      activeCell: widgets[this.activeCellIndex] ?? null,
      scrollToItem: async () => undefined,
      widgets
    };
    return Object.defineProperty(content, 'activeCellIndex', {
      set: index => {
        this.activeCellIndex = index;
      }
    });
  }

  get sessionContext(): any {
    const session = (): object | null =>
      this.kernel && { kernel: this.kernel.connection };
    return {
      ready: Promise.resolve(),
      hasNoKernel: false,
      pendingInput: false,
      statusChanged: this.statusChanged,
      get session() {
        return session();
      }
    };
  }

  get panel(): NotebookPanel {
    return this as unknown as NotebookPanel;
  }

  private _cells = new Map<string, FakeCell>();
}

/** Runs a cell by writing the outputs that the test gives for its code. */
export class FakeExecutor {
  constructor(private _outputs: Record<string, IOutput[]> = {}) {}

  ran: string[] = [];
  onRun: (code: string) => void = () => undefined;

  runCell: INotebookCellExecutor['runCell'] = async ({ cell }) => {
    const code = cell.model.sharedModel as any;
    const source = code.getSource() as string;
    this.ran.push(source);
    this.onRun(source);
    const outputs = this._outputs[source] ?? [];
    code.execution_count = this.ran.length;
    code.setOutputs(outputs);
    return !outputs.some(output => output.output_type === 'error');
  };
}

/** When the executor of a server package reports that a cell has run. */
export type Reports =
  /** jupyter-collaboration returns when the server has the cell. */
  | 'when the cell has finished, after its reply'
  /** jupyter-server-documents */
  | 'when the server has the cell'
  /** jupyter-server-nbmodel */
  | 'when the cell has finished, with its reply';

/** Lets the server run each cell, which finishes when the test calls `finish`. */
export class FakeServerExecutor {
  constructor(
    private _outputs: Record<string, IOutput[]> = {},
    private _reports: Reports = 'when the cell has finished, after its reply'
  ) {}

  /** The code that the server has. */
  ran: string[] = [];
  /** The server writes the result of the cell into the notebook. */
  finish: () => void = () => undefined;
  /** The reply comes, for an executor that waits until the cell has finished. */
  reply: () => void = () => undefined;
  /** The request fails, for an executor that waits until the cell has finished. */
  fail: () => void = () => undefined;

  runCell: INotebookCellExecutor['runCell'] = async ({
    cell,
    onCellExecuted,
    onCellExecutionScheduled
  }) => {
    const code = cell.model.sharedModel as any;
    const source = code.getSource() as string;
    const outputs = this._outputs[source] ?? [];
    const success = !outputs.some(({ output_type }) => output_type === 'error');
    this.ran.push(source);
    onCellExecutionScheduled({ cell });
    code.executionState = 'running';
    code.setOutputs([]);
    this.finish = () => {
      code.setOutputs(outputs);
      code.executionState = 'idle';
      code.execution_count = this.ran.length;
      if (this._reports === 'when the cell has finished, after its reply') {
        onCellExecuted({ cell, success });
      }
    };
    if (this._reports === 'when the server has the cell') {
      onCellExecuted({ cell, success: true });
    } else if (this._reports === 'when the cell has finished, with its reply') {
      await new Promise<void>((resolve, reject) => {
        this.reply = resolve;
        this.fail = () => reject(new Error('Failed to fetch'));
      });
      onCellExecuted({ cell, success });
    }
    return true;
  };
}
