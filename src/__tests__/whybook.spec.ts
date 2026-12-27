import './silenceYjsWarning';

import { YNotebook } from '@jupyter/ydoc';

import { findAnswer, writeAnswer } from '../cells';
import { dismissReviewerQuestion, reviewerQuestions } from '../whybook';

describe('reviewerQuestions', () => {
  let notebook: YNotebook;

  const asked = (): string[] =>
    reviewerQuestions(notebook, findAnswer(notebook, 'a1')!).map(
      each => each.text
    );

  beforeEach(() => {
    notebook = new YNotebook();
    const empty = { cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 };
    notebook.fromJSON(empty);
    writeAnswer(notebook, {
      question: 'How long?',
      cells: ['mean(x)'],
      record: { id: 'a1', assumes: [] },
      fold: true
    });
    const about = (
      id: string,
      cell: string | null
    ): Record<string, string | null> => ({
      id,
      text: `Why ${id}?`,
      why: '',
      cell
    });
    const questions = [
      about('mean', notebook.cells[1].id),
      about('other', 'another-cell'),
      about('all', null)
    ];
    notebook.setMetadata({ whybook: { checkup: { review: { questions } } } });
  });

  it('gives the questions about the cells of the answer', () => {
    expect(asked()).toEqual(['Why mean?']);
  });

  it('leaves out a question that the person dismissed', () => {
    dismissReviewerQuestion(notebook, 'a1', 'mean');
    expect(asked()).toEqual([]);
  });
});
