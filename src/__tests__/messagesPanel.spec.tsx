import './silenceYjsWarning';

import { nullTranslator } from '@jupyterlab/translation';
import * as React from 'react';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import { clock } from '../axis';
import { linkIn } from '../messages';
import { PERSON } from '../messagesGraph';
import type { IMessagesPanelProps } from '../messagesPanel';
import { MessagesPanel, whoWorks } from '../messagesPanel';
import { haltTasks, reopenTasks, writeBothRight } from '../tasks';
import { at, Talk } from './talk';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const trans = nullTranslator.load('whybook_groundwork');

describe('whoWorks', () => {
  const task = (
    name: string,
    state: 'done' | 'stopped' | 'stuck' | 'working',
    decision?: 'agreed'
  ): any => ({ name, state, decision });

  it.each<[string, any[], string]>([
    [
      'names the agents that do their tasks again',
      [task('Greece', 'done'), task('Italy', 'done')],
      'Greece and Italy do their tasks again.'
    ],
    [
      'tells that the finding of the person is replaced',
      [task('Greece', 'done', 'agreed')],
      'Greece does its task again. The new finding replaces the one that you decided on.'
    ],
    [
      'tells which finding of the person stays',
      [task('Greece', 'done', 'agreed'), task('Italy', 'done')],
      'Italy does its task again. You decided on the finding of Greece, so it stays as it is.'
    ],
    [
      'tells when an agent at work reads the message',
      [task('Greece', 'working')],
      'The agent of Greece works now, and reads this with its next message or its finding.'
    ],
    [
      'tells that no agent works on a stopped task',
      [task('Greece', 'stopped')],
      'No agent works on Greece now. The next one reads this.'
    ],
    [
      'tells that the agent of a stuck task does not read the message',
      [task('Greece', 'stuck')],
      'No agent works on Greece now. The next one reads this.'
    ]
  ])('%s', (_, tasks, words) => {
    expect(whoWorks(tasks, trans)).toBe(words);
  });
});

