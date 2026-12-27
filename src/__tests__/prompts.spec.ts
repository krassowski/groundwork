import './silenceYjsWarning';

import { nullTranslator } from '@jupyterlab/translation';
import { Signal } from '@lumino/signaling';

import type { IAnswer } from '../cells';
import { findAnswer, questionRun, writeAnswer } from '../cells';
import type { Chats, IEnded, IRequest, SentState } from '../chat';
import {
  doubleCheckOf,
  forgetDoubleCheck,
  haltTasks,
  noteFindingsRead,
  readTasks,
  reopenTasks,
  undoTask,
  wantedTasks,
  writeSplit,
  writeTask
} from '../tasks';
import { insertPrompt, sentTo } from '../prompt';
import { Prompts } from '../prompts';
import { FakePanel } from './fakes';

/** It keeps its messages after a reload of the page. */
class FakeChats {
  changed = new Signal<object, void>(this);
  ended = new Signal<object, IEnded>(this);
  names = ['Codex'];
  isAvailable = true;
  isBusy = false;
  isOffline = false;
  sent: string[] = [];
  /** The tasks of the request that waits for the agent. */
  waiting: string[] = [];
  /** The tasks of the request that the agent has started. */
  started: string[] = [];
  /** Runs while a request is on its way. */
  onSend: () => void = () => undefined;
  /** How long a request is on its way, in milliseconds. */
  delay = 0;

  agents = async (): Promise<string[]> => this.names;
  askedTasks = (): object => ({ started: this.started, waiting: this.waiting });
  cancel = (): void => {
    this.waiting = [];
  };
  stop = jest.fn(async (): Promise<void> => undefined);
  follow = jest.fn(async (): Promise<void> => undefined);
  state = (): SentState | null => (this.isBusy ? { kind: 'working' } : null);
  request = (prompt: string): object | undefined => this._requests.get(prompt);

  send = async (
    _path: string,
    prompt: string,
    _text: string,
    request?: IRequest
  ): Promise<string> => {
    if (this.isOffline) {
      throw new Error('The chat did not take the message.');
    }
    this.onSend();
    // The chat loads before it takes a message.
    await Promise.resolve();
    this.cancel();
    if (this.delay > 0) {
      await new Promise(resolve => setTimeout(resolve, this.delay));
    }
    this.sent.push(prompt);
    this.waiting.push(...(request?.tasks ?? []));
    this._requests.set(prompt, { ...request, agent: 'Codex' });
    return 'Codex';
  };

  end(prompt: string, how: Partial<IEnded>): void {
    const request = this._requests.get(prompt) ?? {};
    const known = { notebook: 'visits.ipynb', prompt, request, words: '' };
    this.ended.emit({ ...known, ...how });
  }

  private _requests = new Map<string, object>();
}

