import './silenceYjsWarning';

import { YNotebook } from '@jupyter/ydoc';

import { writeAnswer } from '../cells';
import type { IFolderAnswer } from '../folderAnswers';
import { readFolderAnswers } from '../folderAnswers';
import type { IAnswerLink } from '../format';

export interface IFolder {
  clean: YNotebook;
  model: YNotebook;
  read: () => IFolderAnswer[];
}

/**
 * Two notebooks with one answer each. The answer in `model` builds on the one
 * in `clean`, although the name of its notebook comes first.
 */
export function createFolder(): IFolder {
  const clean = new YNotebook();
  const model = new YNotebook();
  add(clean, 'c1', 'Which rows are wrong?');
  add(model, 'm1', 'How much is lost?', [
    { id: 'c1', question: 'Which rows are wrong?', notebook: 'clean.ipynb' }
  ]);
  const read = (): IFolderAnswer[] =>
    readFolderAnswers([
      { path: 'data/a-model.ipynb', notebook: model },
      { path: 'data/clean.ipynb', notebook: clean }
    ]);
  return { clean, model, read };
}

function add(
  notebook: YNotebook,
  id: string,
  question: string,
  builds_on?: IAnswerLink[]
): void {
  const edits = [{ find: 'mean', replace: 'median' }];
  const options = [{ text: 'use the mean' }, { text: 'use the median', edits }];
  writeAnswer(notebook, {
    question,
    cells: ['mean(x)'],
    record: { id, assumes: [{ options }], ...(builds_on ? { builds_on } : {}) },
    fold: true
  });
}
