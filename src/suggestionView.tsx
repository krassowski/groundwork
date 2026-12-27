import type { unifiedMergeView } from '@codemirror/merge';
import { EditorView } from '@codemirror/view';
import type { Cell } from '@jupyterlab/cells';
import { CodeEditor } from '@jupyterlab/codeeditor';
import type {
  IEditorLanguage,
  IEditorLanguageRegistry
} from '@jupyterlab/codemirror';
import type { NotebookPanel } from '@jupyterlab/notebook';
import type { TranslationBundle } from '@jupyterlab/translation';
import type { IDisposable } from '@lumino/disposable';
import * as React from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import { LinkButton } from './controls';
import { shownCode } from './format';
import { acceptSuggestion, rejectSuggestion, suggestionOf } from './suggest';

const SUGGESTED_CLASS = 'groundwork-suggested';

interface IChangeProps {
  before: string;
  after: string;
  /** Returns what takes the change off the page. */
  draw: (host: HTMLElement, before: string, after: string) => () => void;
}

/** Keeps the drawn change until one of its codes changes. */
function Change({ before, after, draw }: IChangeProps): React.ReactElement {
  const host = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(
    () => draw(host.current!, before, after),
    [before, after]
  );
  return <div ref={host} />;
}

/** Shows a suggested change in place of the code of a cell. */
export class SuggestionView implements IDisposable {
  constructor(
    private _cell: Cell,
    private _panel: NotebookPanel,
    languages: IEditorLanguageRegistry,
    private _run: (panel: NotebookPanel, index: number) => void,
    private _trans: TranslationBundle
  ) {
    this._host.className = 'groundwork-suggestion';
    this._root = createRoot(this._host);
    // The person has to see the code that would change.
    _cell.inputHidden = false;
    _cell.node.addEventListener('focusout', this._onFocusOut);
    void Promise.all([
      import('@codemirror/merge'),
      // Without its language, the change is shown without colors.
      languages.getLanguage(_cell.model.mimeType).catch(() => null),
      // JupyterLab creates the input of a cell when the cell comes into view.
      _cell.ready
    ]).then(([library, language]) => {
      this._mergeView = library.unifiedMergeView;
      this._language = language;
      // The editor stays while the person types in it.
      this._isOpen = !this._isTypedIn(document.activeElement);
      this.update();
    });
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
    if (this._isDisposed || !this._mergeView) {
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
        <Change
          before={shownCode(cell.getSource())}
          after={shownCode(suggestion.code)}
          draw={this._drawChange}
        />
        {hasOutput && (
          <div className="groundwork-note">
            {trans.__('The output below is from the code before the change.')}
          </div>
        )}
      </>
    );
  }

  /**
   * Shows both codes in an editor that nobody can type in. jupyterlab-diff can
   * replace this once it can show a diff in any editor:
   * https://github.com/jupyter-ai-contrib/jupyterlab-diff/pull/96
   */
  private _drawChange: IChangeProps['draw'] = (host, original, code) => {
    const { mimeType } = this._cell.model;
    const { contentFactory, editorConfig } = this._panel.content;
    const model = new CodeEditor.Model({ mimeType });
    model.sharedModel.setSource(code);
    const editor = contentFactory.editorFactory({
      host,
      model,
      config: {
        ...editorConfig.code,
        // Tab would insert a tab, even in a read-only editor.
        keymap: [],
        lineWrap: true,
        readOnly: true
      }
    });
    editor.injectExtension([
      EditorView.editable.of(false),
      EditorView.contentAttributes.of({
        'aria-label': this._trans.__('Suggested change')
      }),
      // JupyterLab adds the language later, too late to color removed lines.
      this._language?.support ?? [],
      this._mergeView!({ original, gutter: false, mergeControls: false })
    ]);
    // The code of the cell stays on the page when the change cannot be drawn.
    this._cell.addClass(SUGGESTED_CLASS);
    return () => {
      editor.dispose();
      model.dispose();
      this._cell.removeClass(SUGGESTED_CLASS);
    };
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
  private _isOpen = false;
  private _language: IEditorLanguage | null = null;
  private _mergeView?: typeof unifiedMergeView;
  private _root: Root;
}
