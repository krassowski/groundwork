import './silenceYjsWarning';

import { nullTranslator } from '@jupyterlab/translation';
import * as React from 'react';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import { groupsOf, spansOf } from '../messages';
import type { IMessagesGraphProps, IShownGroup } from '../messagesGraph';
import { MessagesGraph, PERSON, rowsOf, tasksNear } from '../messagesGraph';
import { haltTasks, reopenTasks, stopTask } from '../tasks';
import { at, Talk } from './talk';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const group = (title: string | null, tasks: string[]): IShownGroup => ({
  title,
  tasks,
  count: tasks.length,
  isNew: title === null
});

describe('rowsOf', () => {
  const names = (count: number): string[] =>
    Array.from({ length: count }, (_, i) => `task ${i}`);

  it('has the middle of each row', () => {
    const { places } = rowsOf([group(null, ['Greece', 'Italy'])], false, 60);
    expect([...places]).toEqual([
      ['Greece', 13],
      ['Italy', 39]
    ]);
  });

  it('has the person first', () => {
    const { places } = rowsOf([group(null, ['Greece'])], true, 400);
    expect([...places.keys()]).toEqual([PERSON, 'Greece']);
  });

  it('has room for the title of each option', () => {
    const groups = [group('keep', ['Greece']), group('remove', ['Italy'])];
    const { titles, places } = rowsOf(groups, false, 400);
    expect(titles.map(({ top }) => top)).toEqual([
      8,
      places.get('Greece')! + 33 / 2 + 8
    ]);
  });

  it('has no title for a single group without an option', () => {
    expect(rowsOf([group(null, ['Greece'])], false, 400).titles).toEqual([]);
  });

  it('keeps many rows readable in a small space', () => {
    expect(rowsOf([group(null, names(200))], false, 400).tall).toBe(20);
  });

  it('has room for a title of two lines above its first row', () => {
    const groups = [group('Keep the year', ['Greece'])];
    const [wide, narrow] = [400, 100].map(width => {
      const { places, titles, tall } = rowsOf(groups, false, 60, width);
      return places.get('Greece')! - tall / 2 - titles[0].top;
    });
    expect(narrow - wide).toBe(17);
  });
});

describe('tasksNear', () => {
  const { links } = new Talk().data;

  it('are the agents that a line connects with the picked one', () => {
    expect(tasksNear({ task: 'Greece' }, links)).toEqual(
      new Set(['Greece', 'Italy', 'Spain'])
    );
  });

  it('are the two agents of a picked line', () => {
    expect(tasksNear({ from: 'Greece', to: 'Spain' }, links)).toEqual(
      new Set(['Greece', 'Spain'])
    );
  });

  it('are all agents for the messages of the person', () => {
    expect(tasksNear({ task: PERSON }, links)).toBeNull();
  });
});

