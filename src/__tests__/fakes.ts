import { YNotebook } from '@jupyter/ydoc';
import type { IOutput } from '@jupyterlab/nbformat';
import type {
  INotebookCellExecutor,
  NotebookPanel
} from '@jupyterlab/notebook';
import type { Kernel } from '@jupyterlab/services';
import { MessageLoop } from '@lumino/messaging';
import { Signal } from '@lumino/signaling';
import { Widget } from '@lumino/widgets';
import * as Y from 'yjs';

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
  headingsResolved = true;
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

  /** JupyterLab folds a cell for any true value in the file. */
  get inputHidden(): boolean {
    const jupyter = this.model.sharedModel.getMetadata('jupyter');
    const isFolded = Boolean(jupyter?.source_hidden);
    return this._panel.hidden.get(this.model.id) ?? isFolded;
  }

  set inputHidden(value: boolean) {
    this._panel.hidden.set(this.model.id, value);
  }

  get headingCollapsed(): boolean | undefined {
    const { sharedModel } = this.model;
    const key = 'jp-MarkdownHeadingCollapsed';
    return sharedModel.cell_type === 'markdown'
      ? (sharedModel.getMetadata(key) ?? false)
      : undefined;
  }

  get headingInfo(): { level: number } {
    const [marks = ''] = /^#+(?= )/.exec(this.model.sharedModel.source) ?? [];
    return { level: this.headingsResolved && marks ? marks.length : -1 };
  }

  getHeadings = async (): Promise<object[]> => [];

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
      connection,
      prepare: async (_: boolean, before: string[] = []) =>
        before.flatMap(outputsOf),
      runCell: async ({ model }: FakeCell) =>
        model.sharedModel.setOutputs(outputsOf(model.sharedModel.getSource())),
      runIsolated: async (code: string) => ({
        outputs: outputsOf(code),
        check: []
      })
    });
  };
}

/** What JupyterLab knows about the file of a notebook. */
class FakeModel {
  constructor(private _notebook: () => YNotebook) {}

  collaborative = false;
  dirty = true;
  stateChanged = new Signal<any, { name: string; newValue: unknown }>(this);

  get sharedModel(): YNotebook {
    return this._notebook();
  }

  /** With jupyter-collaboration, the server saves the notebook. */
  noteSaved(): void {
    this.dirty = false;
    this.stateChanged.emit({ name: 'dirty', newValue: false });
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
  /** Without a call of `hide`, the tab is in front. */
  isVisible = true;
  isDisposed = false;
  node = document.createElement('div');
  saveState = new Signal<any, string>(this);
  model = new FakeModel(() => this.notebook);

  get context(): any {
    const path = (): string => this.path;
    return {
      get localPath() {
        return path();
      },
      isDisposed: false,
      model: this.model,
      save: () => this.save(),
      saveState: this.saveState
    };
  }

  /** Lumino needs it to send a message. */
  processMessage = (): void => undefined;

  /** Lumino sends the message after a widget shows, and before it hides. */
  show(): void {
    this.isVisible = true;
    MessageLoop.sendMessage(this, Widget.Msg.AfterShow);
  }

  hide(): void {
    MessageLoop.sendMessage(this, Widget.Msg.BeforeHide);
    this.isVisible = false;
  }

  save = async (): Promise<void> => {
    this.saveState.emit('started');
    this.saveState.emit('completed');
  };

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

/** Lets the server run each cell, which ends when the test calls `end`. */
export class FakeServerExecutor {
  constructor(private _outputs: Record<string, IOutput[]> = {}) {}

  /** The code that the server has. */
  ran: string[] = [];
  end: () => void = () => undefined;

  runCell: INotebookCellExecutor['runCell'] = async ({
    cell,
    onCellExecuted,
    onCellExecutionScheduled
  }) => {
    const code = cell.model.sharedModel as any;
    const source = code.getSource() as string;
    this.ran.push(source);
    code.executionState = 'running';
    code.setOutputs([]);
    onCellExecutionScheduled({ cell });
    this.end = () => {
      const outputs = this._outputs[source] ?? [];
      code.setOutputs(outputs);
      code.executionState = 'idle';
      code.execution_count = this.ran.length;
      const success = !outputs.some(
        ({ output_type }) => output_type === 'error'
      );
      onCellExecuted({ cell, success });
    };
    return true;
  };
}
