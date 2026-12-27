import './silenceYjsWarning';

import { YNotebook } from '@jupyter/ydoc';

import { writeAnswer } from '../cells';
import type { IDependent, IOpenNotebook } from '../messagesData';
import { messagesData } from '../messagesData';
import { haltTasks, reopenTasks } from '../tasks';
import { Talk } from './talk';

describe('messagesData', () => {
  let talk: Talk;
  let others: IOpenNotebook[];

  beforeEach(() => {
    talk = new Talk();
    others = [];
  });

  const dependents = (): IDependent[] => {
    const here = { path: 'work/years.ipynb', notebook: talk.notebook };
    return messagesData(talk.answer, [here, ...others]).dependents;
  };
  /** Writes an answer that builds on the findings. */
  const build = (
    notebook: YNotebook,
    id: string,
    path?: string,
    /** Answers of its own notebook. */
    others: string[] = []
  ): void => {
    const builds_on = [
      { id: talk.id, ...(path ? { notebook: path } : {}) },
      ...others.map(each => ({ id: each }))
    ].map(link => ({ ...link, question: 'Which years stay?' }));
    const record = { id, assumes: [], builds_on };
    const question = `Is it ${id}?`;
    writeAnswer(notebook, { question, cells: ['1'], record, fold: false });
  };

  it('has the message that a finding used', () => {
    expect(talk.data.links).toContainEqual(
      expect.objectContaining({ from: 'Greece', to: 'Italy' })
    );
  });

  it('has the request of the person whose tasks are done again', () => {
    reopenTasks(talk.notebook, talk.id, ['Italy'], 'Remove it.', true);
    expect(talk.data.requests).toEqual([
      {
        message: expect.objectContaining({ text: 'Remove it.' }),
        tasks: ['Italy']
      }
    ]);
  });

  it('tells whether the person stopped the question', () => {
    const before = talk.data.halted;
    haltTasks(talk.notebook, talk.id);
    expect([before, talk.data.halted]).toEqual([false, true]);
  });

  it('leaves out the answers that build on finished tasks', () => {
    build(talk.notebook, 'a1');
    expect(dependents()).toEqual([]);
  });

  describe('of tasks that are done again', () => {
    beforeEach(() =>
      reopenTasks(talk.notebook, talk.id, ['Italy'], 'Remove it.', true)
    );

    it('has an answer that builds on the findings', () => {
      build(talk.notebook, 'a1');
      expect(dependents()).toEqual([
        { notebook: 'work/years.ipynb', id: 'a1', question: 'Is it a1?' }
      ]);
    });

    it('has an answer in another open notebook', () => {
      const notebook = YNotebook.create() as YNotebook;
      others = [{ path: 'report.ipynb', notebook }];
      build(notebook, 'b2', 'work/years.ipynb');
      expect(dependents()).toEqual([
        { notebook: 'report.ipynb', id: 'b2', question: 'Is it b2?' }
      ]);
    });

    it('has an answer there that builds on another such answer', () => {
      const notebook = YNotebook.create() as YNotebook;
      others = [{ path: 'report.ipynb', notebook }];
      build(notebook, 'b1', 'work/years.ipynb');
      build(notebook, 'b2', 'copy.ipynb', ['b1']);
      expect(dependents().map(({ id }) => id)).toEqual(['b1', 'b2']);
    });

    it('has an answer once that builds on the findings in two ways', () => {
      const notebook = YNotebook.create() as YNotebook;
      others = [{ path: 'report.ipynb', notebook }];
      build(notebook, 'b1', 'work/years.ipynb');
      build(notebook, 'b2', 'work/years.ipynb', ['b1']);
      expect(dependents().map(({ id }) => id)).toEqual(['b1', 'b2']);
    });

    it('leaves out an answer that builds on the same ID in another file', () => {
      const notebook = YNotebook.create() as YNotebook;
      others = [{ path: 'report.ipynb', notebook }];
      build(notebook, 'b2', 'copy.ipynb');
      expect(dependents()).toEqual([]);
    });
  });
});