describe('MessagesGraph', () => {
  let talk: Talk;
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    talk = new Talk();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const draw = (props: Partial<IMessagesGraphProps> = {}): void => {
    const { conversation, links, tasks, halted } = talk.data;
    const now = Date.parse(at(120));
    act(() =>
      root.render(
        <MessagesGraph
          tasks={tasks}
          halted={halted}
          groups={groupsOf(conversation).map(each => ({
            ...each,
            count: each.tasks.length
          }))}
          links={links}
          unasked={[]}
          messages={conversation.messages.map(message => ({
            key: message.at,
            from: message.task ?? PERSON,
            at: Date.parse(message.at),
            text: message.text,
            isUsed: message.task === 'Greece'
          }))}
          spans={spansOf(conversation, now)}
          isLive={false}
          at={null}
          now={now}
          compared={Date.parse(at(200))}
          onTime={() => undefined}
          since={now}
          picked={null}
          onPick={() => undefined}
          onStopTask={() => undefined}
          onResume={async () => undefined}
          trans={nullTranslator.load('whybook_groundwork')}
          {...props}
        />
      )
    );
  };
  const row = (name: string): HTMLElement =>
    host.querySelector<HTMLElement>(`[data-task="${name}"]`)!;
  /** Without its margin, its mark and its button. */
  const roomFor = (name: string): number =>
    parseFloat(row(name).parentElement!.style.width) - 95;
  const press = (node: Element, key: string): void =>
    act(() => {
      node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  const slider = (): HTMLElement =>
    host.querySelector<HTMLElement>('[role="slider"]')!;
  const kinds = (): (string | null)[] =>
    [...host.querySelectorAll('.groundwork-line')].map(line =>
      line.getAttribute('data-kind')
    );
  const states = (): string[] =>
    [...host.querySelectorAll('.groundwork-row')].map(
      each =>
        `${each.querySelector<HTMLElement>('[data-task]')!.dataset.task}: ${(each as HTMLElement).dataset.state}`
    );

  it('has a line for each message that an agent used', () => {
    draw();
    expect(kinds()).toEqual(['follows', 'chose differently']);
  });

  it('has the orange lines on top of the others', () => {
    draw({ links: [...talk.data.links].reverse() });
    expect(kinds()).toEqual(['follows', 'chose differently']);
  });

  it('has no orange line at a time before the comparison', () => {
    draw({ at: Date.parse(at(110)) });
    expect(kinds()).toEqual(['follows', 'follows']);
  });

  it('has a line only after the agent wrote that it used the message', () => {
    draw({ at: Date.parse(at(80)) });
    expect(kinds()).toEqual(['follows']);
  });

  it('has the messages only until the time that the page shows', () => {
    draw({ at: Date.parse(at(50)) });
    expect(host.querySelectorAll('.groundwork-bubble')).toHaveLength(1);
  });

  it('has the state of each agent at the time that the page shows', () => {
    draw({ at: Date.parse(at(42)) });
    expect(states()).toEqual([
      'Greece: working',
      'Italy: working',
      'Spain: waiting',
      'Peru: working'
    ]);
  });

  it('has the icon of its state beside the name of an agent', () => {
    draw();
    const icon = row('Greece').querySelector('[data-icon]');
    expect(icon?.getAttribute('data-icon')).toBe('ui-components:check');
  });

  it('has a state of its own for a task that is stuck', () => {
    talk.write('Peru', { state: 'stuck', finding: undefined, started: at(5) });
    draw();
    expect(states()).toContain('Peru: stuck');
  });

  it('has the reason in the row of a task that is stuck', () => {
    const state = { state: 'stuck', finding: undefined } as const;
    talk.write('Peru', { ...state, started: at(5), why: 'No kernel.' });
    draw();
    expect(row('Peru').title).toBe('Peru: No kernel.');
  });

  it('has the words of an agent as text', () => {
    talk.say('Greece', 30, '<b>Keep</b> 2015.');
    draw();
    const title = host.querySelector('.groundwork-bubble title')!;
    expect(title.textContent).toBe('<b>Keep</b> 2015.');
  });

  it('tells a screen reader who used which message', () => {
    draw();
    expect(row('Greece').getAttribute('aria-label')).toBe(
      'Greece: done. Keep the year. Its message was used by Italy and Spain.'
    );
  });

  describe('with a task that the person asked for again', () => {
    const bars = (): (string | null)[] =>
      [...host.querySelectorAll('[data-end="waits"]')].map(each =>
        each.getAttribute('data-asked')
      );

    beforeEach(() =>
      reopenTasks(talk.notebook, talk.id, ['Italy'], 'Remove it.', true)
    );

    it('has a bar that pulses while an agent has the request', () => {
      draw();
      expect(bars()).toEqual(['true']);
    });

    it('has a bar that does not pulse once no agent has the request', () => {
      draw({ unasked: ['Italy'] });
      expect(bars()).toEqual([null]);
    });

    it('asks again in the row', () => {
      const onResume = jest.fn(async () => undefined);
      draw({ unasked: ['Italy'], onResume });
      act(() => host.querySelector<HTMLElement>('.groundwork-stop')!.click());
      expect(onResume).toHaveBeenCalledWith('Italy');
    });
  });

  it('does not wait for a task that the person stopped with the question', () => {
    talk.write('Italy', { state: 'waiting', started: at(40) });
    draw();
    expect(host.querySelector('[data-end="waits"]')).toBeNull();
  });

  it('counts the agents of a group that are not shown', () => {
    draw({ groups: [{ ...group('Keep the year', ['Greece']), count: 3 }] });
    expect(host.querySelector('.groundwork-graph-title')!.textContent).toBe(
      'Keep the year3, 1 shown'
    );
  });

  it('tells how long no agent gave a sign', () => {
    const [start, end] = [at(3700), at(3760)].map(Date.parse);
    const { conversation } = talk.data;
    const spans = spansOf(conversation, Date.parse(at(120)));
    draw({ spans: [...spans, { start, end }] });
    expect(
      host.querySelector<HTMLElement>('.groundwork-axis-pause')!.title
    ).toBe('No agent gave a sign for 60 min.');
  });

  it('has room for a whole name beside its button', () => {
    const name = 'Long name of a task';
    const [greece] = talk.data.tasks;
    const task = { ...greece, name, state: 'working' as const };
    draw({ tasks: [task], groups: [group(null, [name])], isLive: true });
    expect(roomFor(name)).toBeGreaterThan(7 * name.length);
  });

  it('has room for the end of long names that differ only there', () => {
    jest.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    const names = ['AEL', 'AEM'].map(end => `liver hepatocyte ENCSR000${end}`);
    const [greece] = talk.data.tasks;
    const tasks = names.map(name => ({ ...greece, name }));
    draw({ tasks, groups: [group(null, names)] });
    jest.restoreAllMocks();
    expect(roomFor(names[0])).toBeGreaterThan(7 * names[0].length);
  });

  it('picks an agent', () => {
    const onPick = jest.fn();
    draw({ onPick });
    act(() => row('Italy').click());
    expect(onPick.mock.calls).toEqual([[{ task: 'Italy' }]]);
  });

  it('shows all agents again after a second click', () => {
    const onPick = jest.fn();
    draw({ onPick, picked: { task: 'Italy' } });
    act(() => row('Italy').click());
    expect(onPick.mock.calls).toEqual([[null]]);
  });

  it('picks a line', () => {
    const onPick = jest.fn();
    draw({ onPick });
    const [, line] = host.querySelectorAll('.groundwork-line');
    act(() => {
      line.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onPick.mock.calls).toEqual([[{ from: 'Greece', to: 'Spain' }]]);
  });

  describe('where two lines run side by side', () => {
    const near = (): string | undefined =>
      host.querySelector('.groundwork-line[data-near] title')?.textContent ??
      undefined;

    /** The pointer is at the end of the first line, where the second one covers it. */
    const point = (type: string, target?: Element): void => {
      const [first, second] = host.querySelectorAll('.groundwork-line');
      const [clientX, clientY] = first
        .querySelector('path')!
        .getAttribute('d')!
        .split(/[ C]/)
        .slice(-2)
        .map(Number);
      const place = { clientX, clientY, bubbles: true };
      act(() => {
        (target ?? second).dispatchEvent(new MouseEvent(type, place));
      });
    };

    it('has the one closest to the pointer on top', () => {
      draw();
      point('mousemove');
      expect(near()).toBe('Italy used the message of Greece');
    });

    it('picks the one closest to the pointer', () => {
      const onPick = jest.fn();
      draw({ onPick });
      point('mousemove');
      point(
        'click',
        host.querySelector('.groundwork-lines')!.lastElementChild!
      );
      expect(onPick.mock.calls).toEqual([[{ from: 'Greece', to: 'Italy' }]]);
    });

    it('has none on top once the pointer is gone', () => {
      draw();
      point('mousemove');
      point('mouseout');
      expect(near()).toBeUndefined();
    });
  });

  it('goes to the next agent with the arrow keys', () => {
    draw();
    act(() => row('Greece').focus());
    press(row('Greece'), 'ArrowDown');
    expect((document.activeElement as HTMLElement).dataset.task).toBe('Peru');
  });

  it('has one row in the order of the Tab key', () => {
    draw();
    const inOrder = host.querySelectorAll('[data-task][tabindex="0"]');
    expect(inOrder).toHaveLength(1);
  });

  it('goes to the message before with the arrow keys', () => {
    const onTime = jest.fn();
    draw({ onTime, at: Date.parse(at(75)) });
    press(slider(), 'ArrowLeft');
    expect(onTime).toHaveBeenCalledWith(70_000);
  });

  it('goes to the end of the time', () => {
    const onTime = jest.fn();
    draw({ onTime, at: Date.parse(at(75)) });
    press(slider(), 'End');
    expect(onTime).toHaveBeenCalledWith(null);
  });

  it('tells a screen reader the time', () => {
    draw({ at: Date.parse(at(75)) });
    expect(slider().getAttribute('aria-valuetext')).toBe('1:15 of 1:40');
  });

  describe('while an agent works', () => {
    beforeEach(() => talk.write('Peru', { state: 'working', started: at(5) }));

    const stop = (): HTMLElement =>
      host.querySelector<HTMLElement>('.groundwork-stop')!;

    it('stops only that agent', () => {
      const onStopTask = jest.fn();
      draw({ onStopTask, isLive: true });
      act(() => stop().click());
      expect(onStopTask.mock.calls).toEqual([['Peru']]);
    });

    it('does not pick the row of the agent that it stops', () => {
      const onPick = jest.fn();
      draw({ onPick, isLive: true });
      act(() => stop().click());
      expect(onPick).not.toHaveBeenCalled();
    });

    it('has no button at an earlier time', () => {
      draw({ at: Date.parse(at(42)), isLive: true });
      expect(stop()).toBeNull();
    });

    it.each([
      ['it', stopTask],
      ['all agents', haltTasks]
    ])('shows that its work ended after the person stopped %s', (_, end) => {
      end(talk.notebook, talk.id, 'Peru');
      draw();
      expect(host.querySelectorAll('[data-end="stopped"]')).toHaveLength(1);
    });

    describe('that the person stopped with all others', () => {
      beforeEach(() => haltTasks(talk.notebook, talk.id));

      it('is stopped', () => {
        draw();
        expect(states()).toContain('Peru: stopped');
      });

      it('waits once the other tasks can start', () => {
        draw({ halted: false });
        expect(states()).toContain('Peru: waiting');
      });
    });
  });
});
