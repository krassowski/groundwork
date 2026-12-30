import type { NotebookPanel } from '@jupyterlab/notebook';
import type { ITableOfContentsTracker, TableOfContents } from '@jupyterlab/toc';
import type { Signal } from '@lumino/signaling';

const ATTRIBUTE = 'data-groundwork';

/** One try each second. */
const MAX_TRIES = 10;

/** `stuck`: an agent cannot go on. `look`: the question waits for the person. */
export type HeadingMark = 'look' | 'stuck';

type Heading = TableOfContents.IHeading & {
  cellRef?: { model?: { id: string } };
};
type Model = TableOfContents.IModel<TableOfContents.IHeading>;

/** Puts a dot next to the questions that wait for the person. */
export class TableOfContentsMarks {
  constructor(private _tracker: ITableOfContentsTracker) {}

  /** Marks the cells with these IDs, and removes the other marks. */
  mark(panel: NotebookPanel, marks: Map<string, HeadingMark>): void {
    this._marks.set(panel, marks);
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
    const marks = this._marks.get(panel) ?? new Map();
    let hasChanged = false;
    for (const heading of model.headings as Heading[]) {
      const mark = marks.get(heading.cellRef?.model?.id ?? '');
      const { [ATTRIBUTE]: before, ...rest } = heading.dataset ?? {};
      if (mark !== before) {
        heading.dataset = mark ? { ...rest, [ATTRIBUTE]: mark } : rest;
        hasChanged = true;
      }
    }
    if (hasChanged) {
      (model.stateChanged as Signal<Model, void>).emit();
    }
  }

  private _connected = new WeakSet<Model>();
  private _marks = new WeakMap<NotebookPanel, Map<string, HeadingMark>>();
}
