import './silenceYjsWarning';

import { writeAnswer } from '../cells';
import { taskId } from '../format';
import { closedTask, hideOtherTasks, showTask } from '../taskCells';
import { indexForTask, writeSplit } from '../tasks';
import { FakePanel } from './fakes';

describe('taskCells', () => {
  let fake: FakePanel;
  let id: string;

  /** The first line of each cell that the person sees. */
  const visible = (): string[] =>
    fake.content.widgets
      .filter((cell: any) => !cell.isHidden)
      .map((cell: any) => cell.model.sharedModel.getSource().split('\n')[0]);

  beforeEach(() => {
    fake = new FakePanel();
    fake.notebook.deleteCellRange(0, fake.notebook.cells.length);
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      where: 'cells' as const,
      folder: 'c'
    };
    const question = writeSplit(fake.notebook, request, 'c');
    id = question.id;
    for (const name of request.tasks) {
      const place = { question: id, name };
      writeAnswer(fake.notebook, {
        question: name,
        cells: [
          `look('${name}')`,
          { cell_type: 'markdown', source: `About ${name}` }
        ],
        record: { id: taskId(place), assumes: [], task: place },
        fold: true,
        index: indexForTask(fake.notebook, question, name)
      });
    }
    hideOtherTasks(fake.panel);
  });

  it('hides the cells of all tasks at first', () => {
    expect(visible()).toEqual(['### Which?', expect.stringContaining('<!--')]);
  });

  it.each([
    ['open for editing', { rendered: false }],
    ['folded', { inputHidden: true }]
  ])('shows the cells of all tasks while the question is %s', (_, state) => {
    const [question] = fake.content.widgets;
    Object.defineProperties(
      question,
      Object.fromEntries(
        Object.entries(state).map(([key, value]) => [key, { value }])
      )
    );
    hideOtherTasks(fake.panel);
    expect(visible()).toHaveLength(8);
  });

  it('shows the cells of one task', () => {
    showTask(fake.panel, id, 'Peru');
    expect(visible().slice(1, -1)).toEqual([
      '#### Peru',
      "look('Peru')",
      'About Peru'
    ]);
  });

  it('shows the cells of all tasks', () => {
    showTask(fake.panel, id, true);
    expect(visible()).toHaveLength(8);
  });

  it('moves the selection from a cell that it hides', () => {
    showTask(fake.panel, id, 'Peru');
    fake.activeCellIndex = 4;
    showTask(fake.panel, id, 'Chile');
    expect(fake.activeCellIndex).toBe(0);
  });

  it('shows the cells of a task that the question does not list', () => {
    const place = { question: id, name: 'Cuba' };
    writeAnswer(fake.notebook, {
      question: 'Cuba',
      cells: ['run()'],
      record: { id: taskId(place), assumes: [], task: place },
      fold: false
    });
    hideOtherTasks(fake.panel);
    expect(visible().slice(-2)).toEqual(['#### Cuba', 'run()']);
  });

  it('shows the cells of a task above its question', () => {
    const metadata = { groundwork: { answer_to: `${id}/Peru` } };
    const source = `#### Peru\n\n<!-- task Peru of ${id} -->`;
    fake.notebook.insertCells(0, [
      { cell_type: 'markdown', source },
      { cell_type: 'code', source: 'run()', metadata }
    ]);
    hideOtherTasks(fake.panel);
    expect(visible().slice(0, 2)).toEqual(['#### Peru', 'run()']);
  });

  it('finds the task of a hidden cell', () => {
    const cell = fake.content.widgets[4];
    expect(closedTask(fake.panel, cell)).toEqual({
      question: id,
      name: 'Peru'
    });
  });

  it('finds no task of a cell that is shown', () => {
    showTask(fake.panel, id, 'Peru');
    expect(closedTask(fake.panel, fake.content.widgets[4])).toBeNull();
  });
});
