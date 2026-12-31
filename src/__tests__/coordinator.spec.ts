import './silenceYjsWarning';

import type { INotebookContent, IOutput } from '@jupyterlab/nbformat';

import type { IAnswer } from '../cells';
import { findAnswer, writeAnswer } from '../cells';
import type {
  IFinished,
  IRating,
  ISplitResult,
  TasksWhereSetting
} from '../coordinator';
import { Coordinator } from '../coordinator';
import type { INamedTasks } from '../format';
import { hashOf, METADATA_KEY, taskId, RUN_KEY } from '../format';
import { StuckError } from '../stuck';
import type { ISplitRequest, ITask } from '../tasks';
import {
  decideTask,
  doubleCheckOf,
  haltTasks,
  messagesOf,
  optionsOf,
  readTasks,
  releaseTask,
  reopenTasks,
  requestsOf,
  resumeTask,
  stateOf,
  stopTask,
  undoRequest,
  writeMessage,
  writeOptions,
  writeWorkLimits,
  writeTask
} from '../tasks';
import { contentFor, failure, FakePanel, value } from './fakes';

/** The files of the server, by their paths. */
class FakeContents {
  files = new Map<string, any>();

  get = async (path: string, options?: { content?: boolean }): Promise<any> => {
    if (!this.files.has(path)) {
      throw Object.assign(new Error('gone'), { response: { status: 404 } });
    }
    const model = this.files.get(path);
    const inside = [...this.files.keys()].filter(each =>
      each.startsWith(`${path}/`)
    );
    const { content } =
      model.type === 'directory' ? { content: inside } : model;
    return { ...model, content: contentFor(options, content) };
  };

  save = async (path: string, model: any): Promise<any> => {
    this.files.set(path, model);
    return model;
  };
}

const ANSWERED = {
  cell_type: 'code',
  metadata: { [METADATA_KEY]: { answer_to: 'x' } },
  source: '1',
  outputs: [{ output_type: 'stream', name: 'stdout', text: '1' }]
};

