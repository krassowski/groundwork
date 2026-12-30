import type { IEditorMimeTypeService } from '@jupyterlab/codeeditor';
import type { DocumentRegistry } from '@jupyterlab/docregistry';
import { Context } from '@jupyterlab/docregistry';
import type { INotebookModel, NotebookPanel } from '@jupyterlab/notebook';
import { NotebookWidgetFactory } from '@jupyterlab/notebook';
import type { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import type { ServiceManager } from '@jupyterlab/services';
import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import { saveDocument } from './saving';
import { StoppableWork } from './stoppable';
import { StuckError } from './stuck';

const KERNEL_TIMEOUT = 40_000;

/** How long a notebook keeps its kernel without work, in milliseconds. */
const IDLE_TIMEOUT = 60_000;

interface IOpenNotebook {
  panel: Promise<NotebookPanel>;
  busy: number;
  idleSince: number;
  /** Its kernel stays only until another task needs one. */
  isFinished: boolean;
  closing?: Promise<void>;
}

/** Runs notebooks without a tab, a few of them at the same time. */
export class BackgroundNotebooks {
  constructor(private _options: BackgroundNotebooks.IOptions) {}

  /** Emitted with the path of a notebook after a save. */
  get saved(): ISignal<this, string> {
    return this._saved;
  }

  /** Settles when nothing uses the notebook, so its file is up to date. */
  async settled(path: string): Promise<void> {
    const entry = this._notebooks.get(path);
    while (entry && entry.busy > 0) {
      await this._nextChange();
    }
  }

  isBusy(path: string): boolean {
    const isOpen = (this._notebooks.get(path)?.busy ?? 0) > 0;
    return isOpen || this._waits.has(each => each === path);
  }

  /** Use a notebook, which stays open until `run` ends. */
  use<T>(
    path: string,
    run: (panel: NotebookPanel) => Promise<T>,
    kernel?: { name: string }
  ): Promise<T> {
    return this._waits.do(path, async signal => {
      const entry = await this._acquire(path, kernel, signal);
      try {
        const panel = await entry.panel;
        signal.throwIfAborted();
        return await run(panel);
      } finally {
        this._release(entry);
      }
    });
  }

  /** Refuse the work that waits for the notebook, and shut its kernel down. */
  async stop(
    path: string,
    message: string,
    stopCode: (panel: NotebookPanel) => void
  ): Promise<void> {
    void this._waits.stop(each => each === path, new Error(message));
    this._changed.emit();
    const panel = await this._notebooks.get(path)?.panel;
    if (panel) {
      stopCode(panel);
      await this.close(path);
    }
  }

  /** Keep a notebook open until its code ends, and then save it. */
  async keepUntil(path: string, ended: Promise<unknown>): Promise<void> {
    const entry = this._notebooks.get(path);
    if (!entry) {
      return;
    }
    entry.busy += 1;
    try {
      await ended.catch(() => undefined);
      await saveDocument((await entry.panel).context);
      this._saved.emit(path);
    } finally {
      this._release(entry);
    }
  }

  /** The kernel stays for a person who opens the notebook of a finished task. */
  finish(path: string): void {
    const entry = this._notebooks.get(path);
    if (entry) {
      entry.isFinished = true;
    }
  }

  async close(path: string): Promise<void> {
    const entry = this._notebooks.get(path);
    await this.settled(path);
    if (entry && this._notebooks.get(path) === entry) {
      await (entry.closing ??= this._close(path, entry));
    }
  }

  private async _acquire(
    path: string,
    kernel: { name: string } | undefined,
    signal: AbortSignal
  ): Promise<IOpenNotebook> {
    const deadline = performance.now() + KERNEL_TIMEOUT;
    for (;;) {
      signal.throwIfAborted();
      const known = this._notebooks.get(path);
      if (known && !known.closing) {
        known.busy += 1;
        known.isFinished = false;
        return known;
      }
      if (!known && this._notebooks.size < this._options.limit()) {
        const panel = this._load(path, kernel);
        const entry = { panel, busy: 1, idleSince: 0, isFinished: false };
        entry.panel.catch(() => this._notebooks.delete(path));
        this._notebooks.set(path, entry);
        return entry;
      }
      if (performance.now() > deadline) {
        throw new Error(
          'The notebooks of other tasks use all the kernels now. Call again in a moment.'
        );
      }
      this._closeForAnotherTask();
      await this._nextChange();
    }
  }

  private _release(entry: IOpenNotebook): void {
    entry.busy -= 1;
    entry.idleSince = performance.now();
    this._changed.emit();
  }

  /** One at a time. Finished tasks go first, and then those without work for longest. */
  private _closeForAnotherTask(): void {
    const all = [...this._notebooks];
    if (all.some(([, { closing }]) => closing)) {
      return;
    }
    const [idle] = all
      .filter(([, { busy }]) => busy === 0)
      .sort(
        ([, a], [, b]) =>
          Number(b.isFinished) - Number(a.isFinished) ||
          a.idleSince - b.idleSince
      );
    if (idle) {
      void this.close(idle[0]);
    }
  }

  /** Settles when a notebook ends its work or closes, or after a while. */
  private _nextChange(): Promise<void> {
    return new Promise(resolve => {
      const done = (): void => {
        clearTimeout(timer);
        this._changed.disconnect(done);
        resolve();
      };
      const timer = setTimeout(done, 1000);
      this._changed.connect(done);
    });
  }

  private async _load(
    path: string,
    kernel?: { name: string }
  ): Promise<NotebookPanel> {
    const { registry, manager, rendermime, contentFactory, mimeTypeService } =
      this._options;
    // With jupyter-collaboration, this is the document that the tabs share.
    const contentProviderId =
      registry.getWidgetFactory('Notebook')?.contentProviderId;
    const context = new Context({
      manager,
      factory: registry.getModelFactory(
        'notebook'
      ) as DocumentRegistry.IModelFactory<INotebookModel>,
      path,
      kernelPreference: { shouldStart: true, canStart: true, ...kernel },
      contentProviderId
    });
    const factory = new NotebookWidgetFactory({
      name: 'Notebook of a task',
      fileTypes: ['notebook'],
      modelName: 'notebook',
      preferKernel: true,
      canStartKernel: true,
      rendermime,
      contentFactory,
      mimeTypeService
    });
    const panel = factory.createNew(context);
    factory.dispose();
    try {
      // `ready` never settles when JupyterLab cannot read the file.
      await Promise.race([context.ready, context.initialize(false)]);
    } catch {
      panel.dispose();
      context.dispose();
      throw new StuckError(
        `JupyterLab cannot read ${path}. Ask the person to repair or to delete the file.`
      );
    }
    this._closeWhenIdle(path);
    return panel;
  }

  /** Free the memory of the kernels after the last task. */
  private _closeWhenIdle(path: string): void {
    const timer = setInterval(() => {
      const entry = this._notebooks.get(path);
      if (!entry) {
        clearInterval(timer);
      } else if (
        entry.busy === 0 &&
        performance.now() - entry.idleSince > IDLE_TIMEOUT
      ) {
        void this.close(path);
      }
    }, IDLE_TIMEOUT / 4);
  }

  private async _close(path: string, entry: IOpenNotebook): Promise<void> {
    try {
      const panel = await entry.panel;
      const { context, sessionContext } = panel;
      if (context.model.dirty) {
        await saveDocument(context);
        this._saved.emit(path);
      }
      const kernel = sessionContext.session?.kernel?.id;
      if (!this._options.isInTab(path) && !(await this._isShared(kernel))) {
        await sessionContext.shutdown();
      }
      panel.dispose();
      context.dispose();
    } finally {
      this._notebooks.delete(path);
      this._changed.emit();
    }
  }

  /** Whether another page, such as one with the notebook, uses the kernel. */
  private async _isShared(id: string | undefined): Promise<boolean> {
    const { kernels } = this._options.manager;
    await kernels.refreshRunning();
    const model = [...kernels.running()].find(each => each.id === id);
    return (model?.connections ?? 0) > 1;
  }

  private _changed = new Signal<this, void>(this);
  private _notebooks = new Map<string, IOpenNotebook>();
  private _saved = new Signal<this, string>(this);
  /** By the path of the notebook. */
  private _waits = new StoppableWork();
}

export namespace BackgroundNotebooks {
  export interface IOptions {
    registry: DocumentRegistry;
    manager: ServiceManager.IManager;
    rendermime: IRenderMimeRegistry;
    contentFactory: NotebookPanel.IContentFactory;
    mimeTypeService: IEditorMimeTypeService;
    /** How many notebooks can have a kernel at the same time. */
    limit: () => number;
    isInTab: (path: string) => boolean;
  }
}
