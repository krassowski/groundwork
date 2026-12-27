import type { ISharedCell } from '@jupyter/ydoc';
import type { Cell } from '@jupyterlab/cells';
import type { NotebookPanel } from '@jupyterlab/notebook';
import { NotebookActions } from '@jupyterlab/notebook';

import { closedCells, closedTask, showTask } from './taskCells';

/** Only Markdown cells have these. */
interface IHeading {
  headingCollapsed?: boolean;
  headingInfo?: { level: number };
  headingsResolved?: boolean;
}

/** JupyterLab reads the level of a heading some time after it opens the file. */
export async function headingsRead({ content }: NotebookPanel): Promise<void> {
  const { widgets } = content;
  if (widgets.some(cell => (cell as Cell & IHeading).headingCollapsed)) {
    await Promise.all(
      widgets
        .filter(
          cell => (cell as Cell & IHeading).headingCollapsed !== undefined
        )
        .map(cell => cell.getHeadings())
    );
  }
}

/**
 * The IDs of the cells whose source is on the page, which leaves out folded
 * cells, the cells below a closed heading and the cells of closed tasks.
 */
export function shownCells(panel: NotebookPanel): Set<string> {
  const { content } = panel;
  // After a file loads, the page hides the closed tasks a moment later.
  const closed = closedCells(panel);
  const shown = new Set<string>();
  let closedLevel = 0;
  for (const cell of content.widgets) {
    const { headingCollapsed, headingInfo, headingsResolved } = cell as Cell &
      IHeading;
    const level = Math.max(headingInfo?.level ?? 0, 0);
    if (level > 0 && level <= closedLevel) {
      closedLevel = 0;
    }
    if (closedLevel > 0) {
      continue;
    }
    const { id } = cell.model;
    if (!cell.isHidden && !cell.inputHidden && !closed.has(id)) {
      shown.add(id);
    }
    if (headingCollapsed) {
      // Without its level, the heading can hide all cells up to a level 1.
      closedLevel = headingsResolved ? level : 1;
    }
  }
  return shown;
}

/** Also opens the headings and the task that hide the cells. */
export function showCells(panel: NotebookPanel, cells: ISharedCell[]): void {
  const { content } = panel;
  const ids = new Set(cells.map(cell => cell.id));
  for (const cell of content.widgets) {
    if (ids.has(cell.model.id)) {
      const task = closedTask(panel, cell);
      if (task) {
        showTask(panel, task.question, task.name);
      }
      NotebookActions.expandParent(cell, content);
      cell.setHidden(false);
      cell.inputHidden = false;
    }
  }
}
