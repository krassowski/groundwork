import './silenceYjsWarning';

import type { IRestorer } from '@jupyterlab/statedb';
import { nullTranslator } from '@jupyterlab/translation';
import { CommandRegistry } from '@lumino/commands';
import { MessageLoop } from '@lumino/messaging';
import { Signal } from '@lumino/signaling';
import { Widget } from '@lumino/widgets';

import { AutoStart } from '../autoStart';
import { agentsIcon } from '../icons';
import { addMessagesTab, MessagesTab } from '../messagesTab';
import type { MessagesWidget } from '../messagesWidget';
import { FakePanel } from './fakes';
import { at, Talk } from './talk';

const SHOW = 'groundwork:show-messages';

describe('the agents of a question', () => {
  let talk: Talk;
  let fake: FakePanel;
  let commands: CommandRegistry;
  let shell: { add: jest.Mock; activateById: jest.Mock };
  let restore: jest.Mock;
  let open: ReturnType<typeof addMessagesTab>;
  let changed: Signal<object, void>;
  let showFinding: jest.Mock;
  let showList: jest.Mock;
  /** Whether the side bar has the list of the agents. */
  let hasList: boolean;
  let lastSign: number;
  /** The tasks that wait although no agent has a request for them. */
  let unasked: string[];
  /** What the agent of the chat does with a request about the question. */
  let state: object | null;

  const add = (hasTabs = true): void => {
    commands = new CommandRegistry();
    shell = { add: jest.fn(), activateById: jest.fn() };
    restore = jest.fn();
    const chats = { isAvailable: true, state: () => state };
    const options: any = {
      answers: { changed },
      autoStart: new AutoStart(() => 0),
      lastSign: () => lastSign,
      openPanels: () => [fake.panel],
      prompts: {
        changed,
        chats,
        problem: () => null,
        unaskedTasks: () => unasked
      },
      settings: () => ({ agentsPanel: hasList }),
      trans: nullTranslator.load('whybook_groundwork')
    };
    open = addMessagesTab({
      app: { commands, shell } as any,
      tracker: {
        currentWidget: fake.panel,
        restored: Promise.resolve(),
        find: (isIt: (panel: unknown) => boolean) => [fake.panel].find(isIt)
      } as any,
      restorer: { restore } as unknown as any,
      palette: null,
      hasTabs,
      questionIn: () => talk.id,
      load: async () => options,
      showFinding,
      showAnswer: () => undefined,
      showList,
      trans: options.trans
    });
  };
  const tabs = (): MessagesTab[] => shell.add.mock.calls.map(([tab]) => tab);
  /** Lets the page add a tab and load its content. */
  const settle = (): Promise<void> =>
    new Promise(resolve => setTimeout(resolve, 20));
  const show = async (tab: MessagesTab): Promise<void> => {
    Widget.attach(tab, document.body);
    await settle();
  };

  beforeEach(() => {
    talk = new Talk();
    fake = new FakePanel(null, 'work/years.ipynb');
    fake.notebook = talk.notebook;
    changed = new Signal({});
    showFinding = jest.fn();
    showList = jest.fn();
    hasList = true;
    lastSign = Date.now();
    unasked = [];
    state = null;
    add();
  });

  afterEach(() => tabs().forEach(tab => tab.dispose()));

  it('are in a tab with the name of the notebook', async () => {
    open(fake.panel, talk.id);
    await settle();
    expect(tabs()[0].title.label).toBe('Agents: years.ipynb');
  });

  it('are in a tab with the icon of the list of agents', async () => {
    open(fake.panel, talk.id);
    await settle();
    expect(tabs()[0].title.icon).toBe(agentsIcon);
  });

  it('have the question in the tooltip of their tab', async () => {
    open(fake.panel, talk.id);
    await settle();
    expect(tabs()[0].title.caption).toBe(
      'The agents for "Which years stay?" in work/years.ipynb, and their messages'
    );
  });

  it('have a new name with the notebook', async () => {
    open(fake.panel, talk.id);
    await settle();
    fake.path = 'work/all.ipynb';
    fake.pathChanged.emit(fake.path);
    expect(tabs()[0].title.label).toBe('Agents: all.ipynb');
  });

  it('have one tab', async () => {
    open(fake.panel, talk.id);
    await settle();
    await show(tabs()[0]);
    open(fake.panel, talk.id, { task: 'Greece' });
    await settle();
    expect(tabs()).toHaveLength(1);
  });

  it('are in the page again after its layout left out the tab', async () => {
    open(fake.panel, talk.id);
    await settle();
    const [tab] = tabs();
    await show(tab);
    Widget.detach(tab);
    open(fake.panel, talk.id);
    await settle();
    expect(tabs().map(({ id }) => id)).toEqual([tab.id, tab.id]);
  });

  it('are beside the notebook when the page has no tabs', async () => {
    add(false);
    open(fake.panel, talk.id);
    await settle();
    expect(shell.add).toHaveBeenCalledWith(expect.any(MessagesTab), 'right', {
      type: 'Agents over Time'
    });
  });

  it('close after the notebook', async () => {
    open(fake.panel, talk.id);
    await settle();
    fake.disposed.emit();
    await settle();
    expect(tabs()[0].isDisposed).toBe(true);
  });

  it('are loaded only when the person looks at them', async () => {
    open(fake.panel, talk.id);
    await settle();
    expect(tabs()[0].widgets).toHaveLength(0);
  });

  it('have the focus while they load', async () => {
    open(fake.panel, talk.id);
    await settle();
    const [tab] = tabs();
    Widget.attach(tab, document.body);
    MessageLoop.sendMessage(tab, Widget.Msg.ActivateRequest);
    expect(document.activeElement).toBe(tab.node);
  });

  it('are the ones of the notebook in front for the command', async () => {
    await commands.execute(SHOW);
    expect(tabs()[0].question).toBe(talk.id);
  });

  describe('after a reload of the page', () => {
    /** What the page keeps of an open tab. */
    const kept = (tab: MessagesTab): any => {
      const [, options] = restore.mock.calls[0] as [
        unknown,
        IRestorer.IOptions<MessagesTab>
      ];
      return (options.args as (tab: MessagesTab) => object)(tab);
    };

    it('are open again', async () => {
      open(fake.panel, talk.id);
      await settle();
      const args = kept(tabs()[0]);
      add();
      await commands.execute(SHOW, args);
      expect(tabs()).toHaveLength(1);
    });

    it('do not open a notebook that the person closed', async () => {
      const args = { notebook: 'closed.ipynb', question_id: talk.id };
      await expect(commands.execute(SHOW, args)).rejects.toThrow(
        'closed.ipynb is not open.'
      );
    });

    it('close when the question is gone', async () => {
      await commands.execute(SHOW, {
        notebook: 'work/years.ipynb',
        question_id: 'gone'
      });
      const [tab] = tabs();
      await show(tab);
      expect(tab.isDisposed).toBe(true);
    });
  });

  describe('with a page that has a size', () => {
    beforeEach(() => {
      jest.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    });

    afterEach(() => jest.restoreAllMocks());

    const shown = async (): Promise<HTMLElement> => {
      open(fake.panel, talk.id);
      await settle();
      await show(tabs()[0]);
      await settle();
      return tabs()[0].node;
    };

    const link = async (words: string): Promise<HTMLElement | undefined> =>
      [...(await shown()).querySelectorAll('button')].find(
        each => each.textContent === words
      );

    it('go to the list of all agents', async () => {
      (await link('List of agents'))!.click();
      expect(showList).toHaveBeenCalled();
    });

    it('do not go to a list that the person turned off', async () => {
      hasList = false;
      expect(await link('List of agents')).toBeUndefined();
    });

    it('go to the findings that need a look', async () => {
      talk.write('Peru', { look: true });
      (await link('Show it in the notebook'))!.click();
      expect(showFinding).toHaveBeenCalledWith(fake.panel, talk.id, {
        filter: 'open'
      });
    });

    it('go to the tasks that are stuck', async () => {
      talk.write('Peru', { state: 'stuck', finding: undefined });
      (await link('Show it in the notebook'))!.click();
      expect(showFinding).toHaveBeenCalledWith(fake.panel, talk.id, {
        filter: 'stuck'
      });
    });

    describe('while an agent works for days', () => {
      const pauses = async (): Promise<number> =>
        (await shown()).querySelectorAll('.groundwork-axis-pause').length;

      beforeEach(() =>
        talk.write('Peru', { state: 'working', started: at(5) })
      );

      it('have a pause when it gives no sign', async () => {
        lastSign = 0;
        expect(await pauses()).toBe(1);
      });

      it('have no pause when it called a tool a short time ago', async () => {
        lastSign = Date.now();
        expect(await pauses()).toBe(0);
      });

      it('count it as stuck when it gives no sign', async () => {
        lastSign = 0;
        expect((await shown()).querySelector('header')!.textContent).toContain(
          '1 stuck'
        );
      });
    });
  });

  describe('in an open tab', () => {
    let widget: MessagesWidget;
    let drawn: jest.SpyInstance;

    beforeEach(async () => {
      open(fake.panel, talk.id);
      await settle();
      await show(tabs()[0]);
      widget = tabs()[0].widgets[0] as MessagesWidget;
      drawn = jest.spyOn(widget, 'update');
    });

    /** The page reads the notebook at most five times in a second. */
    const changeNotebook = async (change: () => void): Promise<void> => {
      change();
      fake.modelContentChanged.emit();
      await new Promise(resolve => setTimeout(resolve, 250));
    };

    it('are drawn again for a new message', async () => {
      await changeNotebook(() => talk.say('Peru', 45, 'Nothing changes.'));
      expect(drawn).toHaveBeenCalled();
    });

    it('are not drawn again for a change of another cell', async () => {
      await changeNotebook(() =>
        fake.notebook.addCell({ cell_type: 'code', source: '1 + 1' })
      );
      expect(drawn).not.toHaveBeenCalled();
    });

    it('are drawn again once the agent of the chat ends without a task', async () => {
      await changeNotebook(() => {
        unasked = ['Peru'];
      });
      expect(drawn).toHaveBeenCalled();
    });

    it('are drawn again once the agent of the chat has a request', async () => {
      await changeNotebook(() => {
        state = { kind: 'working' };
      });
      expect(drawn).toHaveBeenCalled();
    });

    it('are drawn again once an agent is silent', async () => {
      jest.useFakeTimers();
      lastSign = Date.now();
      talk.write('Peru', { state: 'working' });
      fake.modelContentChanged.emit();
      await jest.advanceTimersByTimeAsync(4 * 60_000);
      drawn.mockClear();
      await jest.advanceTimersByTimeAsync(2 * 60_000);
      jest.useRealTimers();
      expect(drawn).toHaveBeenCalled();
    });

    it('stay as they are while nobody can see them', async () => {
      widget.hide();
      drawn.mockClear();
      await changeNotebook(() => talk.say('Peru', 45, 'Nothing changes.'));
      expect(drawn).not.toHaveBeenCalled();
    });

    it('are up to date when the person looks at them again', async () => {
      widget.hide();
      await changeNotebook(() => talk.say('Peru', 45, 'Nothing changes.'));
      drawn.mockClear();
      widget.show();
      expect(drawn).toHaveBeenCalled();
    });
  });
});
