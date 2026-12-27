import { addDispute, takeOption, writeAnswer } from '../cells';
import { FolderNotebooks, sharedChoices } from '../folderAnswers';
import { readTasks, writeSplit } from '../tasks';
import { contentFor } from './fakes';
import type { IFolder } from './folder';
import { createFolder } from './folder';

describe('readFolderAnswers', () => {
  let clean: IFolder['clean'];
  let model: IFolder['model'];
  let read: IFolder['read'];

  beforeEach(() => {
    ({ clean, model, read } = createFolder());
  });

  it('puts an answer after the one in another notebook that it builds on', () => {
    expect(read().map(each => each.key)).toEqual([
      'data/clean.ipynb#c1',
      'data/a-model.ipynb#m1'
    ]);
  });

  it('names the answers that build on an answer', () => {
    expect(read()[0].usedBy).toEqual(['data/a-model.ipynb#m1']);
  });

  it('marks an answer that builds on a disputed one in another notebook', () => {
    addDispute(clean, 'c1', { by: 'Codex', text: 'No', resolved: false });
    expect(read()[1].concerns).toContain('uses disputed');
  });

  it('finds a choice that two answers make differently', () => {
    takeOption(clean, 'c1', 0, 1);
    expect(sharedChoices(read())).toEqual([
      {
        options: [
          { text: 'use the mean', keys: ['data/a-model.ipynb#m1'] },
          { text: 'use the median', keys: ['data/clean.ipynb#c1'] }
        ]
      }
    ]);
  });

  it('leaves out the answers of the tasks of a question', () => {
    const task = { question: 'q1', name: 'Chile' };
    writeAnswer(clean, {
      question: 'Chile',
      cells: ['1'],
      record: { id: 'q1/Chile', assumes: [], task },
      fold: true
    });
    expect(read()).toHaveLength(2);
  });

  it('does not list the notebook of a task while a tab shows it', async () => {
    const question = writeSplit(
      clean,
      {
        question: 'Where?',
        instructions: '',
        tasks: ['Chile', 'Peru'],
        where: 'notebooks',
        folder: 'where'
      },
      'where'
    );
    const file = { type: 'notebook', name: 'clean.ipynb' };
    const files = new FolderNotebooks({
      get: async (_: string, options?: object) => ({
        content: contentFor(options, [file])
      })
    } as any);
    const loaded = await files.load('data', [
      { path: 'data/clean.ipynb', notebook: clean },
      { path: `data/${readTasks(question)[0].notebook}`, notebook: model },
      { path: 'other/a-model.ipynb', notebook: model }
    ]);
    expect(loaded.map(each => each.path)).toEqual([
      'data/clean.ipynb',
      'other/a-model.ipynb'
    ]);
  });
});
