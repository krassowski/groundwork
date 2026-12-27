import './silenceYjsWarning';

import { YNotebook } from '@jupyter/ydoc';

import {
  acceptSuggestion,
  diffLines,
  hasSuggestion,
  rejectSuggestion,
  suggest,
  suggestionOf
} from '../suggest';

const CHANGE = { by: 'Codex', why: 'Outliers', code: 'x = load()\nmedian(x)' };

describe('suggest', () => {
  let notebook: YNotebook;

  beforeEach(() => {
    notebook = new YNotebook();
    notebook.insertCell(0, {
      cell_type: 'code',
      source: 'x = load()\nmean(x)'
    });
    notebook.clearUndoHistory();
    suggest(notebook, notebook.cells[0].id, CHANGE);
  });

  it('leaves the code as it is', () => {
    expect(notebook.cells[0].getSource()).toBe('x = load()\nmean(x)');
  });

  it('restores the old code after one undo', () => {
    acceptSuggestion(notebook, notebook.cells[0]);
    const taken = notebook.cells[0].getSource();
    notebook.undo();
    expect([taken, notebook.cells[0].getSource()]).toEqual([
      CHANGE.code,
      'x = load()\nmean(x)'
    ]);
  });

  it('stays after the person rejects it, for the agent to read', () => {
    rejectSuggestion(notebook, notebook.cells[0]);
    expect(hasSuggestion(notebook.cells[0])).toBe(false);
    expect(suggestionOf(notebook.cells[0])!.rejected).toBe(true);
  });

  it.each([
    ['a code that is no text', { ...CHANGE, code: 5 }],
    ['no code', { by: 'Codex', why: 'Outliers' }],
    ['a reason that is no text', { ...CHANGE, why: {} }],
    ['no agent', { ...CHANGE, by: undefined }]
  ])('leaves out a suggestion of a file with %s', (_, suggestion) => {
    notebook.cells[0].setMetadata('groundwork:suggestion', suggestion as any);
    expect(hasSuggestion(notebook.cells[0])).toBe(false);
  });

  it('does not replace the change that another agent suggests', () => {
    const { id } = notebook.cells[0];
    expect(() => suggest(notebook, id, { ...CHANGE, by: 'Pi' })).toThrow(
      'Codex already suggests a change'
    );
  });

  it('names the code cells when the ID is wrong', () => {
    expect(() => suggest(notebook, 'none', CHANGE)).toThrow(
      notebook.cells[0].id
    );
  });
});

describe('diffLines', () => {
  it('keeps the lines that both codes have', () => {
    const lines = diffLines('a\nb\nc', 'a\nB\nc\nd');
    expect(lines.map(({ kind, text }) => `${kind} ${text}`)).toEqual([
      'same a',
      'old b',
      'new B',
      'same c',
      'new d'
    ]);
  });
});
