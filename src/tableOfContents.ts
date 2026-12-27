import type { NotebookPanel } from '@jupyterlab/notebook';
import type { ITableOfContentsTracker, TableOfContents } from '@jupyterlab/toc';
import type { Signal } from '@lumino/signaling';

const ATTRIBUTE = 'data-groundwork';

/** One try each second. */
const MAX_TRIES = 10;

type Heading = TableOfContents.IHeading & {
  cellRef?: { model?: { id: string } };
};
type Model = TableOfContents.IModel<TableOfContents.IHeading>;

/** Puts a dot next to the questions that wait for the person. */
export class TableOfContentsMarks {
  constructor(private _tracker: ITableOfContentsTracker) {}

  /** Marks these cells, and removes the other marks. */
  mark(panel: NotebookPanel, cells: Set<string>): void {
    this._marked.set(panel, cells);
    this._connect(panel, MAX_TRIES);
  }

  private _connect(panel: NotebookPanel, tries: number): void {
    const model = this._tracker.get(panel);
    if (!model) {
      // JupyterLab lists the headings some time after it opens a notebook.
      if (tries > 0 && !panel.isDisposed) {
        setTimeout(() => this._connect(panel, tries - 1), 1000);
      }
      return;
    }
    if (!this._connected.has(model)) {
      this._connected.add(model);
      // JupyterLab creates new headings after the cells change.
      model.headingsChanged.connect(() => this._apply(panel, model));
    }
    this._apply(panel, model);
  }

  private _apply(panel: NotebookPanel, model: Model): void {
    const cells = this._marked.get(panel) ?? new Set();
    let hasChanged = false;
    for (const heading of model.headings as Heading[]) {
      const isMarked = cells.has(heading.cellRef?.model?.id ?? '');
      const { [ATTRIBUTE]: before, ...rest } = heading.dataset ?? {};
      if (isMarked !== (before !== undefined)) {
        heading.dataset = isMarked ? { ...rest, [ATTRIBUTE]: 'look' } : rest;
        hasChanged = true;
      }
    }
    if (hasChanged) {
      (model.stateChanged as Signal<Model, void>).emit();
    }
  }

  private _connected = new WeakSet<Model>();
  private _marked = new WeakMap<NotebookPanel, Set<string>>();
}