describe('Coordinator', () => {
  let contents: FakeContents;
  let coordinator: Coordinator;
  let fake: FakePanel;
  let id: string;
  let canTell: boolean;

  const answer = (): IAnswer => findAnswer(fake.notebook, id)!;
  const notebookOf = (path: string): INotebookContent =>
    contents.files.get(path).content;

  beforeEach(async () => {
    contents = new FakeContents();
    fake = new FakePanel(undefined, 'data/main.ipynb');
    const empty = { cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 };
    fake.notebook.fromJSON(empty);
    canTell = true;
    coordinator = new Coordinator({
      contents: contents as any,
      read: async path => notebookOf(path),
      firstTasks: () => 1,
      canTell: () => canTell
    });
    const request = {
      question: 'Does it agree?',
      instructions: 'Compare {task}.',
      tasks: ['Chile', 'Peru', 'Iran'],
      folder: 'checks'
    };
    ({ question_id: id } = await coordinator.split(fake.panel, request));
  });

  it('does not write into a folder that exists', async () => {
    const request = {
      question: 'b',
      instructions: '',
      tasks: ['a', 'b'],
      folder: 'checks'
    };
    const { folder } = await coordinator.split(fake.panel, request);
    expect(folder).toBe('checks-2');
  });

  describe('that splits a question again', () => {
    const splitAgain = (more: object = {}) =>
      coordinator.split(fake.panel, {
        question: 'Does it agree?',
        instructions: 'Check {task}.',
        tasks: ['Chile', 'Peru'],
        folder: 'checks',
        replaces: id,
        ...more
      });

    it('keeps the empty folder', async () => {
      expect((await splitAgain()).folder).toBe('checks');
    });

    it('leaves the notebooks of earlier tasks alone', async () => {
      await coordinator.next(fake.panel, id);
      haltTasks(fake.notebook, id);
      expect((await splitAgain()).folder).toBe('checks-2');
    });

    it('writes no folder when a task has started', async () => {
      await coordinator.next(fake.panel, id);
      const files = [...contents.files.keys()];
      await expect(splitAgain({ folder: 'other' })).rejects.toThrow();
      expect([...contents.files.keys()]).toEqual(files);
    });
  });

  it('gives an agent the next task with its instructions', async () => {
    expect(await coordinator.next(fake.panel, id)).toEqual({
      task: 'Chile',
      instructions: 'Compare Chile.',
      assumes: [],
      notebook: 'data/checks/chile.ipynb',
      messages: [],
      can_tell: true
    });
  });

  describe('for a copy of the notebook', () => {
    let copy: FakePanel;

    beforeEach(() => {
      copy = new FakePanel(undefined, 'data/main-Copy1.ipynb');
      copy.notebook.fromJSON(fake.notebook.toJSON());
    });

    it('has no sign of the agents of the notebook', async () => {
      await coordinator.next(fake.panel, id);
      const last = coordinator.activity(copy.notebook, id, 'Chile');
      expect(last).toBeUndefined();
    });

    it('saves its own table', async () => {
      jest.useFakeTimers();
      coordinator.saveTable(fake.panel, id);
      coordinator.saveTable(copy.panel, id);
      const save = jest.spyOn(copy, 'save');
      await jest.runAllTimersAsync();
      jest.useRealTimers();
      expect(save).toHaveBeenCalled();
    });
  });

  it('writes the notebook of a task', async () => {
    await coordinator.next(fake.panel, id);
    expect(notebookOf('data/checks/chile.ipynb').cells[0].source).toContain(
      '# Chile'
    );
  });

  it('holds the next agent until the person has seen the first finding', async () => {
    await coordinator.next(fake.panel, id);
    expect(await coordinator.next(fake.panel, id)).toEqual({ held: true });
  });

  it('gives a name with a dollar sign as it is', async () => {
    const tasks = ["Peru$'", 'Chile'];
    const request = {
      question: 'b',
      instructions: '"{task}"',
      tasks,
      folder: 'b'
    };
    const { question_id } = await coordinator.split(fake.panel, request);
    expect(await coordinator.next(fake.panel, question_id)).toMatchObject({
      instructions: '"Peru$\'"'
    });
  });

  it('gives the option of an assumption that the page shows', async () => {
    const { cell } = answer();
    const assumption = '- a\n  <!-- was: run x -->\n  <!-- now\n  -->';
    cell.setSource(
      cell.getSource().replace('<!-- tasks', `${assumption}\n\n<!-- tasks`)
    );
    expect(await coordinator.next(fake.panel, id)).toMatchObject({
      assumes: ['a']
    });
  });

  it('refuses a setup that gives a name to a shell', async () => {
    const request = {
      question: 'b',
      instructions: '',
      tasks: ['a', 'b'],
      folder: 'b',
      setup: 'n = !wc -l "$task"'
    };
    await expect(coordinator.split(fake.panel, request)).rejects.toThrow(
      'subprocess.run'
    );
  });

  it('does not write the findings over another file', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation();
    jest.useFakeTimers();
    const path = 'data/checks/findings.csv';
    await contents.save(path, { content: 'id,age\n1,40\n' });
    coordinator.saveTable(fake.panel, id);
    await jest.advanceTimersByTimeAsync(2000);
    jest.useRealTimers();
    expect(contents.files.get(path).content).toBe('id,age\n1,40\n');
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('keeps the time of an agent when another one takes its task', async () => {
    await coordinator.next(fake.panel, id);
    const { started } = readTasks(answer())[0];
    await coordinator.next(fake.panel, id, 'Chile');
    expect(readTasks(answer())[0].earlier).toMatchObject([{ started }]);
  });

  it('gives no other task in place of the first one that the person stopped', async () => {
    await coordinator.next(fake.panel, id);
    stopTask(fake.notebook, id, 'Chile');
    expect(await coordinator.next(fake.panel, id)).toEqual({ held: true });
  });

  describe('with a task that the person stopped', () => {
    const MESSAGE = 'The person stopped the task "Chile". End your turn now.';
    const chile = (): ITask => readTasks(answer())[0];
    const finding = { task: 'Chile', finding: 'Yes', needs_look: false };

    beforeEach(async () => {
      writeWorkLimits(fake.notebook, id, {});
      await coordinator.next(fake.panel, id);
      stopTask(fake.notebook, id, 'Chile');
    });

    it('gives an agent the next one', async () => {
      const next = await coordinator.next(fake.panel, id);
      expect(next).toMatchObject({ task: 'Peru' });
    });

    it.each<[string, () => unknown]>([
      ['asks for it', () => coordinator.next(fake.panel, id, 'Chile')],
      ['gives its finding', () => coordinator.finish(fake.panel, id, finding)],
      [
        'writes to the others',
        async () =>
          coordinator.tell(fake.panel, id, { task: 'Chile', text: 'Done' })
      ]
    ])('ends the turn of an agent that %s', async (_, call) => {
      await expect(call()).rejects.toThrow(MESSAGE);
      expect(chile().told).toBe(true);
    });

    it('gives the others no message of its agent', () => {
      const message = { task: 'Chile', text: 'Leave 2015 out' };
      expect(() => coordinator.tell(fake.panel, id, message)).toThrow();
      expect(messagesOf(answer())).toEqual([]);
    });

    it('refuses more work on it', () => {
      expect(() => coordinator.requireGoingOn(fake.panel, id, 'Chile')).toThrow(
        MESSAGE
      );
    });

    it('saves that its agent knows of the stop', () => {
      const save = jest.spyOn(coordinator, 'saveTable');
      coordinator.noteTold(fake.panel, id, 'Chile');
      expect(save).toHaveBeenCalledWith(fake.panel, id);
    });

    it('tells the others how many tasks are stopped', async () => {
      await coordinator.next(fake.panel, id);
      notebookOf('data/checks/peru.ipynb').cells.push(ANSWERED as any);
      const peru = { ...finding, task: 'Peru' };
      expect(await coordinator.finish(fake.panel, id, peru)).toMatchObject({
        stopped: 1,
        waiting: 1
      });
    });

    describe('after its agent ended its turn and the person resumed it', () => {
      beforeEach(() => {
        coordinator.noteTold(fake.panel, id, 'Chile');
        resumeTask(fake.notebook, id, 'Chile');
      });

      it('tells the next agent about the cells of the first one', async () => {
        const path = 'data/checks/chile.ipynb';
        notebookOf(path).cells.push(ANSWERED as any);
        const next = await coordinator.next(fake.panel, id);
        expect(next).toMatchObject({ task: 'Chile', earlier_cells: path });
      });

      it('does not promise cells that the first one did not write', async () => {
        const next = await coordinator.next(fake.panel, id);
        expect(next).not.toHaveProperty('earlier_cells');
      });

      it('gives it to nobody once the person stops the question', async () => {
        haltTasks(fake.notebook, id);
        const next = await coordinator.next(fake.panel, id);
        expect(next).toEqual({ held: true, halted: true });
      });
    });
  });

  describe('with a task that the person gave to another agent', () => {
    const TAKEN = 'The person lets another agent do the task "Chile"';
    const finding = { task: 'Chile', finding: 'Yes', needs_look: false };

    beforeEach(async () => {
      await coordinator.next(fake.panel, id);
      releaseTask(fake.notebook, id, 'Chile');
    });

    it.each<[string, () => unknown]>([
      ['asks for it', () => coordinator.next(fake.panel, id, 'Chile')],
      ['gives its finding', () => coordinator.finish(fake.panel, id, finding)],
      [
        'writes to the others',
        async () =>
          coordinator.tell(fake.panel, id, { task: 'Chile', text: 'Done' })
      ],
      [
        'does more work on it',
        async () => coordinator.requireGoingOn(fake.panel, id, 'Chile')
      ]
    ])('ends the turn of the first agent when it %s', async (_, call) => {
      await expect(call()).rejects.toThrow(TAKEN);
    });

    it('gives it to the next agent', async () => {
      const next = await coordinator.next(fake.panel, id);
      expect(next).toMatchObject({ task: 'Chile' });
    });

    it('gives it to the next agent when the others wait for the person', async () => {
      writeTask(fake.notebook, id, 'Peru', { state: 'done', finding: 'Yes' });
      const next = await coordinator.next(fake.panel, id);
      expect(next).toMatchObject({ task: 'Chile' });
    });

    it('lets that agent work on it', async () => {
      await coordinator.next(fake.panel, id);
      expect(() =>
        coordinator.requireGoingOn(fake.panel, id, 'Chile')
      ).not.toThrow();
    });

    describe('that has started', () => {
      const chile = (): ITask => readTasks(answer())[0];
      const calls: [string, (task: string) => Promise<unknown>][] = [
        [
          'gives its finding',
          task => coordinator.finish(fake.panel, id, { ...finding, task })
        ],
        [
          'writes to the others',
          async task =>
            coordinator.tell(fake.panel, id, { task, text: 'Leave 2015 out' })
        ]
      ];
      let next: any;

      beforeEach(async () => {
        next = await coordinator.next(fake.panel, id);
        notebookOf('data/checks/chile.ipynb').cells.push(ANSWERED as any);
      });

      it('gives that agent its own name for the task', () => {
        expect(next).toMatchObject({ task: 'Chile', own_name: 'Chile~2' });
      });

      it.each(calls)('refuses the first agent when it %s', async (_, call) => {
        await expect(call('Chile')).rejects.toThrow(
          'If next_task told you to name it "Chile~2", call again with that name.'
        );
      });

      it.each(calls)('lets the second agent go on when it %s', (_, call) =>
        expect(call('Chile~2')).resolves.toBeDefined()
      );

      it('refuses the second agent once a third one has the task', async () => {
        await coordinator.next(fake.panel, id, 'Chile');
        const [[, finish]] = calls;
        await expect(finish('Chile~2')).rejects.toThrow('"Chile~3"');
      });

      it('does not count a call of the first agent as one of the second', async () => {
        stopTask(fake.notebook, id, 'Chile');
        const [[, finish]] = calls;
        await finish('Chile').catch(() => undefined);
        expect(chile().told).toBeUndefined();
      });
    });
  });

  it('gives a task to an agent that names it with the number of a later agent', async () => {
    const next = await coordinator.next(fake.panel, id, 'Peru~2');
    expect(next).toMatchObject({ task: 'Peru' });
  });

  it('tells an agent that it can write to the others', async () => {
    const next = await coordinator.next(fake.panel, id);
    expect(next).toMatchObject({ can_tell: true });
  });

  it('leaves this out when the person turned off the messages', async () => {
    canTell = false;
    const next = await coordinator.next(fake.panel, id);
    expect(next).not.toHaveProperty('can_tell');
  });

  it('gives the first agent of a task no other name', async () => {
    const next = await coordinator.next(fake.panel, id);
    expect(next).not.toHaveProperty('own_name');
  });

  it('takes a message about a task whose name ends like the one of a second agent', async () => {
    const { question_id } = await coordinator.split(fake.panel, {
      question: 'Which run is best?',
      instructions: 'Check {task}.',
      tasks: ['run~2', 'run~3'],
      folder: 'runs'
    });
    await coordinator.next(fake.panel, question_id);
    const message = { task: 'run~2', text: 'The first row is empty.' };
    coordinator.tell(fake.panel, question_id, message);
    const { task } = messagesOf(findAnswer(fake.notebook, question_id)!)[0];
    expect(task).toBe('run~2');
  });

  describe('with a task that the person asked for again', () => {
    const ask = (): void => {
      writeTask(fake.notebook, id, 'Peru', { state: 'done', finding: 'Yes' });
      reopenTasks(fake.notebook, id, ['Peru'], 'Leave 2015 out', true);
    };

    it('gives it before the tasks that wait', async () => {
      writeWorkLimits(fake.notebook, id, {});
      ask();
      const next = await coordinator.next(fake.panel, id);
      expect(next).toMatchObject({ task: 'Peru', earlier_finding: 'Yes' });
    });

    it('has no cells of a stopped agent', async () => {
      writeWorkLimits(fake.notebook, id, {});
      await coordinator.next(fake.panel, id, 'Peru');
      notebookOf('data/checks/peru.ipynb').cells.push(ANSWERED as any);
      ask();
      const next = await coordinator.next(fake.panel, id);
      expect(next).not.toHaveProperty('earlier_cells');
    });

    it('gives no other task while the others wait for the person', async () => {
      ask();
      await coordinator.next(fake.panel, id);
      expect(await coordinator.next(fake.panel, id)).toEqual({ held: true });
    });

    it('gives it in a question that the person stopped before', async () => {
      haltTasks(fake.notebook, id);
      ask();
      const next = await coordinator.next(fake.panel, id);
      expect(next).toMatchObject({ task: 'Peru' });
    });

    it('refuses the finding of an agent that was stopped before the person took it back', async () => {
      ask();
      await coordinator.next(fake.panel, id);
      notebookOf('data/checks/peru.ipynb').cells.push(ANSWERED as any);
      stopTask(fake.notebook, id, 'Peru');
      undoRequest(fake.notebook, id, requestsOf(answer())[0]);
      const finding = { task: 'Peru', finding: 'No', needs_look: false };
      const finished = coordinator.finish(fake.panel, id, finding);
      await expect(finished).rejects.toThrow(
        'The person took back the request'
      );
    });

    describe('and took back while an agent worked on it', () => {
      const TAKEN_BACK = 'The person took back the request for "Peru"';
      const peru = (): ITask => readTasks(answer())[1];

      beforeEach(async () => {
        ask();
        await coordinator.next(fake.panel, id);
        notebookOf('data/checks/peru.ipynb').cells.push(ANSWERED as any);
        undoRequest(fake.notebook, id, requestsOf(answer())[0]);
      });

      it.each<[string, () => unknown]>([
        ['asks for it', () => coordinator.next(fake.panel, id, 'Peru')],
        [
          'gives its finding',
          () => {
            const finding = { task: 'Peru', finding: 'No', needs_look: false };
            return coordinator.finish(fake.panel, id, finding);
          }
        ],
        [
          'does more work on it',
          async () => coordinator.requireGoingOn(fake.panel, id, 'Peru')
        ]
      ])('ends the turn of that agent when it %s', async (_, call) => {
        await expect(call()).rejects.toThrow(TAKEN_BACK);
      });

      it('gives it to the next agent when the person asks again', async () => {
        reopenTasks(fake.notebook, id, ['Peru'], 'Use the median', true);
        await coordinator.next(fake.panel, id);
        expect(peru().state).toBe('working');
      });
    });
  });

  describe('while the code of an agent ends', () => {
    const finish = (task = 'Chile'): Promise<unknown> => {
      const finding = { task, finding: 'Yes', needs_look: false };
      return coordinator.finish(fake.panel, id, finding);
    };
    const chile = (): ITask => readTasks(answer())[0];

    beforeEach(async () => {
      await coordinator.next(fake.panel, id);
      notebookOf('data/checks/chile.ipynb').cells.push(ANSWERED as any);
      const started = '2026-01-01T10:00:00.000Z';
      writeTask(fake.notebook, id, 'Chile', { state: 'working', started });
    });

    it.each<[string, () => unknown, string]>([
      [
        'stops the task',
        () => stopTask(fake.notebook, id, 'Chile'),
        'The person stopped the task'
      ],
      [
        'stops the question',
        () => haltTasks(fake.notebook, id),
        'The person stopped the work'
      ],
      [
        'lets another agent take the task',
        () => releaseTask(fake.notebook, id, 'Chile'),
        'lets another agent do the task'
      ],
      [
        'corrects the finding',
        () => decideTask(fake.notebook, id, 'Chile', 'No, 4'),
        'The person corrected the finding'
      ],
      [
        'lets another agent take the task, which starts',
        () => {
          releaseTask(fake.notebook, id, 'Chile');
          return coordinator.next(fake.panel, id);
        },
        'lets another agent do the task'
      ]
    ])('refuses the finding when the person %s', async (_, click, message) => {
      const finished = finish();
      void click();
      await expect(finished).rejects.toThrow(message);
    });

    it('takes the finding after a stop that the person took back', async () => {
      const finished = finish();
      stopTask(fake.notebook, id, 'Chile');
      resumeTask(fake.notebook, id, 'Chile');
      await finished;
      expect(chile().state).toBe('done');
    });

    it('keeps the time of an agent that had the task before', async () => {
      const earlier = [{ started: '2025-12-31T10:00:00.000Z' }];
      const state = stateOf(fake.notebook, id, 'Chile')!;
      writeTask(fake.notebook, id, 'Chile', { ...state, earlier });
      await finish('Chile~2');
      expect(chile().earlier).toEqual(earlier);
    });

    it('keeps that the agent read a message meanwhile', async () => {
      const finished = finish();
      writeMessage(fake.notebook, id, { task: 'Peru', text: 'Check 2015' });
      const message = { task: 'Chile', text: 'I did' };
      coordinator.tell(fake.panel, id, message);
      await finished;
      expect(chile().read_at).toHaveLength(1);
    });
  });

  describe('that follows a call of an agent', () => {
    const chile = (): ITask => readTasks(answer())[0];
    const call = (work: () => Promise<unknown>): Promise<unknown> => {
      const place = { panel: fake.panel, id, task: 'Chile' };
      return coordinator.follow(place, work);
    };
    const refuse = async (error: Error): Promise<void> => {
      const refused = call(() => Promise.reject(error));
      await expect(refused).rejects.toBe(error);
    };

    beforeEach(async () => {
      await coordinator.next(fake.panel, id);
    });

    it('shows an error that only the person can solve', async () => {
      await refuse(new StuckError('No kernel.'));
      expect(chile()).toMatchObject({ state: 'stuck', why: 'No kernel.' });
    });

    it('does not show an error in the code of the agent', async () => {
      await refuse(new Error('KeyError'));
      expect(chile().state).toBe('working');
    });

    it('takes the mark away once a call works', async () => {
      await refuse(new StuckError('No kernel.'));
      await call(async () => undefined);
      expect(chile().state).toBe('working');
    });

    it('leaves the task alone once another agent has it', async () => {
      const refused = call(async () => {
        releaseTask(fake.notebook, id, 'Chile');
        await new Promise(resolve => setTimeout(resolve, 5));
        await coordinator.next(fake.panel, id);
        throw new StuckError('No kernel.');
      });
      await expect(refused).rejects.toThrow('No kernel.');
      expect(chile().state).toBe('working');
    });

    it('saves the mark', async () => {
      const save = jest.spyOn(coordinator, 'saveTable');
      await refuse(new StuckError('No kernel.'));
      expect(save).toHaveBeenCalledWith(fake.panel, id);
    });

    it('saves that the mark is gone', async () => {
      await refuse(new StuckError('No kernel.'));
      const save = jest.spyOn(coordinator, 'saveTable');
      await call(async () => undefined);
      expect(save).toHaveBeenCalledWith(fake.panel, id);
    });
  });

  describe('with an agent that cannot do its task', () => {
    let reply: IFinished;

    beforeEach(async () => {
      await coordinator.next(fake.panel, id);
      reply = await coordinator.finish(fake.panel, id, {
        task: 'Chile',
        finding: 'The file is gone.',
        needs_look: true,
        stuck: true
      });
    });

    it('shows its reason', () => {
      expect(readTasks(answer())[0]).toMatchObject({
        state: 'stuck',
        why: 'The file is gone.'
      });
    });

    it('counts its task', () => {
      expect(reply).toMatchObject({ done: 0, working: 0, stuck: 1 });
    });

    it('tells an agent that asks for a task when no other task waits', async () => {
      for (const name of ['Peru', 'Iran']) {
        writeTask(fake.notebook, id, name, { state: 'done', finding: 'Yes' });
      }
      expect(await coordinator.next(fake.panel, id)).toEqual({ stuck: 1 });
    });
  });

  describe('the notebook with a question', () => {
    let save: jest.SpyInstance;

    beforeEach(async () => {
      jest.useFakeTimers();
      save = jest.spyOn(fake, 'save');
      await coordinator.next(fake.panel, id);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('is saved while an agent works', async () => {
      await jest.advanceTimersByTimeAsync(33_000);
      expect(save).toHaveBeenCalled();
    });

    it('is saved at most every 30 seconds while an agent works', async () => {
      for (let i = 0; i < 10; i++) {
        coordinator.saveTable(fake.panel, id);
        await jest.advanceTimersByTimeAsync(3000);
      }
      expect(save.mock.calls.length).toBeLessThan(2);
    });

    it('is saved when the last agent has ended', async () => {
      stopTask(fake.notebook, id, 'Chile');
      coordinator.saveTable(fake.panel, id);
      await jest.advanceTimersByTimeAsync(3000);
      expect(save).toHaveBeenCalled();
    });

    it('is not saved after the person closed it', async () => {
      Object.defineProperty(fake.panel, 'isDisposed', { value: true });
      await jest.advanceTimersByTimeAsync(33_000);
      expect(save).not.toHaveBeenCalled();
    });
  });

  it('gives the note of the person to the next agents', async () => {
    await coordinator.next(fake.panel, id);
    writeWorkLimits(fake.notebook, id, { note: 'Show no table.' });
    expect(await coordinator.next(fake.panel, id)).toMatchObject({
      instructions: 'Compare Peru.\n\nThe person adds: Show no table.'
    });
  });

  it('does not replace a finding of the person', async () => {
    writeTask(fake.notebook, id, 'Chile', { state: 'done', finding: 'Yes' });
    decideTask(fake.notebook, id, 'Chile', 'No, 4');
    await expect(coordinator.next(fake.panel, id, 'Chile')).rejects.toThrow(
      'the person corrected it: "No, 4"'
    );
  });

  it('refuses a finding when no code ran since the agent took the task', async () => {
    await coordinator.next(fake.panel, id);
    const run = { code: '1', at: '2020-01-01T00:00:00Z' };
    const metadata = { ...ANSWERED.metadata, [RUN_KEY]: run };
    notebookOf('data/checks/chile.ipynb').cells = [
      { ...ANSWERED, metadata } as any
    ];
    const finding = { task: 'Chile', finding: 'Yes', needs_look: false };
    await expect(coordinator.finish(fake.panel, id, finding)).rejects.toThrow(
      'No code has run since you took the task "Chile"'
    );
  });

  describe('messages', () => {
    const tell = (task: string, text: string): string[] =>
      coordinator.tell(fake.panel, id, { task, text });

    beforeEach(async () => {
      writeWorkLimits(fake.notebook, id, {});
      await coordinator.next(fake.panel, id);
      await coordinator.next(fake.panel, id);
    });

    it('reach the agent of another task with its next call', () => {
      tell('Chile', 'Check 2015');
      expect(tell('Peru', 'I did')).toEqual(['Chile: Check 2015']);
    });

    it('reach an agent once', () => {
      tell('Chile', 'Check 2015');
      tell('Peru', 'I did');
      expect(tell('Peru', 'Again')).toEqual([]);
    });

    it('reach an agent when the clock of an earlier message was ahead', () => {
      const later = Date.now() + 60_000;
      const now = jest.spyOn(Date, 'now').mockReturnValue(later);
      tell('Chile', 'Check 2015');
      now.mockRestore();
      tell('Peru', 'I did');
      tell('Chile', 'And 2016');
      expect(tell('Peru', 'Now both')).toEqual(['Chile: And 2016']);
    });

    it('reach an agent that starts later', async () => {
      tell('Chile', 'Check 2015');
      expect(await coordinator.next(fake.panel, id)).toMatchObject({
        messages: ['Chile: Check 2015']
      });
    });

    it('of the person can be for some tasks only', () => {
      reopenTasks(fake.notebook, id, [], 'Leave 2015 out', true, ['Peru']);
      expect([tell('Chile', 'a'), tell('Peru', 'b')]).toEqual([
        [],
        ['The person: Leave 2015 out', 'Chile: a']
      ]);
    });

    it('of the person are not given once the person took them back', async () => {
      writeTask(fake.notebook, id, 'Peru', { state: 'done', finding: 'Yes' });
      reopenTasks(fake.notebook, id, ['Peru'], 'Leave 2015 out');
      expect(tell('Chile', 'a')).toEqual(['The person: Leave 2015 out']);
      undoRequest(fake.notebook, id, requestsOf(answer())[0]);
      expect(await coordinator.next(fake.panel, id)).toMatchObject({
        task: 'Iran',
        messages: ['Chile: a']
      });
    });

    it('note when an agent read them', () => {
      jest.useFakeTimers({ now: Date.parse('2030-01-01T10:00Z') });
      tell('Chile', 'Check 2015');
      jest.setSystemTime(Date.parse('2030-01-01T10:05Z'));
      tell('Peru', 'I did');
      jest.useRealTimers();
      const { read_at } = readTasks(answer())[1];
      expect(read_at).toEqual(['2030-01-01T10:05:00.000Z']);
    });

    it('note no time before a message from a clock that was ahead', () => {
      jest.useFakeTimers({ now: Date.parse('2030-01-01T10:05Z') });
      tell('Chile', 'Check 2015');
      jest.setSystemTime(Date.parse('2030-01-01T10:00Z'));
      tell('Peru', 'I did');
      jest.useRealTimers();
      const { read_at } = readTasks(answer())[1];
      expect(read_at).toEqual(['2030-01-01T10:05:00.000Z']);
    });

    describe('that name other tasks', () => {
      const named = (lists: INamedTasks): INamedTasks => {
        const message = { task: 'Peru', text: 'I keep it', ...lists };
        coordinator.tell(fake.panel, id, message);
        const { follows, disagrees_with } = messagesOf(answer()).pop()!;
        return { follows, disagrees_with };
      };

      beforeEach(() => {
        tell('Chile', 'Check 2015');
        tell('Peru', 'I did');
      });

      it('keep the names', () => {
        expect(named({ follows: ['Chile'] }).follows).toEqual(['Chile']);
      });

      it('take the ID of a task', () => {
        const { follows } = named({ follows: [`${id}/Chile`] });
        expect(follows).toEqual(['Chile']);
      });

      it('take a name in another case', () => {
        expect(named({ follows: ['CHILE'] }).follows).toEqual(['Chile']);
      });

      it.each([
        ['is not a task', 'Cuba'],
        ['is their own task', 'Peru'],
        ['is of an agent that wrote no message', 'Iran']
      ])('leave out a name that %s', (_, name) => {
        expect(named({ follows: [name] }).follows).toBeUndefined();
      });

      it('leave out their own task after another message', () => {
        tell('Chile', 'And 2016');
        tell('Peru', 'I did both');
        expect(named({ follows: ['Peru'] }).follows).toBeUndefined();
      });

      it('leave out a task whose message the agent has not read', () => {
        const message = { task: 'Chile', text: 'Me too', follows: ['Peru'] };
        writeMessage(fake.notebook, id, { task: 'Peru', text: 'And 2016' });
        writeTask(fake.notebook, id, 'Chile', { state: 'working' });
        coordinator.tell(fake.panel, id, message);
        expect(messagesOf(answer()).pop()!.follows).toBeUndefined();
      });

      it('disagree with a task that is in both lists', () => {
        const both = { follows: ['Chile'], disagrees_with: ['Chile'] };
        expect(named(both)).toEqual({ disagrees_with: ['Chile'] });
      });
    });

    it('come from the person too', async () => {
      reopenTasks(fake.notebook, id, [], 'Leave 2015 out');
      expect(await coordinator.next(fake.panel, id)).toMatchObject({
        messages: ['The person: Leave 2015 out']
      });
    });
  });

  it('gives the earlier finding of a task that the person asked for again', async () => {
    await coordinator.next(fake.panel, id);
    writeTask(fake.notebook, id, 'Chile', { state: 'done', finding: 'Yes' });
    reopenTasks(fake.notebook, id, ['Chile'], 'Leave 2015 out');
    expect(await coordinator.next(fake.panel, id)).toMatchObject({
      task: 'Chile',
      earlier_finding: 'Yes'
    });
  });

  describe('with tasks as cells', () => {
    let where: TasksWhereSetting;
    let language: string | null;

    const split = (more: Partial<ISplitRequest> = {}): Promise<ISplitResult> =>
      coordinator.split(fake.panel, {
        question: 'Does it agree?',
        instructions: 'Compare {task}.',
        tasks: ['Chile', 'Peru'],
        where: 'cells',
        folder: 'economies',
        ...more
      });
    const finish = (task = 'Chile'): Promise<unknown> => {
      const finding = { task, finding: 'Yes', needs_look: false };
      return coordinator.finish(fake.panel, id, finding);
    };
    const run = (name: string, at: string): void => {
      const place = { question: id, name };
      const { code } = writeAnswer(fake.notebook, {
        question: name,
        cells: ['1'],
        record: { id: taskId(place), assumes: [], task: place },
        fold: true
      }).answer;
      code[0].setOutputs([value('1')]);
      code[0].setMetadata(RUN_KEY, { code: hashOf('1'), at });
    };

    beforeEach(async () => {
      where = 'agent';
      language = 'python';
      coordinator = new Coordinator({
        contents: contents as any,
        read: async path => notebookOf(path),
        where: () => where,
        language: async () => language
      });
      ({ question_id: id } = await split());
    });

    describe('that an agent double-checks', () => {
      const texts = { Chile: '3 of 7', Peru: '4 of 7' };
      const names = async (after?: string): Promise<string[]> => {
        const page = await coordinator.findings(fake.panel, id, after);
        return page.findings.map(({ task_id }) => task_id.split('/')[1]);
      };
      const setOutput = (name: string, output: IOutput): void => {
        const place = taskId({ question: id, name });
        const { code } = findAnswer(fake.notebook, place)!;
        code[0].setOutputs([output]);
      };

      beforeEach(() => {
        for (const [name, text] of Object.entries(texts)) {
          run(name, '2026-01-01T10:00:00Z');
          setOutput(name, value(text));
          const finding = `It is ${text}`;
          writeTask(fake.notebook, id, name, { state: 'done', finding });
        }
      });

      it('gives each finding with its output', async () => {
        expect(await coordinator.findings(fake.panel, id)).toEqual({
          findings: Object.entries(texts).map(([name, output]) => ({
            task_id: `${id}/${name}`,
            finding: `It is ${output}`,
            output
          })),
          left: 0
        });
      });

      it('goes on after the last task of the agent', async () => {
        expect(await names('Chile')).toEqual(['Peru']);
      });

      it('gives long outputs in several pages', async () => {
        const finding = 'x'.repeat(40_000);
        writeTask(fake.notebook, id, 'Chile', { state: 'done', finding });
        const page = await coordinator.findings(fake.panel, id);
        expect(page).toMatchObject({ left: 1, after: 'Chile' });
      });

      it('leaves out a finding with only a chart', async () => {
        const data = { 'image/png': 'AAAA' };
        setOutput('Chile', { output_type: 'display_data', data, metadata: {} });
        expect(await names()).toEqual(['Peru']);
      });

      it('counts only the findings that the agent got', async () => {
        await coordinator.findings(fake.panel, id, 'Chile');
        expect(doubleCheckOf(answer())?.findings).toBe(1);
      });
    });

    it('gives the agent the ID of its task instead of a notebook', async () => {
      const task = await coordinator.next(fake.panel, id);
      expect(task).toMatchObject({ task_id: `${id}/Chile` });
      expect(task).not.toHaveProperty('notebook');
    });

    it('writes no folder', () => {
      expect([...contents.files.keys()]).toEqual([
        'data/checks',
        'data/economies.csv'
      ]);
    });

    it('keeps the finding of a task whose cells ran', async () => {
      await coordinator.next(fake.panel, id);
      run('Chile', '2999-01-01T00:00:00Z');
      await finish();
      expect(readTasks(answer())[0].finding).toBe('Yes');
    });

    it('keeps the tasks that an agent follows in its finding', async () => {
      await coordinator.next(fake.panel, id);
      coordinator.tell(fake.panel, id, { task: 'Chile', text: 'Keep 2015' });
      await coordinator.next(fake.panel, id);
      run('Peru', '2999-01-01T00:00:00Z');
      const finding = { task: 'Peru', finding: 'Kept', needs_look: false };
      const lists = { follows: ['Chile', 'Cuba'], disagrees_with: [] };
      await coordinator.finish(fake.panel, id, { ...finding, ...lists });
      expect(readTasks(answer())[1].follows).toEqual(['Chile']);
    });

    it('leaves the option of a task open that is done again', async () => {
      const done = async (task: string, own = task): Promise<void> => {
        await coordinator.next(fake.panel, id, task);
        run(task, '2999-01-01T00:00:00Z');
        await finish(own);
      };
      await done('Chile');
      await done('Peru');
      const options = [
        { text: 'mean', tasks: ['Chile'] },
        { text: 'median', tasks: ['Peru'] }
      ];
      writeOptions(fake.notebook, id, { options });
      reopenTasks(fake.notebook, id, ['Chile'], 'Use the median');
      await done('Chile', 'Chile~2');
      expect(optionsOf(answer())).toEqual([]);
    });

    it('saves the table before it reports that the last task is done', async () => {
      for (const task of ['Chile', 'Peru']) {
        await coordinator.next(fake.panel, id);
        run(task, '2999-01-01T00:00:00Z');
        await finish(task);
      }
      expect(contents.files.get('data/economies.csv').content).toContain(
        'Peru,FALSE,,Yes'
      );
    });

    it('accepts the ID of a task as its name', async () => {
      await coordinator.next(fake.panel, id);
      run('Chile', '2999-01-01T00:00:00Z');
      await finish(`${id}/Chile`);
      expect(readTasks(answer())[0].state).toBe('done');
    });

    it('refuses the finding of a task whose code failed', async () => {
      await coordinator.next(fake.panel, id);
      run('Chile', '2999-01-01T00:00:00Z');
      const [cell] = findAnswer(fake.notebook, `${id}/Chile`)!.code;
      cell.setOutputs([failure('KeyError')]);
      await expect(finish()).rejects.toThrow('failed: KeyError');
    });

    it('refuses a finding for a task that the person asked for again', async () => {
      await coordinator.next(fake.panel, id);
      run('Chile', '2999-01-01T00:00:00Z');
      await finish();
      reopenTasks(fake.notebook, id, ['Chile'], 'Use the median');
      await expect(finish()).rejects.toThrow(
        'asked for the task "Chile" again'
      );
    });

    it('refuses a finding when no cell of the task ran since', async () => {
      await coordinator.next(fake.panel, id);
      run('Chile', '2020-01-01T00:00:00Z');
      await expect(finish()).rejects.toThrow('No code has run since');
    });

    it('refuses a kernel of another language', async () => {
      language = 'R';
      await expect(split()).rejects.toThrow('this notebook has R');
    });

    it('refuses a setup with the variable task in a language without it', async () => {
      language = 'bash';
      await expect(
        split({ where: 'notebooks', setup: 'grep "$task" data.csv' })
      ).rejects.toThrow('Write {task} in it');
    });

    it('refuses more tasks than a notebook can show', async () => {
      const tasks = Array.from({ length: 41 }, (_, i) => `Region ${i}`);
      await expect(split({ tasks })).rejects.toThrow('too many');
    });

    it('uses notebooks when the person prefers them', async () => {
      where = 'notebooks';
      await expect(split()).rejects.toThrow('where="notebooks"');
    });

    it('uses cells when the person prefers them', async () => {
      where = 'cells';
      await expect(split({ where: 'notebooks' })).rejects.toThrow(
        'where="cells"'
      );
    });

    it('uses notebooks when the kernel does not support tasks as cells', async () => {
      where = 'cells';
      language = 'R';
      const { where: used } = await split({ where: 'notebooks' });
      expect(used).toBe('notebooks');
    });
  });

  it('refuses a task in two options of a choice', () => {
    const options = [
      { text: 'a', tasks: ['Chile'] },
      { text: 'b', tasks: ['Chile', 'Peru'] }
    ];
    expect(() =>
      coordinator.showDifferences(fake.panel, id, { options })
    ).toThrow('in two options');
  });

  it('refuses options that leave out a task with a finding', () => {
    ['Chile', 'Peru', 'Iran'].forEach(name =>
      writeTask(fake.notebook, id, name, { state: 'done', finding: 'Yes' })
    );
    const options = [
      { text: 'a', tasks: ['Chile'] },
      { text: 'b', tasks: ['Peru'] }
    ];
    expect(() =>
      coordinator.showDifferences(fake.panel, id, { options })
    ).toThrow('in no option: Iran');
  });

  describe('with the levels of the findings', () => {
    const rating = { critical: ['Chile'], look: [], note: ['Peru'], why: 'a' };
    const rate =
      (change: Partial<IRating> = {}) =>
      (): void =>
        coordinator.rate(fake.panel, id, { ...rating, ...change });

    beforeEach(() =>
      ['Chile', 'Peru', 'Iran'].forEach(name =>
        writeTask(fake.notebook, id, name, {
          state: 'done',
          finding: 'Yes',
          look: name !== 'Iran'
        })
      )
    );

    it('keeps them', () => {
      rate()();
      expect(readTasks(answer()).map(({ level }) => level)).toEqual([
        'critical',
        'note',
        undefined
      ]);
    });

    it('takes the ID of a task', () => {
      rate({ critical: [`${id}/Chile`] })();
      expect(readTasks(answer())[0].level).toBe('critical');
    });

    it('refuses a task with two levels', () => {
      expect(rate({ look: ['Chile'] })).toThrow('has two levels');
    });

    it('refuses levels that leave out a finding', () => {
      expect(rate({ note: [] })).toThrow('have no level: Peru');
    });

    it('refuses a finding that does not need a look', () => {
      expect(rate({ look: ['Iran'] })).toThrow('needs_look=false');
    });
  });

  it('tells an agent that the person stopped the work', async () => {
    haltTasks(fake.notebook, id);
    expect(await coordinator.next(fake.panel, id)).toEqual({
      held: true,
      halted: true
    });
  });

  it('refuses more work on a task that the person stopped', async () => {
    await coordinator.next(fake.panel, id);
    haltTasks(fake.notebook, id);
    expect(() => coordinator.requireGoingOn(fake.panel, id, 'Chile')).toThrow(
      'The person stopped the work'
    );
  });

  it('lets an agent go on with a task after the person starts it again', async () => {
    haltTasks(fake.notebook, id);
    writeWorkLimits(fake.notebook, id, {});
    await coordinator.next(fake.panel, id);
    expect(() =>
      coordinator.requireGoingOn(fake.panel, id, 'Chile')
    ).not.toThrow();
  });

  it('keeps a dispute in the notebook of a task', async () => {
    await coordinator.next(fake.panel, id);
    const { cells } = notebookOf('data/checks/chile.ipynb');
    cells.push(ANSWERED as any);
    const finding = { task: 'Chile', finding: 'Yes', needs_look: false };
    await coordinator.finish(fake.panel, id, finding);
    const source = '> Disputed by Codex: Wrong rows <!-- dispute open -->';
    cells.push({ cell_type: 'markdown', source, metadata: {} });
    await coordinator.checkTaskNotebook(fake.panel, id, 'Chile');
    expect(readTasks(answer())[0].disputes).toHaveLength(1);
  });

  it('gives the other findings when the notebook of a task is gone', async () => {
    const finding = { state: 'done' as const, finding: 'Yes' };
    writeTask(fake.notebook, id, 'Chile', finding);
    writeTask(fake.notebook, id, 'Peru', finding);
    contents.files.set('data/checks/peru.ipynb', {
      content: { cells: [ANSWERED] }
    });
    const report = jest.spyOn(console, 'error').mockReturnValue();
    const page = await coordinator.findings(fake.panel, id);
    report.mockRestore();
    expect(page.findings.map(({ task_id }) => task_id)).toEqual([`${id}/Peru`]);
  });

  it('refuses a finding that the notebook does not show', async () => {
    await coordinator.next(fake.panel, id);
    const finding = { task: 'Chile', finding: 'Yes', needs_look: false };
    await expect(coordinator.finish(fake.panel, id, finding)).rejects.toThrow(
      'no answer with an output'
    );
  });

  it('keeps a finding', async () => {
    await coordinator.next(fake.panel, id);
    notebookOf('data/checks/chile.ipynb').cells.push(ANSWERED as any);
    const finding = { task: 'Chile', finding: 'Yes', needs_look: true };
    await coordinator.finish(fake.panel, id, finding);
    expect(readTasks(answer())[0]).toMatchObject({
      state: 'done',
      finding: 'Yes',
      look: true
    });
  });
});
