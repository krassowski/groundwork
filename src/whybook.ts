import type { ISharedNotebook } from '@jupyter/ydoc';

import type { IAnswer } from './cells';
import { findAnswer, questionRun, setRun } from './cells';

export interface IReviewerQuestion {
  id: string;
  text: string;
  why: string;
  /** The ID of the cell, or null for the whole notebook. */
  cell: string | null;
}

interface IWhybookMetadata {
  checkup?: { review?: { questions?: IReviewerQuestion[] } };
}

/** Whybook stores them in the metadata of the notebook. */
export function reviewerQuestions(
  notebook: ISharedNotebook,
  answer: IAnswer
): IReviewerQuestion[] {
  const metadata = notebook.getMetadata('whybook') as unknown as
    IWhybookMetadata | undefined;
  const cells = [answer.cell.id, ...answer.code.map(cell => cell.id)];
  const dismissed = questionRun(answer).dismissed_questions ?? [];
  return (metadata?.checkup?.review?.questions ?? []).filter(
    ({ id, cell }) =>
      cell !== null && cells.includes(cell) && !dismissed.includes(id)
  );
}

export function dismissReviewerQuestion(
  notebook: ISharedNotebook,
  answerId: string,
  id: string
): void {
  const answer = findAnswer(notebook, answerId);
  if (answer) {
    const run = questionRun(answer);
    const dismissed_questions = [...(run.dismissed_questions ?? []), id];
    notebook.transact(
      () => setRun(answer, { ...run, dismissed_questions }),
      false
    );
  }
}
