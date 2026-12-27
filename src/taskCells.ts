import type { Cell, MarkdownCell } from '@jupyterlab/cells';
import type { NotebookPanel } from '@jupyterlab/notebook';

import type { IAnswer } from './cells';
import { codeToLink, questionRecord, readAnswers } from './cells';

const CLOSED_CLASS = 'groundwork-closed';

export type ShownTask = string | true | null;

/** What each notebook shows, by the IDs of its questions. */
const shown = new WeakMap<NotebookPanel, Map<string, ShownTask>>();

export function shownTask(panel: NotebookPanel, question: string): ShownTask {
  return shown.get(panel)?.get(question) ?? null;
}

export function showTask(
  panel: NotebookPanel,
  question: string,
  task: ShownTask
): void {
  const tasks = shown.get(panel) ?? new Map<string, ShownTask>();
  shown.set(panel, tasks.set(question, task));
  const heading = panel.content.widgets.find(
    cell => questionRecord(cell.model.sharedModel)?.id === question
  ) as MarkdownCell | undefined;
  if (task !== null && heading?.headingCollapsed) {
    heading.headingCollapsed = false;
  }
  hideOtherTasks(panel);
}

/** Only the tasks that the question above them lists, since its tiles show them. */
function tasksHere(
  panel: NotebookPanel
): { answer: IAnswer; question: IAnswer }[] {
  const answers = readAnswers(panel.content.model!.sharedModel);
  return answers.flatMap(question =>
    cellsOfTasks(question).map(answer => ({ answer, question }))
  );
}

export function cellsOfTasks({ index, record, tasks }: IAnswer): IAnswer[] {
  const { split } = record;
  return split?.where === 'cells'
    ? (tasks ?? []).filter(
        each =>
          each.index > index && split.tasks.includes(each.record.task!.name)
      )
    : [];
}

/** Only the rendered question tells how many cells it hides. */
function hasTiles(cell: Cell | undefined): boolean {
  const { inputHidden, rendered } = (cell ?? {}) as Partial<MarkdownCell>;
  return rendered !== false && !inputHidden;
}

/** The IDs of the cells of closed tasks, with the place of their question. */
export function closedCells(panel: NotebookPanel): Map<string, number> {
  const { model, widgets } = panel.content;
  const cells = new Map<string, Cell>(
    widgets.map(cell => [cell.model.id, cell])
  );
  const closed = new Map<string, number>();
  for (const { answer, question } of tasksHere(panel)) {
    const open = shownTask(panel, question.id);
    const isOpen = open === true || open === answer.record.task!.name;
    if (!isOpen && hasTiles(cells.get(question.cell.id))) {
      const unlinked = codeToLink(model!.sharedModel, answer);
      for (const { id } of [answer.cell, ...answer.code, ...unlinked]) {
        closed.set(id, question.index);
      }
    }
  }
  return closed;
}

/** JupyterLab shows hidden cells again when cells move, so add a class. */
export function hideOtherTasks(panel: NotebookPanel): void {
  const { content } = panel;
  const closed = closedCells(panel);
  const question =
    content.activeCell && closed.get(content.activeCell.model.id);
  if (typeof question === 'number') {
    // A key such as D D acts on the active cell, which has to be visible.
    content.activeCellIndex = question;
  }
  for (const cell of content.widgets) {
    if (closed.has(cell.model.id)) {
      cell.addClass(CLOSED_CLASS);
      cell.setHidden(true);
    } else if (cell.hasClass(CLOSED_CLASS)) {
      cell.removeClass(CLOSED_CLASS);
      cell.setHidden(false);
    }
  }
}

export function closedTask(
  panel: NotebookPanel,
  cell: Cell | null
): { question: string; name: string } | null {
  if (!cell?.hasClass(CLOSED_CLASS)) {
    return null;
  }
  const { id } = cell.model;
  const found = tasksHere(panel).find(({ answer }) =>
    [answer.cell, ...answer.code].some(each => each.id === id)
  );
  return found?.answer.record.task ?? null;
}
