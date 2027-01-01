import './silenceYjsWarning';

import { Notification } from '@jupyterlab/apputils';
import { nullTranslator } from '@jupyterlab/translation';
import { CommandRegistry } from '@lumino/commands';
import type { IDisposable } from '@lumino/disposable';

import { addTaskCommands, TaskCommands } from '../taskCommands';
import type { ITask } from '../tasks';
import { stopTask, taskNamed, writeSplit, writeTask } from '../tasks';
import { FakePanel } from './fakes';

describe('the commands for a task', () => {
  let fake: FakePanel;
  let id: string;
  let commands: CommandRegistry;
  let added: IDisposable;
  let lastSign: number;
  let unasked: string[];
  /** What the person right-clicks. */
  let target: HTMLElement | undefined;
  const chats = { isAvailable: true };
  const askForAgents = jest.fn(async () => undefined);
  const openTask = jest.fn();
  const showFinding = jest.fn();
  const showMessages = jest.fn();
  const stopCode = jest.fn(() => false);

  const click = (name: string): void => {
    const row = document.createElement('li');
    row.className = 'groundwork-task-row';
    row.dataset.notebook = fake.path;
    row.dataset.question = id;
    const button = document.createElement('button');
    button.dataset.task = name;
    row.append(button);
    target = row;
  };
  const clickTile = (name: string, init: MouseEventInit = {}): MouseEvent => {
    const question = document.createElement('div');
    question.dataset.question = id;
    target = document.createElement('button');
    target.className = 'groundwork-tile';
    target.dataset.task = name;
    question.append(target);
    fake.node.append(question);
    document.body.append(fake.node);
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      ...init
    });
    target.dispatchEvent(event);
    return event;
  };
  const task = (name: string): ITask => taskNamed(fake.notebook, id, name)!;
  const shown = (): string[] =>
    Object.values(TaskCommands).filter(each => commands.isVisible(each));
  /** The commands that change the work on the task. */
  const actions = (): string[] => {
    const { stop, resume, askAgain, release } = TaskCommands;
    const all: string[] = [stop, resume, askAgain, release];
    return shown().filter(each => all.includes(each));
  };

  beforeEach(() => {
    jest.clearAllMocks();
    chats.isAvailable = true;
    lastSign = Date.now();
    unasked = [];
    target = undefined;
    fake = new FakePanel(null, 'work/a.ipynb');
    const split = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru', 'Iran'],
      folder: 'b'
    };
    ({ id } = writeSplit(fake.notebook, split, 'b'));
    writeTask(fake.notebook, id, 'Chile', { state: 'working' });
    writeTask(fake.notebook, id, 'Peru', { state: 'done', finding: 'Yes' });
    commands = new CommandRegistry();
    added = addTaskCommands({
      app: {
        commands,
        contextMenuHitTest: (isIt: (node: HTMLElement) => boolean) =>
          target && isIt(target) ? target : undefined
      } as any,
      tracker: {
        find: (isIt: (panel: unknown) => boolean) => [fake.panel].find(isIt)
      } as any,
      viewOptions: () =>
        ({
          lastSign: () => lastSign,
          onStop: () => undefined,
          openTask,
          prompts: { askForAgents, chats, unaskedTasks: () => unasked },
          copy: async () => undefined,
          saveFindings: () => undefined,
          showMessages,
          stopTask: stopCode
        }) as any,
      showFinding,
      trans: nullTranslator.load('whybook_groundwork')
    });
  });

  afterEach(() => added.dispose());

  it('are not in the menu of anything else', () => {
    expect(shown()).toEqual([]);
  });

  it('are not in the menu of a question that was deleted', () => {
    click('Chile');
    fake.notebook.deleteCell(0);
    expect(shown()).toEqual([]);
  });

  it('stop or replace an agent at work', () => {
    click('Chile');
    expect(actions()).toEqual([TaskCommands.stop, TaskCommands.release]);
  });

  it('do not change the work on a task that is done', () => {
    click('Peru');
    expect(actions()).toEqual([]);
  });

  it('do not change a task that agents will take', () => {
    click('Iran');
    expect(actions()).toEqual([]);
  });

  it('ask again for an agent that no request asks for', () => {
    unasked = ['Iran'];
    click('Iran');
    expect(actions()).toEqual([TaskCommands.askAgain]);
  });

  it('only replace an agent that gives no sign', () => {
    writeTask(fake.notebook, id, 'Chile', {
      state: 'working',
      started: '2026-01-01T00:00:00Z'
    });
    lastSign = 0;
    click('Chile');
    expect(actions()).toEqual([TaskCommands.release]);
  });

  it('resume a task that the person stopped', () => {
    stopTask(fake.notebook, id, 'Chile');
    click('Chile');
    expect(actions()).toEqual([TaskCommands.resume]);
  });

  it('have no notebook for a task that no agent has started', () => {
    click('Iran');
    expect(commands.isVisible(TaskCommands.openNotebook)).toBe(false);
  });

  it('stop the agent', async () => {
    click('Chile');
    await commands.execute(TaskCommands.stop);
    expect(task('Chile').state).toBe('stopped');
  });

  it('do not stop an agent that finished while the menu was open', async () => {
    click('Chile');
    writeTask(fake.notebook, id, 'Chile', { state: 'done', finding: 'No' });
    await commands.execute(TaskCommands.stop);
    expect(stopCode).not.toHaveBeenCalled();
  });

  it('ask for another agent', async () => {
    click('Chile');
    await commands.execute(TaskCommands.release);
    expect(askForAgents).toHaveBeenCalledWith(fake.panel, id, ['Chile']);
  });

  it('go to the finding below the question', async () => {
    click('Peru');
    await commands.execute(TaskCommands.show);
    expect(showFinding).toHaveBeenCalledWith(fake.panel, id, 'Peru');
  });

  it('go to the agent in the tab of all agents', async () => {
    click('Peru');
    await commands.execute(TaskCommands.showOverTime);
    expect(showMessages).toHaveBeenCalledWith(fake.panel, id, {
      task: 'Peru'
    });
  });

  describe('for a tile', () => {
    const entries = (): (string | null)[] =>
      [
        ...document.querySelectorAll(
          '.lm-Menu-item[data-type="command"]:not(.lm-mod-hidden) .lm-Menu-itemLabel'
        )
      ].map(each => each.textContent);

    afterEach(() => fake.node.remove());

    it('are in a menu of their own', () => {
      clickTile('Chile');
      expect(entries()).toEqual([
        'Show Below the Question',
        'Show the Agents over Time',
        'Open Its Notebook',
        'Stop This Agent',
        'Let Another Agent Take It'
      ]);
    });

    it('leave Shift to the menu of the browser', () => {
      const { defaultPrevented } = clickTile('Chile', { shiftKey: true });
      expect([defaultPrevented, entries()]).toEqual([false, []]);
    });
  });

  it('tell that the request is copied when there is no chat', async () => {
    chats.isAvailable = false;
    const info = jest.spyOn(Notification, 'info').mockReturnValue('');
    click('Chile');
    await commands.execute(TaskCommands.release);
    expect(info).toHaveBeenCalledWith(expect.stringContaining('Copied'));
  });
});