describe('Prompts', () => {
  let panel: FakePanel;
  let chats: FakeChats;
  let prompts: Prompts;
  let isInFront: boolean;
  let isOpen: boolean;
  let saved: number;

  const find = (id: string): IAnswer => findAnswer(panel.notebook, id)!;

  const load = (): void => {
    prompts = new Prompts({
      chats: chats as unknown as Chats,
      contents: {} as any,
      openNotebook: () => (isOpen ? panel.notebook : undefined),
      runCell: () => undefined,
      save: () => (saved += 1),
      isInFront: () => isInFront,
      focusNotebook: () => undefined,
      tellsChanges: () => true,
      trans: nullTranslator.load('whybook_groundwork')
    });
  };

  /** The new page has the same chat and the same storage of the browser. */
  const reload = (): void => {
    chats.changed = new Signal<object, void>(chats);
    chats.ended = new Signal<object, IEnded>(chats);
    load();
  };

  beforeEach(() => {
    window.localStorage.clear();
    panel = new FakePanel();
    chats = new FakeChats();
    isInFront = true;
    isOpen = true;
    saved = 0;
    load();
  });

  describe('for a question', () => {
    let id: string;

    beforeEach(() => {
      id = insertPrompt(panel.notebook, 0, {}, 'How long?');
      panel.activeCellIndex = 0;
    });

    it('keeps the name of the agent that got it', async () => {
      await prompts.send(panel.panel, id);
      expect(sentTo(find(id))).toEqual({
        at: expect.any(String),
        agent: 'Codex'
      });
    });

    it('keeps what the agent wrote in the chat', async () => {
      await prompts.send(panel.panel, id);
      chats.end(id, { words: 'Two hours.' });
      expect(questionRun(find(id)).words).toBe('Two hours.');
    });

    it('keeps that no page was open for the answer', async () => {
      await prompts.send(panel.panel, id);
      chats.end(id, { ending: 'closed' });
      expect(sentTo(find(id))?.ended).toBe('closed');
    });

    it('does not save the notebook when the agent said nothing', async () => {
      await prompts.send(panel.panel, id);
      saved = 0;
      chats.end(id, {});
      expect(saved).toBe(0);
    });

    it('saves that the person cancelled it', async () => {
      await prompts.send(panel.panel, id);
      saved = 0;
      prompts.cancel(panel.panel, id);
      expect(saved).toBe(1);
    });

    describe('after a reload', () => {
      const follow = (): number => {
        reload();
        prompts.follow(panel.panel, id);
        return chats.follow.mock.calls.length;
      };

      it('opens the chat for a question that was sent here', async () => {
        await prompts.send(panel.panel, id);
        expect(follow()).toBe(1);
      });

      it('does not open the chat for a question from a file', () => {
        expect(follow()).toBe(0);
      });

      it('does not open the chat of a copy in another folder', async () => {
        await prompts.send(panel.panel, id);
        panel.path = 'from-a-colleague/visits.ipynb';
        expect(follow()).toBe(0);
      });

      it('does not open the chat once the agent has replied', async () => {
        await prompts.send(panel.panel, id);
        chats.end(id, { words: 'It is 5.' });
        expect(follow()).toBe(0);
      });

      it('opens the chat when the notebook was closed at the end', async () => {
        await prompts.send(panel.panel, id);
        isOpen = false;
        chats.end(id, { words: 'It is 5.' });
        expect(follow()).toBe(1);
      });
    });

    it('puts the cursor at its end when the person edits it again', async () => {
      await prompts.send(panel.panel, id);
      prompts.cancel(panel.panel, id);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(panel.cursor).toEqual({ cell: find(id).cell.id, offset: 9 });
    });

    it('puts the cursor back when there is no agent', async () => {
      chats.names = [];
      await prompts.send(panel.panel, id);
      expect(panel.cursor?.cell).toBe(find(id).cell.id);
    });

    it('leaves the cursor of a person who went to another notebook', async () => {
      chats.names = [];
      isInFront = false;
      await prompts.send(panel.panel, id);
      expect(panel.cursor).toBeNull();
    });
  });

  describe('for a request about an answer', () => {
    const own = { words: 'How long in hours?' };

    const write = (): void => {
      writeAnswer(panel.notebook, {
        question: 'How long?',
        cells: ['1'],
        record: { id: 'a', assumes: [] },
        fold: false
      });
    };

    beforeEach(async () => {
      write();
      await prompts.sendAbout(panel.panel, 'a', 'Change it', { own });
    });

    it('keeps the words of the person when no answer came', () => {
      chats.end('a', { ending: 'rejected' });
      expect(prompts.ownWords(panel.panel, find('a'))).toEqual(own);
    });

    it('forgets the words of the person once the answer is new', () => {
      write();
      expect(prompts.ownWords(panel.panel, find('a'))).toBeUndefined();
    });

    it('keeps what the agent said', () => {
      chats.end('a', { words: 'It is right.' });
      expect(prompts.reply(panel.panel, find('a'))?.words).toBe('It is right.');
    });

    it('does not show what the agent said in a copy of the notebook', () => {
      const copy = new FakePanel(null, 'visits-Copy1.ipynb');
      copy.notebook.fromJSON(panel.notebook.toJSON());
      chats.end('a', { words: 'It is right.' });
      const answer = findAnswer(copy.notebook, 'a')!;
      expect(prompts.reply(copy.panel, answer)).toBeNull();
    });

    it('does not show what the agent said about an earlier answer', () => {
      chats.end('a', { ending: 'stopped' });
      find('a').cell.setSource('### How long?\n\n<!-- answer a -->\n\nNew');
      expect(prompts.reply(panel.panel, find('a'))).toBeNull();
    });

    it('does not send a second one while the agent works', async () => {
      chats.isBusy = true;
      await prompts.sendAbout(panel.panel, 'a', 'Change it');
      expect(chats.sent).toEqual(['a']);
    });

    it('sends one of two at the same moment', async () => {
      const ask = (): Promise<boolean> =>
        prompts.sendAbout(panel.panel, 'a', 'Change it');
      expect(await Promise.all([ask(), ask()])).toEqual([true, false]);
    });

    it('cancels a request that waits behind the one that it stops', () => {
      chats.isBusy = true;
      chats.waiting = ['Peru'];
      prompts.stop(panel.panel, 'a');
      expect([chats.waiting, chats.stop.mock.calls.length]).toEqual([[], 1]);
    });

    describe('after a reload', () => {
      const follow = (): number => {
        reload();
        prompts.follow(panel.panel, 'a');
        return chats.follow.mock.calls.length;
      };

      it('still has it while the agent works', () => {
        chats.isBusy = true;
        reload();
        expect([
          prompts.openRequest(panel.panel, 'a')?.agent,
          prompts.ownWords(panel.panel, find('a'))
        ]).toEqual(['Codex', own]);
      });

      it('opens the chat', () => {
        expect(follow()).toBe(1);
      });

      it('shows what the agent said', () => {
        reload();
        chats.end('a', { words: 'It is right.' });
        expect(prompts.reply(panel.panel, find('a'))?.words).toBe(
          'It is right.'
        );
      });

      it('does not show again what the agent said', () => {
        chats.end('a', { words: 'It is right.' });
        reload();
        chats.end('a', { words: 'It is right.' });
        expect(prompts.reply(panel.panel, find('a'))).toBeNull();
      });

      it('leaves the fields empty when another person asked', () => {
        window.localStorage.clear();
        reload();
        chats.end('a', { ending: 'rejected' });
        expect(prompts.ownWords(panel.panel, find('a'))).toBeUndefined();
      });

      it('does not open the chat once the person cancelled it', () => {
        prompts.cancel(panel.panel, 'a');
        expect(follow()).toBe(0);
      });

      it('does not open the chat when the chat did not take it', async () => {
        chats.end('a', {});
        chats.isOffline = true;
        await prompts.sendAbout(panel.panel, 'a', 'Change it', { own });
        expect(follow()).toBe(0);
      });
    });
  });

  describe('for a question about a file', () => {
    let id: string;

    const sources = (): string[] =>
      panel.notebook.cells.map(cell => cell.getSource());

    beforeEach(() => {
      panel.notebook.setMetadata({ kernelspec: { language: 'python' } } as any);
      panel.notebook.addCell({
        cell_type: 'code',
        source: "data = read_csv('visits.csv')"
      });
      id = insertPrompt(panel.notebook, 1, {});
    });

    it('reads the file into a variable that the notebook does not use', () => {
      prompts.startFrom(panel.panel, id, 'visits.xlsx');
      expect(sources()[1]).toContain("data_2 = pd.read_excel('visits.xlsx')");
    });

    it('does not read a file that a cell names', () => {
      prompts.startFrom(panel.panel, id, 'visits.csv');
      expect(sources()).toHaveLength(2);
    });
  });

  describe('for agents of tasks', () => {
    let id: string;
    let asked: string[][];

    /** The person asks for these tasks again. */
    const again = (...names: string[]): Promise<void> => {
      reopenTasks(panel.notebook, id, names, 'Look again', true);
      return prompts.askForAgents(panel.panel, id, names);
    };
    const takeBack = (name: string): Promise<void> => {
      undoTask(panel.notebook, id, name);
      return prompts.updateRequest(panel.panel, id, [name]);
    };
    const start = (): void => {
      [chats.started, chats.waiting] = [chats.waiting, []];
    };

    beforeEach(() => {
      const request = {
        question: 'Which?',
        instructions: '',
        tasks: ['Chile', 'Peru', 'Iran', 'Cuba'],
        folder: 'b'
      };
      ({ id } = writeSplit(panel.notebook, request, 'b'));
      for (const name of ['Chile', 'Peru', 'Iran']) {
        writeTask(panel.notebook, id, name, { state: 'done', finding: 'Yes' });
      }
      asked = [];
      const { send } = chats;
      chats.send = async (path, prompt, text, request) => {
        const agent = await send(path, prompt, text, request);
        asked.push(request!.tasks!);
        return agent;
      };
    });

    describe('that end while a task has no finding', () => {
      const chile = (): object => readTasks(find(id))[0];

      beforeEach(async () => {
        await again('Chile');
        start();
        writeTask(panel.notebook, id, 'Chile', { state: 'working' });
        saved = 0;
      });

      it('shows that nobody works on it', () => {
        chats.end(id, {});
        expect(chile()).toMatchObject({
          state: 'stuck',
          why: 'The agent ended its turn without a finding.'
        });
      });

      it('saves it', () => {
        chats.end(id, {});
        expect(saved).toBe(1);
      });

      it('waits for the agents of a later request', () => {
        chats.isBusy = true;
        chats.end(id, {});
        expect(chile()).toMatchObject({ state: 'working' });
      });
    });

    it('names each task that waits when the person gives no names', async () => {
      await again('Peru');
      start();
      await prompts.askForAgents(panel.panel, id);
      expect(asked).toEqual([['Peru'], ['Peru', 'Cuba']]);
    });

    it('has the tasks of an earlier request that still waits', async () => {
      await again('Peru');
      await again('Iran');
      expect(asked).toEqual([['Peru'], ['Peru', 'Iran']]);
    });

    it('leaves out the tasks of a request that the agent has started', async () => {
      await again('Peru');
      start();
      await again('Iran');
      expect(asked).toEqual([['Peru'], ['Iran']]);
    });

    it('leaves out a task that an agent has taken since', async () => {
      await again('Peru');
      writeTask(panel.notebook, id, 'Peru', { state: 'working' });
      await again('Iran');
      expect(asked).toEqual([['Peru'], ['Iran']]);
    });

    it('has the tasks of two clicks that go on at the same moment', async () => {
      // With jupyter-collaboration, both wait until the server has saved.
      panel.model.dirty = false;
      await Promise.all([again('Peru'), again('Iran')]);
      expect(chats.waiting).toEqual(['Peru', 'Iran']);
    });

    it('goes on after the notebook was not saved', async () => {
      jest.spyOn(panel, 'save').mockRejectedValueOnce(new Error('Full'));
      await again('Peru');
      await again('Iran');
      expect(asked).toEqual([['Iran']]);
    });

    it('leaves the chat once the person took all of it back', async () => {
      await again('Peru');
      await takeBack('Peru');
      expect([asked, chats.waiting]).toEqual([[['Peru']], []]);
    });

    it('leaves out the task that the person took back', async () => {
      await again('Peru', 'Iran');
      await takeBack('Peru');
      expect(asked).toEqual([['Peru', 'Iran'], ['Iran']]);
    });

    it('leaves out a task that the person took back while it is sent', async () => {
      const sent = again('Peru', 'Iran');
      await takeBack('Peru');
      await sent;
      expect(asked).toEqual([['Iran']]);
    });

    it('stays as it is when the person takes back something else', async () => {
      await again('Peru');
      await takeBack('Chile');
      expect(asked).toEqual([['Peru']]);
    });

    it('is not sent when the person took back what an agent does', async () => {
      await again('Peru', 'Iran');
      start();
      await takeBack('Peru');
      expect(asked).toEqual([['Peru', 'Iran']]);
    });

    it('has the tasks of a request for all that wait', async () => {
      await prompts.askForAgents(panel.panel, id);
      await again('Peru');
      expect(asked).toEqual([['Cuba'], ['Peru', 'Cuba']]);
    });

    it('is not sent when the person stops the question before', async () => {
      const sent = again('Peru');
      haltTasks(panel.notebook, id);
      prompts.stop(panel.panel, id);
      await sent;
      expect(asked).toEqual([]);
    });

    it('leaves the chat when the person stops the question while the chat takes it', async () => {
      chats.state = () =>
        chats.waiting.length > 0 ? { kind: 'waiting', asks: false } : null;
      chats.delay = 20;
      chats.onSend = () => {
        haltTasks(panel.notebook, id);
        prompts.stop(panel.panel, id);
      };
      await again('Peru');
      await Promise.resolve();
      expect(chats.waiting).toEqual([]);
    });

    it('does not come back with a later one once the person cancelled it', async () => {
      await again('Peru');
      prompts.cancel(panel.panel, id);
      await again('Iran');
      expect(asked).toEqual([['Peru'], ['Iran']]);
    });

    describe('that no agent has taken', () => {
      const unasked = (): string[] =>
        prompts.unaskedTasks(panel.panel, find(id));

      it('are the ones that the agent left when it ended', async () => {
        await again('Peru', 'Iran');
        start();
        writeTask(panel.notebook, id, 'Peru', { state: 'working' });
        chats.started = [];
        expect(unasked()).toEqual(['Iran']);
      });

      it('come after the one that the person asks for now', async () => {
        await again('Peru', 'Iran');
        chats.waiting = [];
        await again('Iran');
        expect(wantedTasks(find(id))).toEqual(['Iran']);
      });

      it('are the ones of a request that the person cancelled', async () => {
        await again('Peru');
        prompts.cancel(panel.panel, id);
        expect(unasked()).toEqual(['Peru']);
      });

      it('are the ones that the person asked for before their first agent', async () => {
        await again('Cuba');
        chats.waiting = [];
        expect(unasked()).toEqual(['Cuba']);
      });

      it('are the ones whose agent the person stopped with the question', () => {
        const earlier = [{ started: 'a', ended: 'b' }];
        writeTask(panel.notebook, id, 'Cuba', { state: 'waiting', earlier });
        expect(unasked()).toEqual(['Cuba']);
      });

      it('are none that wait for their first agent', () => {
        expect(unasked()).toEqual([]);
      });

      it.each<[string, () => void]>([
        ['waits', () => undefined],
        ['is with the agent', () => start()]
      ])('are none while the request %s', async (_, change) => {
        await again('Peru');
        change();
        expect(unasked()).toEqual([]);
      });

      it('are none while the request is sent', async () => {
        const sent = again('Peru');
        expect(unasked()).toEqual([]);
        await sent;
      });
    });

    it('finds the request after a reload when a double-check ended before', async () => {
      await again('Peru');
      chats.isBusy = true;
      chats.end(id, { request: { double_checks: 3 } });
      reload();
      prompts.follow(panel.panel, id);
      expect(chats.follow).toHaveBeenCalled();
    });

    it('takes only the request back, and no double-check', async () => {
      const cancel = jest.spyOn(chats, 'cancel');
      await again('Peru');
      cancel.mockClear();
      await takeBack('Peru');
      expect(cancel).toHaveBeenCalledWith(id, 'visits.ipynb', true);
    });

    it('leaves out the tasks of a question that the person stopped', async () => {
      await again('Peru');
      chats.isBusy = true;
      haltTasks(panel.notebook, id);
      prompts.stop(panel.panel, id);
      await again('Iran');
      expect(asked).toEqual([['Peru'], ['Iran']]);
    });
  });

  describe('for a double-check of the findings', () => {
    let id: string;

    const result = (): object | null => doubleCheckOf(find(id));

    beforeEach(async () => {
      const request = {
        question: 'Which?',
        instructions: '',
        tasks: ['Chile', 'Peru'],
        where: 'cells' as const,
        folder: 'b'
      };
      ({ id } = writeSplit(panel.notebook, request, 'b'));
      writeTask(panel.notebook, id, 'Chile', { state: 'done', finding: 'Yes' });
      const options = { doubleChecks: 1 };
      await prompts.sendAbout(panel.panel, id, 'Double-check', options);
      noteFindingsRead(panel.notebook, id, readTasks(find(id)).slice(0, 1));
      saved = 0;
    });

    it('still tells how many findings after a reload', () => {
      chats.isBusy = true;
      reload();
      expect(prompts.openRequest(panel.panel, id)?.double_checks).toBe(1);
    });

    it('names the agent in the notebook once it has finished', () => {
      chats.end(id, { words: 'All are right.' });
      expect(result()).toMatchObject({ by: 'Codex', findings: 1 });
    });

    it('has no result after the person stopped it', () => {
      chats.end(id, { ending: 'stopped' });
      expect(result()).toBeNull();
    });

    it('saves the result only once when the chat reports the end again', () => {
      chats.end(id, {});
      reload();
      chats.end(id, {});
      expect(saved).toBe(1);
    });

    it('tells that no page was open', () => {
      chats.end(id, { ending: 'closed' });
      expect(prompts.reply(panel.panel, find(id))?.ending).toBe('closed');
    });

    it('shows what the agent said when it read no finding', () => {
      forgetDoubleCheck(panel.notebook, id);
      chats.end(id, { words: 'I cannot call this tool.' });
      expect(prompts.reply(panel.panel, find(id))?.words).toBe(
        'I cannot call this tool.'
      );
    });
  });

  it('keeps the last words of the agent while tasks wait', () => {
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      where: 'cells' as const,
      folder: 'b'
    };
    const { id } = writeSplit(panel.notebook, request, 'b');
    chats.end(id, { words: 'I had no more agents.' });
    expect(prompts.reply(panel.panel, find(id))?.words).toBe(
      'I had no more agents.'
    );
  });
});
