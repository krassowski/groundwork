import type { ISharedCell, ISharedNotebook } from '@jupyter/ydoc';
import type { PartialJSONValue } from '@lumino/coreutils';

import { oneLine } from './format';

const SUGGESTION_KEY = 'groundwork:suggestion';

export interface ISuggestion {
  by: string;
  why: string;
  code: string;
  /** Kept after the person rejects it, so that the agent can read it. */
  rejected?: boolean;
}

/** Leaves out what a damaged file has. */
export function suggestionOf(cell: ISharedCell): ISuggestion | undefined {
  const found = cell.getMetadata(SUGGESTION_KEY) as unknown as
    ISuggestion | undefined;
  const texts = [found?.by, found?.why, found?.code];
  return texts.every(each => typeof each === 'string') ? found : undefined;
}

export function hasSuggestion(cell: ISharedCell): boolean {
  const suggestion = suggestionOf(cell);
  return suggestion !== undefined && !suggestion.rejected;
}

/** Stores the change in the metadata of the cell. */
export function suggest(
  notebook: ISharedNotebook,
  id: string,
  { by, why, code }: ISuggestion
): void {
  const cell = notebook.cells.find(each => each.id === id);
  if (!cell || cell.cell_type !== 'code') {
    const known = notebook.cells
      .filter(each => each.cell_type === 'code')
      .map(each => each.id);
    throw new Error(
      `No code cell has the ID "${id}". The code cells are: ${known.join(', ')}`
    );
  }
  const waiting = suggestionOf(cell);
  if (waiting && !waiting.rejected && waiting.by !== by) {
    throw new Error(
      `${waiting.by} already suggests a change to this cell, and the person has not decided: ${waiting.why}`
    );
  }
  if (cell.getSource().trim() === code.trim()) {
    throw new Error('The cell already has this code.');
  }
  write(notebook, cell, { by, why: oneLine(why), code });
}

function write(
  notebook: ISharedNotebook,
  cell: ISharedCell,
  suggestion: ISuggestion
): void {
  notebook.transact(() => {
    cell.setMetadata(SUGGESTION_KEY, suggestion as unknown as PartialJSONValue);
  }, false);
}

/** Replace the code of the cell. One undo brings the old code back. */
export function acceptSuggestion(
  notebook: ISharedNotebook,
  cell: ISharedCell
): void {
  const suggestion = suggestionOf(cell);
  if (suggestion) {
    notebook.transact(() => cell.setSource(suggestion.code));
    notebook.transact(() => cell.deleteMetadata(SUGGESTION_KEY), false);
  }
}

export function rejectSuggestion(
  notebook: ISharedNotebook,
  cell: ISharedCell
): void {
  const suggestion = suggestionOf(cell);
  if (suggestion) {
    write(notebook, cell, { ...suggestion, rejected: true });
  }
}
