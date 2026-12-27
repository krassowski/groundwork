import './silenceYjsWarning';

import { nullTranslator } from '@jupyterlab/translation';
import { Signal } from '@lumino/signaling';

import type { IAnswer } from '../cells';
import { findAnswer, questionRun, writeAnswer } from '../cells';
import type { Chats, IEnded, IRequest, SentState } from '../chat';
import {
  doubleCheckOf,
  forgetDoubleCheck,
  noteFindingsRead,
  readTasks,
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
  isBusy = false;
  isOffline = false;
  sent: string[] = [];

  agents = async (): Promise<string[]> => this.names;
  cancel = (): void => undefined;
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
    this.sent.push(prompt);
    this._requests.set(prompt, { ...request, agent: 'Codex' });
    return 'Codex';
  };

  end(prompt: string, how: Partial<IEnded>): void {
    this.ended.emit({ notebook: 'visits.ipynb', prompt, words: '', ...how });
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

    it('sends one that can wait while the agent is working', async () => {
      chats.isBusy = true;
      await prompts.sendAbout(panel.panel, 'a', 'Go on', { waits: true });
      expect(chats.sent).toEqual(['a', 'a']);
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
