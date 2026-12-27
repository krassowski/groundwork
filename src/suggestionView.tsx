import type { Cell } from '@jupyterlab/cells';
import type { NotebookPanel } from '@jupyterlab/notebook';
import type { TranslationBundle } from '@jupyterlab/translation';
import type { IDisposable } from '@lumino/disposable';
import * as React from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import { LinkButton } from './controls';
import { shownCode } from './format';
import {
  acceptSuggestion,
  diffLines,
  rejectSuggestion,
  suggestionOf
} from './suggest';

const SUGGESTED_CLASS = 'groundwork-suggested';
const SIGNS = { same: ' ', old: '-', new: '+' };

/** Shows a suggested change in place of the code of a cell. */
export class SuggestionView implements IDisposable {
  constructor(
    private _cell: Cell,
    private _panel: NotebookPanel,
    private _run: (panel: NotebookPanel, index: number) => void,
    private _trans: TranslationBundle
  ) {
    this._host.className = 'groundwork-suggestion';
    this._root = createRoot(this._host);
    // The person has to see the code that would change.
    _cell.inputHidden = false;
    // The editor stays while the person types in it.
    this._isOpen = !this._isTypedIn(document.activeElement);
    _cell.node.addEventListener('focusout', this._onFocusOut);
    // JupyterLab creates the input of a cell when the cell comes into view.
    void _cell.ready.then(() => this.update());
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  dispose(): void {
    if (!this._isDisposed) {
      this._isDisposed = true;
      this._cell.node.removeEventListener('focusout', this._onFocusOut);
      this._root.unmount();
      this._host.remove();
    }
  }

  update(): void {
    if (this._isDisposed) {
      return;
    }
    const cell = this._cell.model.sharedModel;
    const suggestion = suggestionOf(cell);
    const area = this._cell.node.querySelector('.jp-InputArea');
    if (area && this._host.parentElement !== area) {
      area.append(this._host);
    }
    if (!suggestion) {
      return;
    }
    const trans = this._trans;
    if (!this._isOpen) {
      this._root.render(
        <span className="groundwork-note">
          {trans.__('%1 suggests a change to this cell.', suggestion.by)}{' '}
          <LinkButton onClick={this._open}>{trans.__('Show')}</LinkButton>
        </span>
      );
      return;
    }
    const notebook = this._panel.content.model!.sharedModel;
    const hasOutput =
      cell.cell_type === 'code' &&
      this._cell.node.querySelector('.jp-OutputArea-output') !== null;
    this._root.render(
      <>
        <div className="groundwork-suggestion-head">
          <span>
            <strong>{trans.__('%1 suggests a change', suggestion.by)}</strong>
            {suggestion.why && `: ${suggestion.why}`}
          </span>
          <span className="groundwork-buttons">
            <button
              type="button"
              className="jp-mod-styled jp-mod-accept"
              onClick={() => {
                acceptSuggestion(notebook, cell);
                this._run(this._panel, notebook.cells.indexOf(cell));
              }}
              data-lm-suppress-shortcuts="true"
            >
              {trans.__('Accept and run')}
            </button>
            <button
              type="button"
              className="jp-mod-styled jp-mod-minimal"
              onClick={() => rejectSuggestion(notebook, cell)}
              data-lm-suppress-shortcuts="true"
            >
              {trans.__('Reject')}
            </button>
          </span>
        </div>
        <pre ref={this._onChangeDrawn}>
          {diffLines(
            shownCode(cell.getSource()),
            shownCode(suggestion.code)
          ).map(({ kind, text }, i) => (
            <span key={i} data-kind={kind}>
              {`${SIGNS[kind]} ${text}\n`}
            </span>
          ))}
        </pre>
        {hasOutput && (
          <div className="groundwork-note">
            {trans.__('The output below is from the code before the change.')}
          </div>
        )}
      </>
    );
  }

  /** The editor stays on the page when the change cannot be drawn. */
  private _onChangeDrawn = (change: HTMLElement | null): void => {
    if (!this._cell.isDisposed) {
      this._cell.toggleClass(SUGGESTED_CLASS, change !== null);
    }
  };

  private _open = (): void => {
    this._isOpen = true;
    this.update();
  };

  private _onFocusOut = (event: FocusEvent): void => {
    if (!this._isTypedIn(event.relatedTarget as Element | null)) {
      this._open();
    }
  };

  private _isTypedIn(element: Element | null): boolean {
    const editor = this._cell.node.querySelector('.jp-InputArea-editor');
    return Boolean(editor?.contains(element) || this._host.contains(element));
  }

  private _host = document.createElement('div');
  private _isDisposed = false;
  private _isOpen: boolean;
  private _root: Root;
}
