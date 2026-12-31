import './silenceYjsWarning';

import { nullTranslator } from '@jupyterlab/translation';
import * as React from 'react';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import type { IMessagesViewProps } from '../messagesView';
import { MessagesView } from '../messagesView';
import { haltTasks, resumeTask, writeLevels } from '../tasks';
import { at, Talk } from './talk';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const copied = 'Copied. Paste the request into the chat with your agent.';

describe('MessagesView', () => {
  let talk: Talk;
  let host: HTMLElement;
  let root: Root;
  let width: number;
  let resume: jest.Mock;
  const start = jest.fn(async () => undefined);
  const stopAll = jest.fn();

  beforeEach(() => {
    jest.useFakeTimers({ now: Date.parse(at(300)) });
    width = 1200;
    jest
      .spyOn(Element.prototype, 'clientWidth', 'get')
      .mockImplementation(() => width);
    jest.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(800);
    resume = jest.fn(async () => undefined);
    talk = new Talk();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const draw = (props: Partial<IMessagesViewProps> = {}): Promise<void> =>
    act(async () =>
      root.render(
        <MessagesView
          data={talk.data}
          isVisible={true}
          isAtWork={() => false}
          asked={false}
          startsAt={null}
          onPause={() => undefined}
          unasked={[]}
          chat={true}
          problem={null}
          actions={{ resume, start, stopAll } as any}
          load={async () => []}
          onShowQuestion={() => undefined}
          onShowFinding={() => undefined}
          onShowLook={() => undefined}
          onShowStuck={() => undefined}
          onShowDependent={() => undefined}
          onShowList={null}
          rendermime={{} as any}
          trans={nullTranslator.load('whybook_groundwork')}
          {...props}
        />
      )
    );
  const rows = (): string[] =>
    [...host.querySelectorAll<HTMLElement>('[data-task]')].map(
      each => each.dataset.task!
    );
  const titles = (): string[] =>
    [...host.querySelectorAll('.groundwork-graph-title strong')].map(
      each => each.textContent!
    );
  const bubbles = (): number =>
    host.querySelectorAll('.groundwork-graph .groundwork-bubble').length;
  const button = (words: string): HTMLElement =>
    [...host.querySelectorAll<HTMLElement>('button')].find(each =>
      each.textContent!.startsWith(words)
    )!;
  const click = (words: string): Promise<void> =>
    act(async () => button(words).click());
  const press = (key: string): Promise<void> =>
    act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true })
      );
    });
  const heading = (): string => host.querySelector('aside h2')!.textContent!;
  const note = (): string =>
    host.querySelector('aside [role="status"]')!.textContent!;

  it('groups the agents by their options, the rare one first', async () => {
    await draw();
    expect(titles()).toEqual(['Remove the year', 'Keep the year']);
  });

  it('shows an agent that used no message among many', async () => {
    talk = new Talk(30);
    await draw();
    expect(rows()).toContain('Peru');
  });

  describe('with only the agents that used messages', () => {
    const words = "Agents that used each other's messages";

    it('counts them', async () => {
      await draw();
      expect(button(words).textContent).toBe(`${words} 3 of 4`);
    });

    it('leaves out the others', async () => {
      await draw();
      await click(words);
      expect(rows().sort()).toEqual(['Greece', 'Italy', 'Spain']);
    });

    it('shows the others after another click', async () => {
      await draw();
      await click(words);
      await click(words);
      expect(rows()).toContain('Peru');
    });

    it('shows an agent that can still use one', async () => {
      talk.write('Peru', { state: 'working', started: at(5) });
      await draw();
      await click(words);
      expect(rows()).toContain('Peru');
    });

    it('shows an agent that the person picks', async () => {
      await draw();
      await click(words);
      await draw({ wanted: { picked: { task: 'Peru' } } });
      expect(rows()).toContain('Peru');
    });

    it('leaves out nobody when no message was used', async () => {
      talk.write('Spain', { started: at(45), finding: '2015 goes.' });
      talk.say('Italy', 70, 'Keep it.');
      await draw();
      expect(button(words)).toBeUndefined();
    });
  });

  describe('with a picked line', () => {
    beforeEach(() =>
      draw({ wanted: { picked: { from: 'Greece', to: 'Spain' } } })
    );

    it('shows only its agents after a click', async () => {
      await click('These 2 agents');
      expect(rows().sort()).toEqual(['Greece', 'Spain']);
    });

    it('shows the others after another click', async () => {
      await click('These 2 agents');
      await click('These 2 agents');
      expect(rows()).toContain('Peru');
    });
  });

  it('tells where the agents appear before the first one starts', async () => {
    for (const name of ['Greece', 'Italy', 'Spain', 'Peru']) {
      talk.write(name, { state: 'waiting' });
    }
    talk.forgetMessages();
    await draw();
    expect(host.textContent).toContain('No agent has started yet.');
  });

  it('opens at the messages before the first one', async () => {
    talk.forgetMessages();
    await draw();
    const tab = host.querySelector('[role="tab"][aria-selected="true"]')!;
    expect(tab.textContent).toBe('Messages (0)');
  });

  it('opens at the line that the person came for', async () => {
    await draw({ wanted: { picked: { from: 'Greece', to: 'Spain' } } });
    expect(heading()).toBe(
      'Spain used the message of Greece, but chose differently'
    );
  });

  it('goes back to all messages with Escape', async () => {
    await draw({ wanted: { picked: { task: 'Greece' } } });
    act(() => host.querySelector('aside')!.focus());
    await press('Escape');
    expect(heading()).toBe('To look at');
  });

  it('keeps an agent picked after a double click on its row', async () => {
    await draw();
    const row = host.querySelector<HTMLElement>('[data-task="Greece"]')!;
    for (const detail of [1, 2]) {
      act(() => {
        row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
      });
    }
    expect(heading()).toBe('Greece');
  });

  it('keeps the focus when the button with it is gone', async () => {
    talk.write('Peru', { state: 'working', started: at(5) });
    await draw();
    act(() => button('Stop all agents').focus());
    talk.write('Peru', { started: at(5), at: at(50) });
    await draw();
    expect(host.contains(document.activeElement)).toBe(true);
  });

  it('has the panel below the graph when it is narrow', async () => {
    width = 600;
    await draw();
    const page = host.querySelector<HTMLElement>('.groundwork-talk')!;
    expect(page.dataset.column).toBe('true');
  });

  it('explains the marks that the graph has', async () => {
    talk.write('Peru', { started: at(5), at: at(50), look: true });
    await draw();
    const legend = host.querySelectorAll('.groundwork-legend > span');
    expect([...legend].map(each => each.textContent)).toEqual([
      'message that others used',
      'message that nobody used',
      'used the message',
      'used it, but chose differently',
      'needs a look',
      'A line ends when the agent read the message.'
    ]);
  });

  it('explains the icon of a finding that needs a look', async () => {
    talk.write('Peru', { started: at(5), at: at(50), look: true });
    await draw();
    const icon = host.querySelector('.groundwork-legend [data-icon]');
    expect(icon?.getAttribute('data-icon')).toBe('ui-components:error');
  });

  it('explains the icon of a critical finding', async () => {
    talk.write('Peru', { started: at(5), at: at(50), look: true });
    writeLevels(talk.notebook, talk.id, { Peru: 'critical' }, 'a');
    await draw();
    const icon = host.querySelector('.groundwork-legend [data-icon]');
    expect(icon?.getAttribute('data-icon')).toBe('groundwork:critical');
  });

  it('explains the icon of a task that is stuck', async () => {
    talk.write('Peru', { state: 'stuck', started: at(5), stopped: at(50) });
    await draw();
    const icon = host.querySelector('.groundwork-legend [data-icon]')!;
    expect([
      icon.getAttribute('data-icon'),
      icon.closest('.groundwork-legend > span')!.textContent
    ]).toEqual(['groundwork:stuck', 'stuck']);
  });

  it('explains no mark that the graph does not have', async () => {
    talk.compare([]);
    talk.say('Italy', 70, 'Keep it.');
    talk.write('Italy', { at: at(90), finding: '2015 stays.' });
    await draw();
    expect(host.querySelector('.groundwork-legend')!.textContent).not.toMatch(
      /differently|look/
    );
  });

  it('counts the messages of the person too', async () => {
    talk.say(undefined, 120, 'Keep the units.');
    await draw();
    const counts = host.querySelector('.groundwork-talk-counts')!;
    expect(counts.textContent).toBe('3 messages · 4 agents');
  });

  it('counts the tasks that are stuck', async () => {
    talk.write('Peru', { state: 'stuck', started: at(5), stopped: at(50) });
    await draw();
    expect(host.querySelector('header')!.textContent).toContain('1 stuck');
  });

  it('tells how many tasks are not done after the person stopped them', async () => {
    talk.write('Italy', { state: 'working', started: at(40) });
    haltTasks(talk.notebook, talk.id);
    await draw();
    const counts = host.querySelector('.groundwork-talk-counts')!;
    expect(counts.textContent).toBe(
      '2 messages · 4 agents · You stopped this. 1 task is not done.'
    );
  });

  describe('at an earlier time', () => {
    const time = (): string =>
      host.querySelector('.groundwork-play > span')!.textContent!;

    beforeEach(async () => {
      await draw();
      act(() => host.querySelector<HTMLElement>('[role="slider"]')!.focus());
      await press('ArrowLeft');
      await press('ArrowLeft');
    });

    it('stays there for a line that the page has', async () => {
      await draw({ wanted: { picked: { from: 'Greece', to: 'Italy' } } });
      expect(time()).toBe('1:10 of 1:40');
    });

    it('goes to the end for a line that comes later', async () => {
      await draw({ wanted: { picked: { from: 'Greece', to: 'Spain' } } });
      expect(time()).toBe('1:40');
    });
  });

  it('tells when the question is gone', async () => {
    await draw({ data: null });
    expect(host.textContent).toBe(
      'The question is not in the notebook any more.'
    );
  });

  describe('with several choices', () => {
    /** Such as `Greece > Italy: follows`. */
    const lines = (): string[] =>
      [...host.querySelectorAll('.groundwork-line')].map(
        line =>
          `${line.querySelector('title')!.textContent}: ${line.getAttribute('data-kind')}`
      );
    const unit = { choice: 'unit', at: at(110) };

    beforeEach(() =>
      talk.compare([
        { choice: 'year', text: 'keep', tasks: ['Greece', 'Italy', 'Peru'] },
        { choice: 'year', text: 'remove', tasks: ['Spain'] },
        { ...unit, text: 'euro', tasks: ['Greece', 'Spain'] },
        { ...unit, text: 'dollar', tasks: ['Italy', 'Peru'] }
      ])
    );

    it('groups the agents by the first one', async () => {
      await draw();
      expect(titles()).toEqual(['remove', 'keep']);
    });

    it('groups the agents by the one that the person picks', async () => {
      await draw();
      await click('unit');
      expect(titles()).toEqual(['euro', 'dollar']);
    });

    it('has an orange line for the choice that groups the agents', async () => {
      await draw();
      expect(lines()).toEqual([
        'Italy used the message of Greece: follows',
        'Spain used the message of Greece, but chose differently: chose differently'
      ]);
    });

    it('has other orange lines for another choice', async () => {
      await draw();
      await click('unit');
      expect(lines()).toEqual([
        'Spain used the message of Greece: follows',
        'Italy used the message of Greece, but chose differently: chose differently'
      ]);
    });

    it('groups the agents by the choice of a line from the notebook', async () => {
      await draw({ wanted: { picked: { from: 'Greece', to: 'Italy' } } });
      expect(titles()).toEqual(['euro', 'dollar']);
    });

    it('groups the agents by the choice of a pair in the list', async () => {
      await draw();
      const label = '[aria-label="Compare Greece and Italy"]';
      await act(async () => host.querySelector<HTMLElement>(label)!.click());
      expect(titles()).toEqual(['euro', 'dollar']);
    });

    it('keeps the choice for a line that the person clicks', async () => {
      await draw();
      const [line] = host.querySelectorAll('.groundwork-line');
      await act(async () => {
        line.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(titles()).toEqual(['remove', 'keep']);
    });

    it('has the colours of a choice once an agent compared it', async () => {
      talk.say(undefined, 120, 'Keep the units.');
      talk.say(undefined, 130, 'Keep the names.');
      await draw();
      await click('unit');
      act(() => host.querySelector<HTMLElement>('[role="slider"]')!.focus());
      await press('ArrowLeft');
      expect(lines()).toContain(
        'Italy used the message of Greece, but chose differently: chose differently'
      );
    });
  });

  describe('that plays the run', () => {
    /** The whole run takes 16 s. */
    const wait = (milliseconds: number): Promise<void> =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(milliseconds);
      });

    beforeEach(async () => {
      await draw();
      await click('Play');
    });

    it('starts without a message', () => {
      expect(bubbles()).toBe(0);
    });

    it('has a message once its time comes', async () => {
      await wait(16_000 * 0.4);
      expect(bubbles()).toBe(1);
    });

    it('has the message in the panel at the same time', async () => {
      await wait(16_000 * 0.4);
      expect(host.querySelectorAll('.groundwork-said')).toHaveLength(1);
    });

    it('stays where the person pauses it', async () => {
      await wait(16_000 * 0.4);
      await click('Pause');
      await wait(16_000);
      expect(bubbles()).toBe(1);
    });

    it('ends with all messages', async () => {
      await wait(17_000);
      expect(button('Play')).toBeDefined();
    });
  });

  it('stops all agents', async () => {
    talk.write('Italy', { state: 'working', started: at(40) });
    await draw();
    await click('Stop all agents');
    expect(stopAll).toHaveBeenCalled();
  });

  describe('that starts the other tasks without a chat', () => {
    beforeEach(async () => {
      talk.write('Italy', { state: 'waiting' });
      talk.write('Peru', { state: 'waiting' });
      await draw({ chat: false });
      await click('Start the other 2 tasks');
    });

    it('tells to paste the request', () => {
      expect(note()).toBe(copied);
    });

    it('no longer tells it once an agent has one of them', async () => {
      talk.write('Italy', { state: 'working', started: at(120) });
      await draw({ chat: false });
      expect(note()).toBe('');
    });
  });

  it('tells why no agent got the request to start', async () => {
    talk.write('Italy', { state: 'waiting' });
    start.mockRejectedValueOnce(new Error('No agent is in the chat.'));
    await draw();
    await click('Start the other task');
    expect(note()).toBe('No agent is in the chat.');
  });

  describe('with an agent that the person stopped', () => {
    const resumeRow = (): Promise<void> =>
      act(async () =>
        host.querySelector<HTMLElement>('.groundwork-stop')!.click()
      );
    const stop = (told: boolean): void =>
      talk.write('Italy', {
        state: 'stopped',
        started: at(40),
        stopped: at(80),
        ...(told ? { told: true as const } : {})
      });

    describe('and that needs a new one', () => {
      beforeEach(async () => {
        resume.mockImplementation(async name => {
          resumeTask(talk.notebook, talk.id, name);
        });
        stop(true);
        await draw({ chat: false });
        await resumeRow();
        await draw({ chat: false });
      });

      it('tells to paste the request without a chat', () => {
        expect(note()).toBe(copied);
      });

      it('still tells it below the messages of an agent', async () => {
        await click('Greece');
        expect(note()).toBe(copied);
      });

      it('no longer tells it once an agent has the task', async () => {
        talk.write('Italy', { state: 'working', started: at(120) });
        await draw({ chat: false });
        expect(note()).toBe('');
      });
    });

    it('tells to paste the request when the person asks again', async () => {
      talk.write('Italy', { state: 'waiting', wanted: true });
      await draw({ chat: false, unasked: ['Italy'] });
      await resumeRow();
      expect(note()).toBe(copied);
    });

    it('has nothing to paste when the agent goes on', async () => {
      stop(false);
      talk.write('Peru', { state: 'waiting', wanted: true });
      await draw({ chat: false });
      await resumeRow();
      expect(note()).toBe('');
    });
  });
});
