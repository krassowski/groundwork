import type { JupyterFrontEnd } from '@jupyterlab/application';
import type { IDocumentManager } from '@jupyterlab/docmanager';
import type { DocumentRegistry } from '@jupyterlab/docregistry';
import type { INotebookTracker } from '@jupyterlab/notebook';
import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

/** The notebook tracker does not list the view of Whybook. */
export class CurrentNotebook {
  constructor(
    private _shell: Pick<
      JupyterFrontEnd.IShell,
      'currentWidget' | 'currentChanged'
    >,
    private _documents: Pick<IDocumentManager, 'contextForWidget' | 'registry'>,
    private _tracker: Pick<INotebookTracker, 'currentWidget'>
  ) {
    _shell.currentChanged?.connect(this._update, this);
    this._update();
  }

  get changed(): ISignal<this, void> {
    return this._changed;
  }

  get path(): string | null {
    const context =
      this._context && !this._context.isDisposed
        ? this._context
        : this._tracker.currentWidget?.context;
    return context?.localPath ?? null;
  }

  private _update(): void {
    const widget = this._shell.currentWidget;
    const context = widget && this._documents.contextForWidget(widget);
    if (context && this._isNotebook(context)) {
      this._context = context;
      this._changed.emit();
    }
  }

  private _isNotebook({ path }: DocumentRegistry.Context): boolean {
    return this._documents.registry
      .getFileTypesForPath(path)
      .some(type => type.contentType === 'notebook');
  }

  private _changed = new Signal<this, void>(this);
  private _context: DocumentRegistry.Context | null = null;
}
