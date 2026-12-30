import type { IEditorMimeTypeService } from '@jupyterlab/codeeditor';
import type { DocumentRegistry } from '@jupyterlab/docregistry';
import { Context } from '@jupyterlab/docregistry';
import type { INotebookModel, NotebookPanel } from '@jupyterlab/notebook';
import { NotebookWidgetFactory } from '@jupyterlab/notebook';
import type { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import type { Kernel, ServiceManager } from '@jupyterlab/services';
import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import { saveDocument } from './saving';
import { StoppableWork } from './stoppable';
import { StuckError } from './stuck';

const KERNEL_TIMEOUT = 40_000;

/**
 * In milliseconds. A notebook closes after this time without work, because
 * another page can change its file. Its kernel goes on.
 */
const OPEN_TIMEOUT = 60_000;

const CHECK_INTERVAL = 15_000;

/** The sessions of the kernels that this page has to shut down, by the path of the notebook. */
const STORAGE_KEY = 'whybook-groundwork:kernels';

interface IBackgroundNotebook {
  /** Missing while only the kernel of the notebook runs. */
  panel?: Promise<NotebookPanel>;
  /** The ID of the session that keeps the kernel. */
  session?: string;
  /** Groundwork started the kernel, and the person has not opened the notebook. */
  isOwn: boolean;
  busy: number;
  idleSince: number;
  /** Its kernel stays only until another task needs one. */
  isFinished: boolean;
  closing?: Promise<void>;
}

/** A page that another page opened starts with a copy of its storage, which is not for it. */
function sessionsBeforeReload(): [path: string, session: string][] {
  const [navigation] = performance.getEntriesByType('navigation');
  if ((navigation as PerformanceNavigationTiming)?.type !== 'reload') {
    return [];
  }
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]');
  } catch {
    // A browser can block its storage.
    return [];
  }
}

/** Runs notebooks without a tab, a few of them at the same time. */
export class BackgroundNotebooks {
  constructor(private _options: BackgroundNotebooks.IOptions) {
    sessionsBeforeReload().forEach(each => this._add(...each));
    this._changed.connect(this._storeSessions, this);
  }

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
      const entry = await this._acquire(path, signal);
      try {
        const panel = await (entry.panel ??= this._open(path, entry, kernel));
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
    }
    await this.close(path);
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
      const panel = await entry.panel;
      if (panel) {
        await saveDocument(panel.context);
        this._saved.emit(path);
      }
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

  /** The person opens the notebook, so JupyterLab decides about its kernel from now on. */
  async handOver(path: string): Promise<void> {
    const entry = this._notebooks.get(path);
    if (entry) {
      entry.isOwn = false;
      await this.close(path);
    }
  }

  /** Close a notebook, and shut its kernel down unless someone else uses it. */
  async close(path: string): Promise<void> {
    const entry = this._notebooks.get(path);
    await this.settled(path);
    if (entry && this._notebooks.get(path) === entry) {
      await (entry.closing ??= this._close(path, entry));
    }
  }