describe('MessagesPanel', () => {
  let talk: Talk;
  let host: HTMLElement;
  let root: Root;
  let actions: { [name: string]: jest.Mock };
  let onPick: jest.Mock;
  let onNote: jest.Mock;
  let onTab: jest.Mock;

  beforeEach(() => {
    talk = new Talk();
    actions = Object.fromEntries(
      [
        'bothRight',
        'reopen',
        'resume',
        'stop',
        'undoBothRight',
        'undoRequest'
      ].map(name => [name, jest.fn(async () => undefined)])
    );
    onPick = jest.fn();
    onNote = jest.fn();
    onTab = jest.fn();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const draw = (props: Partial<IMessagesPanelProps> = {}): Promise<void> =>
    act(async () =>
      root.render(
        <MessagesPanel
          data={talk.data}
          picked={null}
          onPick={onPick}
          tab="overview"
          onTab={onTab}
          onEnd={() => undefined}
          at={null}
          since={Infinity}
          isLive={false}
          clockOf={time => clock(time - Date.parse(at(0)))}
          unasked={[]}
          chat={true}
          problem={null}
          note={null}
          onNote={onNote}
          actions={actions as any}
          onResume={async () => undefined}
          load={async () => []}
          onShowQuestion={() => undefined}
          onShowFinding={() => undefined}
          onShowLook={() => undefined}
          onShowStuck={() => undefined}
          onShowDependent={() => undefined}
          rendermime={{} as any}
          trans={trans}
          {...props}
        />
      )
    );
  const button = (words: string): HTMLElement =>
    [...host.querySelectorAll<HTMLElement>('button')].find(
      each => (each.getAttribute('aria-label') ?? each.textContent) === words
    )!;
  const click = (words: string): Promise<void> =>
    act(async () => button(words).click());
  const choices = (): HTMLElement[] => [
    ...host.querySelectorAll<HTMLElement>('[role="radio"]')
  ];
  /** Writes into the field with this name. */
  const write = async (label: string, words: string): Promise<void> => {
    const field = host.querySelector<HTMLInputElement>(
      `input[aria-label="${label}"]`
    )!;
    const { set } = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )!;
    await act(async () => {
      set!.call(field, words);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      );
    });
  };
  const list = (): HTMLElement =>
    host.querySelector<HTMLElement>('.groundwork-talk-scroll')!;
  const notices = (): string[] =>
    [...host.querySelectorAll('.groundwork-talk-notice p')].map(
      each => each.textContent!
    );
  const others = (): string[] =>
    [...host.querySelectorAll('.groundwork-talk-notice li')].map(
      each => each.textContent!
    );

  describe('without a picked agent', () => {
    it('names the agents that chose differently', async () => {
      await draw();
      expect(others()).toEqual(['Message of Greece: Spain']);
    });

    it('has the message with the most of them first', async () => {
      const read = { started: at(5), read_at: [at(40)], at: at(50) };
      talk.say('Peru', 20, 'Keep it.');
      talk.say('Italy', 70, 'As in Peru.', { follows: ['Peru'] });
      talk.write('Peru', { ...read, follows: ['Greece'] });
      talk.compare([
        { text: 'Keep the year', tasks: ['Greece', 'Italy'] },
        { text: 'Remove the year', tasks: ['Spain', 'Peru'] }
      ]);
      await draw();
      expect(others()).toEqual([
        'Message of Greece: Spain and Peru',
        'Message of Peru: Italy'
      ]);
    });

    it('has a list for each choice of the agents', async () => {
      talk.compare([
        { choice: 'year', text: 'keep', tasks: ['Greece', 'Italy'] },
        { choice: 'year', text: 'remove', tasks: ['Spain'] },
        { choice: 'unit', text: 'euro', tasks: ['Greece', 'Spain'] },
        { choice: 'unit', text: 'dollar', tasks: ['Italy'] }
      ]);
      await draw();
      const lists = [...host.querySelectorAll('.groundwork-talk-notice')];
      expect(lists.map(each => each.textContent)).toEqual([
        'These agents read a message, but chose differently for "year":Message of Greece: Spain',
        'These agents read a message, but chose differently for "unit":Message of Greece: Italy'
      ]);
    });

    it('leaves out two agents that are both right', async () => {
      writeBothRight(talk.notebook, talk.id, ['Greece', 'Spain']);
      await draw();
      expect(others()).toEqual([]);
    });

    describe('with many of them', () => {
      const names = Array.from({ length: 9 }, (_, i) => `Region ${i + 1}`);
      const read = { started: at(40), read_at: [at(40)], at: at(90) };

      beforeEach(() => {
        talk = new Talk(9);
      });

      describe('from seven agents', () => {
        beforeEach(async () => {
          const senders = names.slice(0, 7);
          senders.forEach((name, i) => talk.say(name, i + 1, 'Keep it.'));
          talk.write('Peru', { ...read, follows: senders });
          talk.compare([
            { text: 'Keep the year', tasks: senders },
            { text: 'Remove the year', tasks: ['Peru'] }
          ]);
          await draw();
        });

        it('has the first five', () => {
          expect(others()).toHaveLength(5);
        });

        it('has all of them after a click', async () => {
          await click('Show 2 more');
          expect(others()).toHaveLength(7);
        });
      });

      it('goes to the agent of a message with more names than a line has', async () => {
        for (const name of names) {
          talk.write(name, { ...read, follows: ['Greece'] });
        }
        talk.compare([
          { text: 'Keep the year', tasks: ['Greece'] },
          { text: 'Remove the year', tasks: names }
        ]);
        await draw();
        await click('2 others');
        expect(onPick).toHaveBeenCalledWith({ task: 'Greece' }, {});
      });
    });

    it('picks the line between two of them', async () => {
      await draw();
      await click('Compare Greece and Spain');
      expect(onPick).toHaveBeenCalledWith({ from: 'Greece', to: 'Spain' }, {});
    });

    it('counts the agents that used each message', async () => {
      await draw();
      const counts = host.querySelector('.groundwork-most')!.textContent;
      expect(counts).toBe('Greece2');
    });

    it('names the agents whose message was not used', async () => {
      await draw();
      expect(host.textContent).toContain('No agent used the message of Italy.');
    });

    it('has the messages in the order of their time', async () => {
      await draw({ tab: 'messages' });
      const heads = [...host.querySelectorAll('.groundwork-said-head')];
      expect(heads.map(({ textContent }) => textContent)).toEqual([
        'Greece0:30',
        'Italy1:10'
      ]);
    });

    it('has the messages only until the time that the page shows', async () => {
      await draw({ tab: 'messages', at: Date.parse(at(50)) });
      expect(host.querySelectorAll('.groundwork-said')).toHaveLength(1);
    });

    it('tells whose message an agent used in its own', async () => {
      await draw({ tab: 'messages' });
      const [, own] = host.querySelectorAll('.groundwork-said');
      expect(own.querySelector(':scope > .groundwork-note')!.textContent).toBe(
        'Uses Greece'
      );
    });

    it('shows the words of an agent as text', async () => {
      talk.say('Greece', 30, '<img src=x>');
      await draw({ tab: 'messages' });
      expect(host.querySelector('.groundwork-said p')!.textContent).toBe(
        '<img src=x>'
      );
    });

    it('shows a hidden character in the words of an agent', async () => {
      talk.say('Greece', 30, `Keep${String.fromCharCode(0x202e)} 2015.`);
      await draw({ tab: 'messages' });
      expect(host.querySelector('.groundwork-said p')!.textContent).toContain(
        'u202e'
      );
    });

    it('writes to all agents without a new one', async () => {
      await draw();
      await write('Write to all agents', 'Keep the units.');
      expect(actions.reopen).toHaveBeenCalledWith([], 'Keep the units.', {
        keepLimit: true
      });
    });

    it('shows the messages after the person wrote one', async () => {
      await draw();
      await write('Write to all agents', 'Keep the units.');
      expect(onTab).toHaveBeenCalledWith('messages');
    });

    it('goes to the message that the person wrote', async () => {
      jest.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900);
      await draw({ tab: 'messages' });
      await write('Write to all agents', 'Keep the units.');
      talk.say(undefined, 120, 'Keep the units.');
      await draw({ tab: 'messages' });
      jest.restoreAllMocks();
      expect(list().scrollTop).toBe(900);
    });

    it('counts the messages of the person too', async () => {
      talk.say(undefined, 120, 'Keep the units.');
      await draw({ tab: 'messages' });
      const tab = host.querySelector('[role="tab"][aria-selected="true"]')!;
      expect(tab.textContent).toBe('Messages (3)');
    });

    it('marks a message that the person took back', async () => {
      talk.say(undefined, 120, 'Do it again.', { taken_back: true });
      await draw({ tab: 'messages' });
      expect(host.textContent).toContain('You took it back.');
    });

    it('comes into sight when the person picks an agent', async () => {
      await draw();
      const scroll = jest.spyOn(Element.prototype, 'scrollIntoView');
      await draw({ picked: { task: 'Greece' } });
      const [panel] = scroll.mock.contexts as Element[];
      jest.restoreAllMocks();
      expect(panel?.getAttribute('aria-label')).toBe('Messages');
    });

    it('goes back to the place in the messages after a pick', async () => {
      await draw({ tab: 'messages' });
      list().scrollTop = 120;
      list().dispatchEvent(new Event('scroll'));
      await draw({ tab: 'messages', picked: { task: 'Greece' } });
      await draw({ tab: 'messages' });
      expect(list().scrollTop).toBe(120);
    });

    it('does not compare the choices of a task that is done again', async () => {
      reopenTasks(talk.notebook, talk.id, ['Spain'], 'Keep it.', true);
      await draw();
      expect(button('Compare Greece and Spain')).toBeUndefined();
    });

    it('has the icon of the findings that need a look', async () => {
      talk.write('Peru', { started: at(5), at: at(50), look: true });
      await draw();
      const icon = host.querySelector('[data-icon="ui-components:error"]');
      expect(icon?.closest('p')?.textContent).toContain(
        '1 finding needs a look.'
      );
    });

    it('goes to the findings that need a look', async () => {
      talk.write('Peru', { started: at(5), at: at(50), look: true });
      const onShowLook = jest.fn();
      await draw({ onShowLook });
      await click('Show it in the notebook');
      expect(onShowLook).toHaveBeenCalled();
    });
  });

  describe('with a line between two agents that chose differently', () => {
    const picked = { from: 'Greece', to: 'Spain' };

    it('has the option of each one', async () => {
      await draw({ picked });
      const [, , first, second] =
        host.querySelector('.groundwork-pair')!.children;
      expect([first, second].map(each => each.textContent)).toEqual([
        'Keep the year',
        'Remove the year'
      ]);
    });

    it('names the choice of the options', async () => {
      talk.compare([
        { choice: 'year', text: 'keep', tasks: ['Greece'] },
        { choice: 'year', text: 'remove', tasks: ['Spain'] }
      ]);
      await draw({ picked });
      expect(host.querySelector('.groundwork-pair')!.textContent).toMatch(
        /^GreeceSpainyearkeepremove/
      );
    });

    it('says which agents work before each choice', async () => {
      await draw({ picked });
      const words = choices().map(
        each => each.querySelector('small')!.textContent
      );
      expect(words).toEqual([
        'Spain does its task again.',
        'Greece does its task again.',
        'No agent works again, and the difference is no longer marked.'
      ]);
    });

    it('asks all agents that used the message to do as its agent did', async () => {
      talk.compare([
        { text: 'Keep the year', tasks: ['Greece', 'Peru'] },
        { text: 'Remove the year', tasks: ['Spain', 'Italy'] }
      ]);
      await draw({ picked });
      await act(async () => choices()[0].click());
      expect(actions.reopen).toHaveBeenCalledWith(
        ['Italy', 'Spain'],
        'Do this: Keep the year, as Greece did',
        { keepLimit: true, to: ['Italy', 'Spain'] }
      );
    });

    it('asks the agent of the message to do as the other one did', async () => {
      await draw({ picked });
      await act(async () => choices()[1].click());
      expect(actions.reopen).toHaveBeenCalledWith(
        ['Greece'],
        'Do this: Remove the year, as Spain did',
        { keepLimit: true, to: ['Greece'] }
      );
    });

    describe('after the person decided on one of the findings', () => {
      beforeEach(() => {
        talk.compare([
          { text: 'Keep the year', tasks: ['Greece', 'Peru'] },
          { text: 'Remove the year', tasks: ['Spain', 'Italy'] }
        ]);
        talk.say('Spain', 80, '2015 goes.', { follows: ['Greece'] });
        talk.write('Spain', {
          started: at(45),
          read_at: [at(45)],
          at: at(100),
          decision: 'corrected'
        });
      });

      it('leaves that finding as it is', async () => {
        await draw({ picked });
        await act(async () => choices()[0].click());
        expect(actions.reopen).toHaveBeenCalledWith(
          ['Italy'],
          'Do this: Keep the year, as Greece did',
          { keepLimit: true, to: ['Italy'] }
        );
      });

      it('has no choice that no agent would read', async () => {
        talk.write('Italy', {
          started: at(40),
          read_at: [at(40)],
          at: at(90),
          decision: 'agreed'
        });
        await draw({ picked });
        expect((choices()[0] as HTMLButtonElement).disabled).toBe(true);
      });

      it('has no field for a message that no agent would read', async () => {
        const greece = { started: at(0), at: at(60) };
        talk.write('Greece', { ...greece, decision: 'agreed' });
        await draw({ picked });
        expect(host.querySelector('.groundwork-talk-foot')!.textContent).toBe(
          'You decided on the findings of Greece and Spain, so they stay as they are.'
        );
      });
    });

    it('shows the end of the time, where the request is', async () => {
      const onEnd = jest.fn();
      await draw({ picked, onEnd });
      await act(async () => choices()[0].click());
      expect(onEnd).toHaveBeenCalled();
    });

    it('shows the tasks that are done again', async () => {
      await draw({ picked, tab: 'messages' });
      await act(async () => choices()[0].click());
      expect(onTab).toHaveBeenCalledWith('overview');
    });

    it('tells why a request failed', async () => {
      actions.reopen.mockRejectedValue(new Error('The notebook is gone.'));
      await draw({ picked });
      await act(async () => choices()[0].click());
      expect(onNote).toHaveBeenLastCalledWith({
        text: 'The notebook is gone.'
      });
    });

    it('settles that both are right', async () => {
      await draw({ picked });
      await act(async () => choices()[2].click());
      expect(actions.bothRight).toHaveBeenCalledWith(['Greece', 'Spain']);
    });
  });

  it('asks about a difference in a choice that does not group the rows', async () => {
    talk.compare([
      { choice: 'unit', text: 'euro', tasks: ['Greece'] },
      { choice: 'unit', text: 'dollar', tasks: ['Spain'] }
    ]);
    const { data } = talk;
    const links = data.links.map(link => linkIn(link, 'year'));
    await draw({
      data: { ...data, links },
      picked: { from: 'Greece', to: 'Spain' }
    });
    expect(choices()).toHaveLength(3);
  });

  it('has no choice for two agents that agree', async () => {
    await draw({ picked: { from: 'Greece', to: 'Italy' } });
    expect(choices()).toEqual([]);
  });

  describe('with an agent', () => {
    const picked = { task: 'Greece' };

    it('has only the sentence of another agent about it', async () => {
      const finding = 'The fall is an error. Unlike Greece, 2015 goes.';
      talk.write('Spain', {
        started: at(45),
        read_at: [at(45)],
        at: at(100),
        finding,
        follows: ['Greece']
      });
      await draw({ picked });
      const said = [...host.querySelectorAll('.groundwork-said p')];
      expect(said[said.length - 1].textContent).toBe(
        'Unlike Greece, 2015 goes.'
      );
    });

    it('asks the agents that used a wrong message to work again', async () => {
      await draw({ picked });
      await write('What is wrong with it?', 'The unit is wrong.');
      expect(actions.reopen).toHaveBeenCalledWith(
        ['Italy', 'Spain'],
        'The message of Greece is wrong: The unit is wrong.',
        { keepLimit: true, to: ['Italy', 'Spain'] }
      );
    });

    it('writes to an agent at work without starting it again', async () => {
      talk.write('Peru', { state: 'working', started: at(5) });
      await draw({ picked: { task: 'Peru' } });
      await write('Write to Peru', 'Keep the units.');
      expect(actions.reopen).toHaveBeenCalledWith([], 'Keep the units.', {
        keepLimit: true,
        to: ['Peru']
      });
    });

    it('stops an agent at work', async () => {
      talk.write('Peru', { state: 'working', started: at(5) });
      await draw({ picked: { task: 'Peru' } });
      await click('Stop this agent');
      expect(actions.stop).toHaveBeenCalledWith('Peru');
    });

    it('tells that the person stopped the agent with all others', async () => {
      talk.write('Peru', { state: 'working', started: at(5) });
      haltTasks(talk.notebook, talk.id);
      await draw({ picked: { task: 'Peru' } });
      expect(
        host.querySelector('.groundwork-talk-state')!.textContent
      ).toContain('stopped by you');
    });

    it('asks again for a task that nobody has', async () => {
      const onResume = jest.fn(async () => undefined);
      talk.write('Peru', { state: 'waiting', wanted: true });
      await draw({ picked: { task: 'Peru' }, unasked: ['Peru'], onResume });
      await click('Ask again');
      expect(onResume).toHaveBeenCalledWith('Peru');
    });
  });

  describe('with a task that is stuck', () => {
    beforeEach(() => {
      const state = { state: 'stuck', finding: undefined } as const;
      talk.write('Peru', { ...state, started: at(5), why: 'No kernel.' });
    });

    it('tells why', async () => {
      await draw();
      expect(host.textContent).toContain('1 task is stuck. No kernel.');
    });

    it('goes to the tasks in the notebook', async () => {
      const onShowStuck = jest.fn();
      await draw({ onShowStuck });
      await click('Show it in the notebook');
      expect(onShowStuck).toHaveBeenCalled();
    });

    it('tells why at its agent', async () => {
      await draw({ picked: { task: 'Peru' } });
      expect(host.querySelector('.groundwork-talk-state')!.textContent).toBe(
        'No kernel.Show it below the question'
      );
    });
  });

  it('tells which agents read a message of the person', async () => {
    talk.say(undefined, 35, 'Use the same units.');
    await draw({ picked: { task: PERSON } });
    expect(
      host.querySelector('.groundwork-said > .groundwork-note')!.textContent
    ).toBe('To all agents. Read by Italy and Spain.');
  });

  it('tells which agents read a message that the person took back', async () => {
    talk.say(undefined, 35, 'Do it again.', { taken_back: true });
    await draw({ picked: { task: PERSON } });
    expect(
      host.querySelector('.groundwork-said > .groundwork-note')!.textContent
    ).toBe('To all agents. You took it back. Read by Italy and Spain.');
  });

  describe('after a request', () => {
    beforeEach(() =>
      reopenTasks(talk.notebook, talk.id, ['Italy'], 'Remove it.', true)
    );

    it('names the tasks that are done again', async () => {
      await draw();
      expect(notices()[0]).toBe(
        'You asked Italy to do its task again: Remove it.'
      );
    });

    it('takes the request back', async () => {
      await draw();
      await click('Undo');
      expect(actions.undoRequest).toHaveBeenCalledWith(
        expect.objectContaining({ tasks: ['Italy'] })
      );
    });

    it('goes to an answer that builds on the findings', async () => {
      const onShowDependent = jest.fn();
      const dependent = {
        notebook: 'a.ipynb',
        id: 'a1',
        question: 'And then?'
      };
      const data = { ...talk.data, dependents: [dependent] };
      await draw({ data, onShowDependent });
      await click('And then?');
      expect(onShowDependent).toHaveBeenCalledWith(dependent);
    });
  });

  it('tells the person to paste the request without a chat', async () => {
    await draw({ picked: { from: 'Greece', to: 'Spain' }, chat: false });
    await act(async () => choices()[0].click());
    expect(onNote).toHaveBeenLastCalledWith({
      text: 'Copied. Paste the request into the chat with your agent.',
      request: ['Spain']
    });
  });

  it('shows why a request did not reach an agent', async () => {
    await draw({ problem: 'The chat did not open.' });
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(
      'The chat did not open.'
    );
  });
});
