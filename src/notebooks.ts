import type { ISharedNotebook } from '@jupyter/ydoc';
import type { IDocumentManager } from '@jupyterlab/docmanager';
import type { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';

import type { BackgroundNotebooks } from './background';
import type { CurrentNotebook } from './current';

export class Notebooks {
  constructor(private _options: Notebooks.IOptions) {}

  inTab(path: string): NotebookPanel | undefined {
    return this._options.tracker.find(each => each.context.localPath === path);
  }

  async open(path: string, kernel?: { name: string }): Promise<NotebookPanel> {
    const panel =
      this.inTab(path) ??
      this._options.documents.openOrReveal(path, 'Notebook', kernel, {
        activate: false
      });
    if (!panel) {
      throw new Error(`The file ${path} does not open as a notebook.`);
    }
    await panel.context.ready;
    return panel as NotebookPanel;
  }

  /** Without a path, the notebook that the person looks at. */
  async openOrCurrent(
    named: string | undefined,
    kernel?: { name: string }
  ): Promise<NotebookPanel> {
    const path = named ?? this._options.current.path;
    if (!path) {
      throw new Error('No notebook is open in JupyterLab.');
    }
    if (this.isElsewhere(path)) {
      throw new Error(
        `No page shows ${path}. Ask the person to open it, and call again.`
      );
    }
    return this.open(path, kernel);
  }

  /** Reads a closed notebook from its file, without a tab or a kernel. */
  async read(
    named: string | undefined
  ): Promise<{ notebook: ISharedNotebook; path: string }> {
    const path =
      named ?? (await this.openOrCurrent(undefined)).context.localPath;
    const panel = this.inTab(path);
    // After a reload of the page, the notebook is empty at first.
    await panel?.context.ready;
    const notebook =
      panel?.content.model?.sharedModel ?? (await this._options.readFile(path));
    return { notebook, path };
  }

  /** Uses the notebook without a tab when the page cannot open one. */
  async use<T>(
    path: string | undefined,
    run: (panel: NotebookPanel) => T | Promise<T>,
    kernel?: { name: string }
  ): Promise<T> {
    if (path && this.isElsewhere(path)) {
      const background = await this._options.background();
      return background.use(path, async panel => run(panel), kernel);
    }
    return run(await this.openOrCurrent(path, kernel));
  }

  /** Jupyter Notebook opens each document in its own page. */
  isElsewhere(path: string): boolean {
    return !this._options.hasTabs && this.inTab(path) === undefined;
  }
}

export namespace Notebooks {
  export interface IOptions {
    tracker: Pick<INotebookTracker, 'find'>;
    documents: Pick<IDocumentManager, 'openOrReveal'>;
    current: Pick<CurrentNotebook, 'path'>;
    hasTabs: boolean;
    background: () => Promise<Pick<BackgroundNotebooks, 'use'>>;
    readFile: (path: string) => Promise<ISharedNotebook>;
  }
}
