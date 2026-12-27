import './silenceYjsWarning';

import { EditorView } from '@codemirror/view';
import type { YNotebook } from '@jupyter/ydoc';
import {
  CodeMirrorEditorFactory,
  EditorExtensionRegistry,
  EditorLanguageRegistry,
  jupyterTheme
} from '@jupyterlab/codemirror';
import { nullTranslator } from '@jupyterlab/translation';
import { Widget } from '@lumino/widgets';
import { act } from 'react';

import { suggest } from '../suggest';
import { SuggestionView } from '../suggestionView';
import { FakePanel } from './fakes';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const languages = new EditorLanguageRegistry();
EditorLanguageRegistry.getDefaultLanguages().forEach(each =>
  languages.addLanguage(each)
);
const extensions = new EditorExtensionRegistry();
EditorExtensionRegistry.getDefaultExtensions().forEach(each =>
  extensions.addExtension(each)
);
extensions.addExtension({
  name: 'theme',
  factory: () => EditorExtensionRegistry.createImmutableExtension(jupyterTheme)
});
const factory = new CodeMirrorEditorFactory({ languages, extensions });

/** More lines than the library leaves out on request. */
const STAY = Array.from({ length: 12 }, (_, i) => `home_${i} = ${i}`);

describe('SuggestionView', () => {
  let cell: Widget;
  let notebook: YNotebook;
  let view: SuggestionView;

  const texts = (selector: string): string[] =>
    [...cell.node.querySelectorAll(selector)].map(each => each.textContent!);

  /** Lets the library and the language load. */
  const load = (): Promise<void> =>
    act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

  const show = (known = languages): void => {
    const content = {
      model: { sharedModel: notebook },
      contentFactory: { editorFactory: factory.newInlineEditor },
      editorConfig: { code: { lineWrap: false } }
    };
    view = new SuggestionView(
      cell as any,
      { content } as any,
      known,
      () => undefined,
      nullTranslator.load('whybook_groundwork')
    );
  };

  beforeEach(() => {
    notebook = new FakePanel().notebook;
    notebook.insertCell(0, {
      cell_type: 'code',
      source: [...STAY, 'price = 0.27'].join('\n')
    });
    const [sharedModel] = notebook.cells;
    suggest(notebook, sharedModel.id, {
      by: 'Codex',
      why: 'The tariff of 2025',
      code: [...STAY, 'price = 0.31'].join('\n')
    });
    cell = Object.assign(new Widget(), {
      model: { mimeType: 'text/x-python', sharedModel },
      ready: Promise.resolve()
    });
    cell.node.innerHTML =
      '<div class="jp-InputArea">' +
      '<div class="jp-InputArea-editor"><input></div></div>';
    document.body.append(cell.node);
  });

  afterEach(() => {
    act(() => view.dispose());
    cell.node.remove();
  });

  it('leaves the editor when the person starts to type while it loads', async () => {
    show();
    cell.node.querySelector('input')!.focus();
    await load();
    expect(cell.hasClass('groundwork-suggested')).toBe(false);
  });

  it('marks the lines when the language of the cell does not load', async () => {
    const getLanguage = async (): Promise<never> => {
      throw new Error('No language');
    };
    show({ getLanguage } as any);
    await load();
    expect(texts('.cm-changedLine')).toEqual(['price = 0.31']);
  });

  describe('once it has loaded', () => {
    beforeEach(async () => {
      show();
      await load();
    });

    it('marks the lines that the change removes and adds', () => {
      expect([texts('.cm-deletedLine'), texts('.cm-changedLine')]).toEqual([
        ['price = 0.27'],
        ['price = 0.31']
      ]);
    });

    it('shows all lines that stay', () => {
      expect(texts('.cm-line')).toEqual([...STAY, 'price = 0.31']);
    });

    it('colors the removed lines as code', () => {
      expect(texts('.cm-deletedLine span')).toContain('=');
    });

    it('has no field to type in', () => {
      const code = cell.node.querySelector('.cm-content');
      expect(code!.getAttribute('contenteditable')).toBe('false');
    });

    it('leaves Tab to the page', () => {
      const code = cell.node.querySelector<HTMLElement>('.cm-content')!;
      // The cursor is after some text, as when the person clicks on it.
      EditorView.findFromDOM(code)!.dispatch({ selection: { anchor: 3 } });
      const init = { key: 'Tab', bubbles: true, cancelable: true };
      expect(code.dispatchEvent(new KeyboardEvent('keydown', init))).toBe(true);
    });

    it('wraps long lines even when the cells do not', () => {
      expect(cell.node.querySelector('.cm-lineWrapping')).not.toBeNull();
    });

    it('compares with the code that the cell has now', async () => {
      notebook.cells[0].setSource([...STAY, 'price = 0.29'].join('\n'));
      await act(async () => view.update());
      expect(texts('.cm-deletedLine')).toEqual(['price = 0.29']);
    });

    it('gives the cell its own editor back when it goes', () => {
      act(() => view.dispose());
      expect(cell.hasClass('groundwork-suggested')).toBe(false);
    });
  });
});
