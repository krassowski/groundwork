import './silenceYjsWarning';

import type { ITask, ITasksRequest } from '../tasks';
import {
  messagesOf,
  noteTold,
  readTasks,
  requestsOf,
  stopTask,
  workLimitsOf,
  writeSplit,
  writeTask,
  writeWorkLimits
} from '../tasks';
import { findAnswer } from '../cells';
import { TaskActions } from '../taskActions';
import { FakePanel } from './fakes';

describe('TaskActions', () => {
  let fake: FakePanel;
  let id: string;
  let actions: TaskActions;
  let copied: string[];
  const onStop = jest.fn();
  const saveFindings = jest.fn();
  const stopCode = jest.fn(() => false);
  const stopAnswer = jest.fn();
  const askForAgents = jest.fn(async () => undefined);
  const updateRequest = jest.fn(async () => undefined);
  const chats = { isAvailable: true };
  const prompts = { askForAgents, chats, updateRequest };

  const tasks = (): ITask[] => readTasks(findAnswer(fake.notebook, id)!);
  const request = (): ITasksRequest =>
    requestsOf(findAnswer(fake.notebook, id)!)[0];

  beforeEach(() => {
    jest.clearAllMocks();
    chats.isAvailable = true;
    copied = [];
    fake = new FakePanel();
    const split = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru', 'Iran', 'Cuba'],
      folder: 'b'
    };
    ({ id } = writeSplit(fake.notebook, split, 'b', 1));
    for (const name of ['Chile', 'Peru']) {
      writeTask(fake.notebook, id, name, { state: 'done', finding: 'Yes' });
    }
    actions = new TaskActions(fake.panel, id, {
      answers: { stop: stopAnswer } as any,
      copy: async text => {
        copied.push(text);
      },
      onStop,
      prompts: prompts as any,
      saveFindings,
      stopTask: stopCode
    });
  });

  describe('reopen', () => {
    it('asks for agents only for its tasks when the others have to wait', async () => {
      await actions.reopen(['Peru'], 'Look again', { keepLimit: true });
      expect(askForAgents).toHaveBeenCalledWith(fake.panel, id, ['Peru']);
      expect(workLimitsOf(findAnswer(fake.notebook, id)!).limit).toBe(1);
    });

    it('asks for agents for all tasks that wait otherwise', async () => {
      await actions.reopen(['Peru'], 'Look again');
      expect(askForAgents).toHaveBeenCalledWith(fake.panel, id, undefined);
    });

    it('gives the message only to some tasks', async () => {
      const to = ['Peru', 'Iran'];
      await actions.reopen(['Peru'], 'Look again', { to });
      expect(messagesOf(findAnswer(fake.notebook, id)!)).toMatchObject([
        { text: 'Look again', to }
      ]);
    });

    it('asks for no agent for a message without a task', async () => {
      await actions.reopen([], 'Leave 2015 out', { keepLimit: true });
      expect(askForAgents).not.toHaveBeenCalled();
    });
  });

  describe('for a task that an agent works on', () => {
    beforeEach(() =>
      writeTask(fake.notebook, id, 'Iran', { state: 'working' })
    );

    it('saves that the person stopped it', () => {
      actions.stop('Iran');
      expect(saveFindings).toHaveBeenCalled();
    });

    it('tells the server that the person stopped it', () => {
      actions.stop('Iran');
      expect(onStop).toHaveBeenCalled();
    });

    it('tells the server that it goes on', async () => {
      actions.stop('Iran');
      onStop.mockClear();
      await actions.resume('Iran');
      expect(onStop).toHaveBeenCalled();
    });

    it('saves that it goes on', async () => {
      actions.stop('Iran');
      saveFindings.mockClear();
      await actions.resume('Iran');
      expect(saveFindings).toHaveBeenCalled();
    });
  });

  describe('stopAll', () => {
    const openRequest = jest.fn((): object | undefined => undefined);
    const stopAgent = jest.fn();

    beforeEach(() => {
      Object.assign(prompts, { openRequest, stop: stopAgent });
      for (const name of ['Iran', 'Cuba']) {
        writeTask(fake.notebook, id, name, { state: 'working' });
      }
    });

    it('stops the code of each agent at work', () => {
      actions.stopAll();
      const stopped = stopCode.mock.calls as unknown as [any, string, ITask][];
      expect(stopped.map(([, , { name }]) => name)).toEqual(['Iran', 'Cuba']);
    });

    it('stops the agent of the chat', () => {
      actions.stopAll();
      expect(stopAgent).toHaveBeenCalledWith(fake.panel, id);
    });

    it('stops only the agent that double-checks the findings', () => {
      openRequest.mockReturnValueOnce({ double_checks: 2 });
      actions.stopAll();
      expect(tasks().map(({ state }) => state)).toContain('working');
    });
  });

  it('lets agents take the tasks again after a stop', async () => {
    writeWorkLimits(fake.notebook, id, { limit: 2, halted: true });
    await actions.start();
    const { limit, halted } = workLimitsOf(findAnswer(fake.notebook, id)!);
    expect([limit, halted]).toEqual([undefined, undefined]);
  });

  it('does not stop the code of a task that is done', () => {
    actions.stop('Chile');
    expect(stopCode).not.toHaveBeenCalled();
  });

  it('takes a request back out of the chat too', async () => {
    await actions.reopen(['Peru'], 'Look again');
    actions.undoRequest(request());
    expect(tasks()[1].state).toBe('done');
    expect(updateRequest).toHaveBeenCalledWith(fake.panel, id, ['Peru']);
  });

  it('takes one task of a request back out of the chat too', async () => {
    await actions.reopen(['Chile', 'Peru'], 'Look again');
    actions.undo('Peru');
    expect(request().tasks).toEqual(['Chile']);
    expect(updateRequest).toHaveBeenCalledWith(fake.panel, id, ['Peru']);
  });

  describe('without a chat', () => {
    beforeEach(() => {
      chats.isAvailable = false;
    });

    it('copies a request with the tasks of the one before', async () => {
      writeTask(fake.notebook, id, 'Iran', { state: 'working' });
      stopTask(fake.notebook, id, 'Iran');
      noteTold(fake.notebook, id, 'Iran');
      await actions.reopen(['Peru'], 'Look again', { keepLimit: true });
      await actions.resume('Iran');
      expect(copied.pop()).toContain('Go on with the tasks "Peru", "Iran" of');
    });

    it('copies no request after the person took one back', async () => {
      await actions.reopen(['Peru'], 'Look again');
      actions.undoRequest(request());
      expect(copied).toHaveLength(1);
    });
  });
});