  private async _acquire(
    path: string,
    signal: AbortSignal
  ): Promise<IBackgroundNotebook> {
    const deadline = performance.now() + KERNEL_TIMEOUT;
    for (;;) {
      signal.throwIfAborted();
      let entry = this._notebooks.get(path);
      if (!entry && this._notebooks.size < this._options.limit()) {
        entry = this._add(path);
      }
      if (entry && !entry.closing) {
        entry.busy += 1;
        entry.isFinished = false;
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

  private _add(path: string, session?: string): IBackgroundNotebook {
    const entry = {
      session,
      isOwn: true,
      busy: 0,
      idleSince: performance.now(),
      isFinished: false
    };
    this._notebooks.set(path, entry);
    this._closeWhenIdle(path, entry);
    return entry;
  }

  private _storeSessions(): void {
    const sessions = [...this._notebooks]
      .filter(([, { isOwn, session }]) => isOwn && session)
      .map(([path, { session }]) => [path, session]);
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    } catch {
      // A browser can block its storage.
    }
  }

  private _release(entry: IBackgroundNotebook): void {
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

  private async _open(
    path: string,
    entry: IBackgroundNotebook,
    kernel?: { name: string }
  ): Promise<NotebookPanel> {
    try {
      const { sessions } = this._options.manager;
      await sessions.refreshRunning();
      const running = [...sessions.running()].find(each => each.path === path);
      if (running && running.id !== entry.session) {
        entry.isOwn = false;
      }
      const panel = await this._load(path, kernel);
      const { sessionContext } = panel;
      entry.session = sessionContext.session?.id ?? entry.session;
      sessionContext.sessionChanged.connect((_, { newValue }) => {
        // When the notebook closes, the session goes on.
        if (!sessionContext.isDisposed) {
          entry.session = newValue?.id;
          this._changed.emit();
        }
      });
      return panel;
    } catch (reason) {
      entry.panel = undefined;
      if (!entry.session) {
        this._notebooks.delete(path);
      }
      throw reason;
    }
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
    return panel;
  }

  private _closeWhenIdle(path: string, entry: IBackgroundNotebook): void {
    const timer = setInterval(() => {
      if (this._notebooks.get(path) !== entry) {
        clearInterval(timer);
      } else {
        void this._closeIfIdle(path, entry);
      }
    }, CHECK_INTERVAL);
  }

  private async _closeIfIdle(
    path: string,
    entry: IBackgroundNotebook
  ): Promise<void> {
    if (entry.busy > 0 || performance.now() - entry.idleSince < OPEN_TIMEOUT) {
      return;
    }
    if (entry.session && entry.isOwn && !(await this._isTimeOver(entry))) {
      await this._closePanel(path, entry);
    } else if (entry.busy === 0) {
      await this.close(path);
    }
  }

  /** Whether the kernel had no work for longer than the setting allows. */
  private async _isTimeOver(entry: IBackgroundNotebook): Promise<boolean> {
    const limit = this._options.kernelMinutes() * 60_000;
    if (limit === 0 || performance.now() - entry.idleSince < limit) {
      return false;
    }
    // Another page can use the kernel too.
    const used = (await this._kernelOf(entry))?.last_activity;
    return !used || Date.now() - Date.parse(used) >= limit;
  }

  /** Closes the notebook, while its kernel goes on. */
  private async _closePanel(
    path: string,
    entry: IBackgroundNotebook
  ): Promise<void> {
    const panel = await entry.panel;
    if (panel?.context.model.dirty) {
      await saveDocument(panel.context);
      this._saved.emit(path);
    }
    if (panel && !panel.isDisposed && entry.busy === 0) {
      entry.panel = undefined;
      panel.dispose();
      panel.context.dispose();
    }
  }

  private async _close(
    path: string,
    entry: IBackgroundNotebook
  ): Promise<void> {
    try {
      const panel = await entry.panel;
      const kernel = await this._kernelOf(entry);
      // The notebook has a connection of its own.
      const isShared = (kernel?.connections ?? 0) > (panel ? 1 : 0);
      if (entry.isOwn && !isShared) {
        if (panel) {
          // Also shuts down a kernel that is still starting.
          await panel.sessionContext.shutdown();
        } else if (kernel) {
          await this._options.manager.sessions.shutdown(entry.session!);
        }
      }
      await this._closePanel(path, entry);
    } finally {
      this._notebooks.delete(path);
      this._changed.emit();
    }
  }

  /** The kernel as the server has it now. */
  private async _kernelOf(
    entry: IBackgroundNotebook
  ): Promise<Kernel.IModel | undefined> {
    const { kernels, sessions } = this._options.manager;
    await Promise.all([kernels.refreshRunning(), sessions.refreshRunning()]);
    const session = [...sessions.running()].find(
      ({ id }) => id === entry.session
    );
    // The list of sessions does not follow the connections of a kernel.
    return [...kernels.running()].find(({ id }) => id === session?.kernel?.id);
  }

  private _changed = new Signal<this, void>(this);
  private _notebooks = new Map<string, IBackgroundNotebook>();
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
    /** How long a kernel stays without work. With 0, there is no limit. */
    kernelMinutes: () => number;
  }
}
