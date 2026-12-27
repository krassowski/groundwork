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

export interface IDiffLine {
  kind: 'same' | 'old' | 'new';
  text: string;
}

export function diffLines(before: string, after: string): IDiffLine[] {
  const old = before.split('\n');
  const next = after.split('\n');
  // common[i][j] counts the lines that old[i:] and new[j:] share.
  const common = Array.from({ length: old.length + 1 }, () =>
    new Array<number>(next.length + 1).fill(0)
  );
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      common[i][j] =
        old[i] === next[j]
          ? common[i + 1][j + 1] + 1
          : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const lines: IDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length || j < next.length) {
    if (i < old.length && j < next.length && old[i] === next[j]) {
      lines.push({ kind: 'same', text: old[i] });
      i += 1;
      j += 1;
    } else if (
      i < old.length &&
      (j === next.length || common[i + 1][j] >= common[i][j + 1])
    ) {
      lines.push({ kind: 'old', text: old[i] });
      i += 1;
    } else {
      lines.push({ kind: 'new', text: next[j] });
      j += 1;
    }
  }
  return lines;
}
