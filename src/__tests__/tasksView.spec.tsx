import { nullTranslator } from '@jupyterlab/translation';
import * as React from 'react';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import type { ILink } from '../messages';
import * as moves from '../moves';
import type { ITask } from '../tasks';
import type { ITasksGridProps } from '../tasksView';
import type { TileState } from '../tasksView';
import { TasksGrid, tileWidth } from '../tasksView';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const task = (name: string, state: Partial<ITask> = {}): ITask => ({
  name,
  notebook: `checks/${name}.ipynb`,
  state: 'waiting',
  disputes: [],
  ...state
});
const done = { state: 'done', finding: 'Agrees' } as const;
const link = (from: string, to: string, more: Partial<ILink> = {}): ILink => ({
  from,
  to,
  kind: 'follows',
  disagrees: false,
  message: { task: from, text: 'Leave 2015 out', at: '1' },
  read: 1,
  words: `As ${from}`,
  said: 2,
  isFinding: true,
  isEarlier: false,
  differences: [],
  isSettled: false,
  ...more
});

describe('TasksGrid', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const draw = (props: Partial<ITasksGridProps>): void => {
    act(() =>
      root.render(
        <TasksGrid
          question="q"
          tasks={[]}
          chat={true}
          split={{ instructions: 'Compare {task}.' }}
          load={async () => []}
          onOpen={() => undefined}
          onShow={() => undefined}
          onRelease={() => undefined}
          onDoubleCheck={async () => undefined}
          onStart={async () => undefined}
          onStop={() => undefined}
          onPause={() => undefined}
          onStopTask={() => undefined}
          onResume={async () => undefined}
          onOpenTable={() => undefined}
          options={[]}
          messages={[]}
          readLinks={() => []}
          onShowMessages={() => undefined}
          onReopen={async () => undefined}
          onDecide={() => undefined}
          onUndo={() => undefined}
          onResolve={() => undefined}
          silent={[]}
          unasked={[]}
          rendermime={{} as any}
          trans={nullTranslator.load('whybook_groundwork')}
          {...props}
        />
      )
    );
  };

  const button = (text: string): HTMLButtonElement | undefined =>
    [...host.querySelectorAll('button')].find(each =>
      each.textContent!.includes(text)
    );
  const type = (field: HTMLInputElement, text: string): void => {
    const { set } = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )!;
    act(() => {
      set!.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const click = (text: string): Promise<void> =>
    act(async () => button(text)!.click());
  const names = (): (string | null)[] =>
    [...host.querySelectorAll('.groundwork-tile-name')].map(
      each => each.textContent
    );
  const clickTile = (state: TileState): Promise<void> =>
    act(async () =>
      host.querySelector<HTMLElement>(`[data-state="${state}"]`)!.click()
    );

  it('shows the state of a task as an icon', () => {
    draw({
      tasks: [
        task('a', { state: 'stopped' }),
        task('b', done),
        task('c', { ...done, decision: 'agreed' }),
        task('d', { ...done, look: true }),
        task('e', { state: 'stuck' })
      ]
    });
    const icons = host.querySelectorAll('.groundwork-tile [data-icon]');
    expect([...icons].map(each => each.getAttribute('data-icon'))).toEqual([
      'ui-components:stop',
      'ui-components:check',
      'groundwork:double-check',
      'ui-components:error',
      'groundwork:stuck'
    ]);
  });

  it('counts what is done and what needs a look', () => {
    draw({
      tasks: [task('a', done), task('b', { ...done, look: true }), task('c')]
    });
    expect(host.querySelector('[role="status"]')!.textContent).toBe(
      '2 of 3 tasks done1 needs a look'
    );
  });

  it('shows the agents over time before the first message', async () => {
    const onShowMessages = jest.fn();
    draw({ tasks: [task('Chile')], onShowMessages });
    await click('Show the agents over time');
    expect(onShowMessages).toHaveBeenCalledWith();
  });

  it('shows the finding of the task that the person chooses', async () => {
    draw({ tasks: [task('Chile', done), task('Peru')] });
    await click('Chile');
    expect(host.querySelector('.groundwork-detail')!.textContent).toContain(
      'Chile: Agrees'
    );
  });

  describe('with a stopped task', () => {
    const stopped = { state: 'stopped' as const };

    it('counts it', () => {
      draw({ tasks: [task('Chile', done), task('Peru', stopped)] });
      expect(host.querySelector('[role="status"]')!.textContent).toBe(
        '1 of 2 tasks done1 stopped'
      );
    });

    it('shows it on its tile', () => {
      draw({ tasks: [task('Chile', stopped)] });
      expect(button('Chile')!.dataset.state).toBe('stopped');
    });

    it.each([
      [undefined, 'Its agent does not know it yet, so it can go on.'],
      [true as const, 'Another subagent can go on.']
    ])('tells who goes on (%s)', async (told, words) => {
      draw({ tasks: [task('Chile', { ...stopped, told })] });
      await click('Chile');
      expect(host.textContent).toContain(words);
    });

    describe('that goes on without a chat', () => {
      const copied = 'Paste the request into the chat';

      beforeEach(async () => {
        const tasks = [task('Chile', { ...stopped, told: true })];
        draw({ tasks, chat: false });
        await click('Chile');
        await click('Resume');
        draw({ tasks: [task('Chile', { resumed: true })], chat: false });
      });

      it('tells where the request goes', () => {
        expect(host.textContent).toContain(copied);
      });

      it('no longer tells it after "Undo"', () => {
        draw({ tasks: [task('Chile', done)], chat: false });
        expect(host.textContent).not.toContain(copied);
      });
    });
  });

  describe('with a task that the agent of the chat did not give to anybody', () => {
    const tasks = [task('Chile', { taken_away: true, wanted: true })];

    it('says that nobody has it', async () => {
      draw({ tasks, unasked: ['Chile'] });
      await click('Chile');
      expect(host.textContent).toContain('No agent has taken this yet.');
    });

    it('asks for an agent again', async () => {
      const onResume = jest.fn(async () => undefined);
      draw({ tasks, unasked: ['Chile'], onResume });
      await click('Chile');
      await click('Ask again');
      expect(onResume).toHaveBeenCalledWith('Chile');
    });

    it('does not ask while an agent has the request', async () => {
      draw({ tasks });
      await click('Chile');
      expect(button('Ask again')).toBeUndefined();
    });

    it('tells where the request goes without a chat', async () => {
      draw({ tasks, unasked: ['Chile'], chat: false });
      await click('Chile');
      await click('Ask again');
      expect(host.textContent).toContain('Paste the request into the chat');
    });
  });

  it.each<[string, Partial<ITask>, string]>([
    ['that no agent had', {}, 'No agent has started on this yet.'],
    [
      'that goes on',
      { resumed: true, wanted: true },
      'Waiting for another agent to go on with this.'
    ],
    [
      'that the person took from an agent',
      { taken_away: true, wanted: true },
      'Waiting for another agent.'
    ],
    [
      'that the person stopped with the question',
      { taken_away: true },
      'You stopped the agent that worked on this.'
    ]
  ])('says why a task %s waits', async (_, state, words) => {
    draw({ tasks: [task('Chile', state)] });
    await click('Chile');
    expect(host.querySelector('.groundwork-detail')!.textContent).toContain(
      words
    );
  });

  it('starts the other tasks with the note of the person', async () => {
    const onStart = jest.fn(async () => undefined);
    draw({ tasks: [task('a', done), task('b'), task('c')], limit: 1, onStart });
    await click('Start the other 2');
    expect(onStart).toHaveBeenCalledWith('');
  });

  it('has no button for the other tasks while agents do the first ones', () => {
    draw({
      tasks: [task('a', { state: 'working' }), task('b'), task('c')],
      limit: 1
    });
    expect(button('Start the other')).toBeUndefined();
  });

  describe('during the countdown', () => {
    const tasks = [task('a', done), task('b'), task('c')];
    const onPause = jest.fn();
    const onStart = jest.fn(async () => undefined);
    const drawCountdown = (): void =>
      draw({
        tasks,
        limit: 1,
        startsAt: Date.now() + 30000,
        startsAfter: 30,
        onPause,
        onStart
      });

    beforeEach(() => {
      jest.clearAllMocks();
      jest.useFakeTimers();
      drawCountdown();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const time = (): string =>
      host.querySelector('[role="timer"]')!.textContent!;

    it('shows how many tasks start and when', () => {
      expect(time()).toBe('The other 2 tasks start in 30 s.');
    });

    it('counts down', () => {
      act(() => jest.advanceTimersByTime(12000));
      expect(time()).toBe('The other 2 tasks start in 18 s.');
    });

    it('starts the other tasks on a click', async () => {
      await click('Start now');
      expect(onStart).toHaveBeenCalledTimes(1);
    });

    it('does not pause on the click that starts the tasks', async () => {
      await click('Start now');
      expect(onPause).not.toHaveBeenCalled();
    });

    it('pauses when the person opens a finding', async () => {
      await click('a');
      expect(onPause).toHaveBeenCalled();
    });

    it('moves the focus to the note after "Pause"', async () => {
      await click('Pause');
      draw({ tasks, limit: 1, startsAfter: 30, onStart });
      expect(document.activeElement?.getAttribute('placeholder')).toBe(
        'Tell the agents more (optional)'
      );
    });
  });

  it('tells about the countdown while agents do the first tasks', () => {
    draw({
      tasks: [task('a', { state: 'working' }), task('b'), task('c')],
      limit: 1,
      startsAfter: 30
    });
    expect(host.textContent).toContain(
      'The other 2 tasks start 30 s after the first finding.'
    );
  });

  it('tells where the request goes without a chat', async () => {
    draw({ tasks: [task('a', done), task('b')], limit: 1, chat: false });
    await click('Start the other task');
    expect(host.textContent).toContain('Paste the request into the chat');
  });

  it('no longer tells where the request goes once an agent works', async () => {
    const more = { limit: 1, chat: false };
    draw({ ...more, tasks: [task('a', done), task('b')] });
    await click('Start the other task');
    draw({
      ...more,
      tasks: [task('a', done), task('b', { state: 'working' })]
    });
    expect(host.textContent).not.toContain('Paste the request into the chat');
  });

  describe('with the three dots', () => {
    const tasks = [
      task('Chile', { ...done, decision: 'agreed' }),
      task('Peru', done)
    ];

    const choose = async (words: string): Promise<void> => {
      act(() => host.querySelector<HTMLElement>('.groundwork-more')!.click());
      const items = document.querySelectorAll('.groundwork-menu li');
      const item = [...items].find(each => each.textContent!.includes(words))!;
      const place = [...items].indexOf(item);
      await act(async () => {
        for (const keyCode of [...Array(place + 1).fill(40), 13]) {
          item
            .closest('.groundwork-menu')!
            .dispatchEvent(new KeyboardEvent('keydown', { keyCode }));
        }
      });
    };

    it('has them only once there is a finding', () => {
      draw({ tasks: [task('Chile'), task('Peru')] });
      expect(host.querySelector('.groundwork-more')).toBeNull();
    });

    it('asks for all tasks again, also those that the person agreed with', async () => {
      const onReopen = jest.fn(async () => undefined);
      draw({ tasks, onReopen });
      await choose('Do all 2 tasks again');
      expect(onReopen).toHaveBeenCalledWith(
        ['Chile', 'Peru'],
        'Do this from the beginning, without the earlier finding.',
        undefined
      );
    });

    it('leaves the page where it is when an open finding starts again', async () => {
      const nextFrame = (): Promise<void> =>
        act(async () => {
          await new Promise(resolve => setTimeout(resolve, 50));
        });
      const scroll = jest.spyOn(moves, 'scrollToFinding');
      draw({ tasks });
      await click('Peru');
      await nextFrame();
      const before = scroll.mock.calls.length;
      draw({ tasks: [task('Chile', done), task('Peru', { before: 'Yes' })] });
      await nextFrame();
      const after = scroll.mock.calls.length;
      scroll.mockRestore();
      expect([before > 0, after - before]).toEqual([true, 0]);
    });

    it('tells where the request goes without a chat', async () => {
      draw({ tasks, chat: false });
      await choose('Double-check the findings');
      expect(host.textContent).toContain('Paste the request into the chat');
    });

    it('no longer tells where the request goes once an agent reads the findings', async () => {
      draw({ tasks, chat: false });
      await choose('Double-check the findings');
      const doubleCheck = { findings: 2, disputed: [] };
      draw({ tasks, chat: false, doubleCheck });
      expect(host.textContent).not.toContain('Paste the request');
    });
  });

  describe('after an agent double-checked the findings', () => {
    const disputes = [{ by: 'Codex', text: 'It is 4', resolved: false }];
    const tasks = [
      task('Chile', done),
      task('Peru', { ...done, disputes }),
      task('Kenya', { ...done, look: true })
    ];
    const doubleCheck = { by: 'Codex', findings: 3, disputed: ['Peru'] };
    const result = (): string | undefined =>
      host.querySelector('.groundwork-shown')?.textContent?.trim();

    it('counts the findings that do not match', () => {
      draw({ tasks, doubleCheck });
      expect(result()).toBe(
        'Codex double-checked 3 findings. 1 does not match the output of its code. Show it'
      );
    });

    it('tells that it found no mistake', () => {
      draw({ tasks, doubleCheck: { ...doubleCheck, disputed: [] } });
      expect(result()).toBe(
        'Codex double-checked 3 findings. It found no mistake.'
      );
    });

    it('tells how many findings it did not read', () => {
      draw({ tasks, doubleCheck: { ...doubleCheck, findings: 2 } });
      expect(result()).toContain('Codex double-checked 2 of 3 findings.');
    });

    it('has no result while the agent works', () => {
      draw({ tasks, doubleCheck: { ...doubleCheck, by: undefined } });
      expect(result()).toBeUndefined();
    });

    it('lists only the findings that do not match', async () => {
      draw({ tasks, doubleCheck });
      await click('Show it');
      const tiles = [...host.querySelectorAll('.groundwork-tile-name')];
      expect(tiles.map(each => each.textContent)).toEqual(['Peru']);
    });

    it('tells an agent what is wrong with the finding', async () => {
      const onReopen = jest.fn(async () => undefined);
      draw({ tasks, onReopen });
      await click('Peru');
      await click('Tell an agent to do it again');
      expect(onReopen).toHaveBeenCalledWith(['Peru'], 'Peru: It is 4', true);
    });

    it('asks again about a finding that the person agreed with before', async () => {
      const agreed = { ...done, disputes, decision: 'agreed' as const };
      draw({ tasks: [task('Peru', agreed), task('Chile', done)] });
      await click('Peru');
      expect(button('It is right')).toBeDefined();
    });
  });

  it.each([
    ['agreed', 'You agreed with the earlier finding: Yes'],
    ['corrected', 'You wrote the earlier finding: Yes']
  ] as const)(
    'shows what the person %s until the new finding',
    async (decision, words) => {
      const last = { state: 'done' as const, finding: 'Yes', decision };
      const again = { state: 'working' as const, before: 'Yes', last };
      draw({ tasks: [task('Peru', again), task('Chile')] });
      await click('Peru');
      const { textContent } = host.querySelector('.groundwork-detail')!;
      expect([textContent, button('Peru')!.title]).toEqual([
        expect.stringContaining(`An agent is doing it again. ${words}`),
        `Peru: an agent is working on it. ${words}`
      ]);
    }
  );

  describe('after the person agrees with a finding', () => {
    const names = ['Chile', 'Peru'];
    const look = names.map(name => task(name, { ...done, look: true }));

    const agree = async (): Promise<void> => {
      button('It is right')!.focus();
      await click('It is right');
    };

    it('moves the focus to the tile of the task when no other needs a look', async () => {
      draw({ tasks: [look[0], task('Peru', done)] });
      await click('Chile');
      await agree();
      expect(document.activeElement).toBe(button('Chile'));
    });

    it('moves the focus to the filter after the last finding of the list', async () => {
      draw({ tasks: [look[0], task('Peru', done)] });
      await click('Need a look');
      await click('Chile');
      await agree();
      expect(document.activeElement).toBe(button('Need a look'));
    });

    it('opens the next finding of the list below its row', async () => {
      draw({ tasks: look });
      await click('Need a look');
      await click('Chile');
      await agree();
      const below = button('Peru')!.nextElementSibling!;
      expect(below.contains(document.activeElement)).toBe(true);
    });
  });

  it('gives a task back when its agent stopped', async () => {
    const onRelease = jest.fn();
    const working = task('Chile', { state: 'working' });
    draw({ tasks: [working, task('Peru')], onRelease });
    await click('Chile');
    await click('Let another agent take it');
    expect(onRelease).toHaveBeenCalledWith([working]);
  });

  describe('with agents that made different choices', () => {
    const shift = { text: 'Shift all regions', tasks: ['a'] };
    const drop = { text: 'Leave the rows out', tasks: ['b', 'c'] };
    const tasks = ['a', 'b', 'c'].map(name => task(name, done));

    it('marks the tasks with another option', async () => {
      draw({ tasks, options: [shift, drop] });
      await click('Shift all regions');
      expect(
        [...host.querySelectorAll('[data-other]')].map(each => each.textContent)
      ).toEqual(['b', 'c']);
    });

    describe('one filter at a time', () => {
      beforeEach(() => {
        const look = task('a', { ...done, look: true });
        draw({ tasks: [look, ...tasks.slice(1)], options: [shift, drop] });
      });

      it('shows the tiles of all tasks for an option', async () => {
        await click('Need a look');
        await click('Leave the rows out');
        expect(host.querySelectorAll('.groundwork-tile')).toHaveLength(3);
      });

      it('marks no option after a filter', async () => {
        await click('Leave the rows out');
        await click('Need a look');
        expect(host.querySelectorAll('[data-other]')).toHaveLength(0);
      });
    });

    it('asks for one option in the other tasks', async () => {
      const onReopen = jest.fn(async () => undefined);
      draw({ tasks, options: [shift, drop], onReopen });
      await click('Shift all regions');
      await click('Use this for the other 2 too');
      expect(onReopen).toHaveBeenCalledWith(
        ['b', 'c'],
        'Do this in every task: Shift all regions'
      );
    });

    it('leaves the tasks that the person decided on as they are', async () => {
      const onReopen = jest.fn(async () => undefined);
      const decided = task('b', { ...done, decision: 'agreed' });
      draw({
        tasks: [tasks[0], decided, tasks[2]],
        options: [shift, drop],
        onReopen
      });
      await click('Shift all regions');
      const note = host.querySelector('.groundwork-task-options')!.textContent;
      await click('Use this for the other one too');
      expect([note, onReopen.mock.calls]).toEqual([
        expect.stringContaining('1 that you decided on stays as it is.'),
        [[['c'], 'Do this in every task: Shift all regions']]
      ]);
    });

    describe('in two choices', () => {
      const repair = 'how to repair a year';
      const scale = 'how to scale the columns';
      const options = [
        { ...shift, choice: repair },
        { ...drop, choice: repair },
        { choice: scale, text: 'Divide by the spread', tasks: ['a', 'b'] },
        { choice: scale, text: 'Leave the rows out', tasks: ['c'] }
      ];

      it('names each choice before its options', () => {
        draw({ tasks, options });
        const lists = [...host.querySelectorAll('.groundwork-task-options')];
        expect(
          lists.map(each => each.querySelector('span')!.textContent)
        ).toEqual([
          'The agents made different choices for "how to repair a year":',
          'The agents made different choices for "how to scale the columns":'
        ]);
      });

      it('tells the agents which choice an option is about', async () => {
        const onReopen = jest.fn(async () => undefined);
        draw({ tasks, options, onReopen });
        await click('Divide by the spread');
        await click('Use this for the other one too');
        expect(onReopen).toHaveBeenCalledWith(
          ['c'],
          'Do this in every task (how to scale the columns): Divide by the spread'
        );
      });
    });
  });

  it('shows what the agents told each other', () => {
    const messages = [{ task: 'Chile', text: 'Check 2015', at: '1' }];
    draw({ tasks: [task('Chile')], messages });
    expect(host.querySelector('.groundwork-messages li')!.textContent).toBe(
      'Chile: Check 2015'
    );
  });

  it('marks a message that the person took back', () => {
    const messages = [
      { text: 'Do it again', at: '1', taken_back: true as const }
    ];
    draw({ tasks: [task('Chile')], messages });
    expect(host.querySelector('.groundwork-messages li')!.textContent).toBe(
      'You: Do it again You took it back.'
    );
  });

  it('shows only the tasks that need a look', async () => {
    const tasks = [task('Chile', { ...done, look: true }), task('Peru', done)];
    draw({ tasks });
    await click('Need a look');
    const names = [...host.querySelectorAll('.groundwork-tile-name')];
    expect(names.map(each => each.textContent)).toEqual(['Chile']);
  });

  describe('with hidden tiles', () => {
    const chile = task('Chile', { ...done, look: true });
    const shown = (): string | undefined =>
      host.querySelector('.groundwork-shown')?.textContent ?? undefined;

    it('counts the tiles that a filter leaves', async () => {
      draw({ tasks: [chile, task('Peru', done)] });
      await click('Need a look');
      expect(shown()).toBe('1 of 2 shown. Show all');
    });

    it('counts when no tile is left', async () => {
      draw({ tasks: [chile, task('Peru', done)] });
      await click('Need a look');
      draw({ tasks: [task('Chile', done), task('Peru', done)] });
      expect(shown()).toBe('0 of 2 shown. Show all');
    });

    it('shows all tiles again', async () => {
      draw({ tasks: [chile, task('Peru', done)] });
      await click('Need a look');
      await click('Show all');
      expect(host.querySelectorAll('.groundwork-tile')).toHaveLength(2);
    });

    it('empties the search field', async () => {
      const tasks = Array.from({ length: 30 }, (_, i) => task(`Region ${i}`));
      draw({ tasks });
      const field = host.querySelector<HTMLInputElement>('[type="search"]')!;
      type(field, 'Region 29');
      await click('Show all');
      expect(field.value).toBe('');
    });

    it('has no count while all tiles are shown', () => {
      draw({ tasks: [chile, task('Peru', done)] });
      expect(shown()).toBeUndefined();
    });
  });

  it.each<[string, Partial<ITask>]>([
    ['Need a look', { ...done, look: true }],
    ['Different assumption', { ...done, assumed_differently: 'another year' }],
    ['Not checked', done]
  ])('keeps the filter "%s" until the person ends it', async (name, state) => {
    const checked = { ...done, decision: 'agreed' } as const;
    const chile = task('Chile', checked);
    draw({ tasks: [chile, task('Peru', state)] });
    await click(name);
    draw({ tasks: [chile, task('Peru', checked)] });
    expect(button(name)?.textContent).toBe(`${name} 0`);
  });

  describe('after the person agreed with a finding', () => {
    beforeEach(() => {
      const chile = task('Chile', { ...done, decision: 'agreed' });
      draw({ tasks: [chile, task('Peru', done), task('Iran')] });
    });

    it('marks its tile', () => {
      expect(
        [...host.querySelectorAll('[data-state="checked"]')].map(
          each => each.textContent
        )
      ).toEqual(['Chile']);
    });

    it('can show only the findings that are not checked', async () => {
      await click('Not checked');
      expect(
        [...host.querySelectorAll('.groundwork-tile-name')].map(
          each => each.textContent
        )
      ).toEqual(['Peru']);
    });
  });

  it('starts the other tasks while an agent of the first ones is silent', () => {
    const tasks = [task('a', done), task('b', { state: 'working' }), task('c')];
    draw({ tasks, limit: 2 });
    expect(button('Start the other task')).toBeDefined();
  });

  it('offers the task of a silent agent to another one', async () => {
    const onRelease = jest.fn();
    const chile = task('Chile', { state: 'working' });
    draw({ tasks: [chile], silent: ['Chile'], onRelease });
    await click('Let another agent take it');
    expect(onRelease).toHaveBeenCalledWith([
      expect.objectContaining({ name: 'Chile' })
    ]);
  });

  describe('with two tasks that are stuck', () => {
    const stuck = { state: 'stuck', why: 'No kernel.' } as const;
    const [chile, peru] = [task('Chile', stuck), task('Peru', stuck)];
    const tasks = [chile, peru, task('Iran', { state: 'working' })];

    it('has their reason once', () => {
      draw({ tasks });
      expect(host.querySelector('[role="status"]')!.textContent).toBe(
        '0 of 3 tasks done1 agent is working2 tasks are stuck. No kernel. Let other agents take them'
      );
    });

    it('gives both to other agents', async () => {
      const onRelease = jest.fn();
      draw({ tasks, onRelease });
      await click('Let other agents take them');
      expect(onRelease).toHaveBeenCalledWith([chile, peru]);
    });

    it('has a state of its own on their tiles', () => {
      draw({ tasks });
      expect(button('Chile')!.dataset.state).toBe('stuck');
    });

    it('tells a screen reader that they are stuck', () => {
      draw({ tasks });
      expect(button('Chile')!.getAttribute('aria-label')).toBe('Chile: stuck');
    });

    it('does not count them among the findings that need a look', () => {
      draw({ tasks: [...tasks, task('Togo', { ...done, look: true })] });
      expect(button('Need a look')!.textContent).toBe('Need a look 1');
    });

    it('can show only them', async () => {
      draw({ tasks });
      await click('Stuck');
      expect(names()).toEqual(['Chile', 'Peru']);
    });

    it('lists them for another place', async () => {
      draw({ tasks });
      draw({ tasks, wanted: { filter: 'stuck' } });
      await act(async () => undefined);
      expect(names()).toEqual(['Chile', 'Peru']);
    });

    it('does not open one after a decision about a finding', async () => {
      draw({ tasks: [...tasks, task('Togo', done)] });
      await click('Togo');
      await click('It is right');
      expect(button('Togo')!.getAttribute('aria-pressed')).toBe('true');
    });

    it('has the reason in the tooltip of a tile', () => {
      draw({ tasks });
      expect(button('Chile')!.title).toContain('No kernel.');
    });

    it('has the reason in an open tile', async () => {
      draw({ tasks });
      await click('Chile');
      expect(host.querySelector('.groundwork-detail')!.textContent).toContain(
        'No kernel.'
      );
    });

    it('gives an open one to another agent', async () => {
      const onRelease = jest.fn();
      draw({ tasks, onRelease });
      await click('Chile');
      await click('Let another agent take it');
      expect(onRelease).toHaveBeenCalledWith([chile]);
    });
  });

  it('restores a finding that the person asked for again', async () => {
    const onUndo = jest.fn();
    const chile = task('Chile', { finding: 'Agrees', before: 'Agrees' });
    draw({ tasks: [chile], onUndo });
    await click('Chile');
    await click('Undo');
    expect(onUndo).toHaveBeenCalledWith(chile);
  });

  it('sends a message to the agents with Enter', async () => {
    const onReopen = jest.fn(async () => undefined);
    const messages = [{ task: 'Chile', text: 'Check 2015', at: '1' }];
    draw({ tasks: [task('Chile')], messages, onReopen });
    const field = host.querySelector('.groundwork-messages input')!;
    type(field as HTMLInputElement, 'Use the median');
    await act(async () => {
      const init = { key: 'Enter', bubbles: true };
      field.dispatchEvent(new KeyboardEvent('keydown', init));
    });
    expect(onReopen).toHaveBeenCalledWith([], 'Use the median', true);
  });

  it('keeps that the person agrees with a finding', async () => {
    const onDecide = jest.fn();
    const chile = task('Chile', { ...done, look: true });
    draw({ tasks: [chile], onDecide });
    await click('Chile');
    await click('It is right');
    expect(onDecide).toHaveBeenCalledWith(chile);
  });

  it('shows a task that the person opened from another place', async () => {
    const tasks = [task('Chile', done), task('Peru', done)];
    draw({ tasks });
    draw({ tasks, wanted: { name: 'Peru' } });
    await act(async () => undefined);
    expect(host.querySelector('.groundwork-detail')!.textContent).toContain(
      'Peru: Agrees'
    );
  });

  it('lists the findings that need a look for another place', async () => {
    const tasks = [task('Chile', { ...done, look: true }), task('Peru', done)];
    draw({ tasks });
    draw({ tasks, wanted: { filter: 'open' } });
    await act(async () => undefined);
    const names = [...host.querySelectorAll('.groundwork-tile-name')];
    expect(names.map(each => each.textContent)).toEqual(['Chile']);
  });

  it('stops the agents', async () => {
    const onStop = jest.fn();
    const tasks = [task('a', done), task('b', { state: 'working' })];
    draw({ tasks, onStop });
    await click('Stop, keep the one that is done');
    expect(onStop).toHaveBeenCalled();
  });

  it('starts the tasks that wait when no agent works', async () => {
    const onStart = jest.fn(async () => undefined);
    draw({ tasks: [task('a', done), task('b'), task('c')], onStart });
    await click('Start the other 2');
    expect(onStart).toHaveBeenCalled();
  });

  it('can stop while the agent in the chat works', () => {
    draw({ tasks: [task('a', done), task('b')], asked: true });
    expect(button('Stop, keep the one that is done')).toBeDefined();
  });

  it('tells how many tasks are not done after the person stopped', () => {
    const tasks = [task('a'), task('b', { state: 'stopped' })];
    draw({ tasks, limit: 0, halted: true });
    expect(host.textContent).toContain('You stopped this. 2 tasks are not');
  });

  it('does not wait for a first finding after the person stopped', () => {
    const working = task('b', { state: 'working' });
    draw({ tasks: [task('a'), working], limit: 0, halted: true });
    expect(host.textContent).not.toContain('You see the first');
  });

  it('counts no silent agent among those that work', () => {
    const tasks = ['a', 'b'].map(name => task(name, { state: 'working' }));
    draw({ tasks, silent: ['b'] });
    expect(host.textContent).toContain('1 agent is working');
  });

  it('uses the words of the person with Enter', async () => {
    const onDecide = jest.fn();
    const chile = task('Chile', done);
    draw({ tasks: [chile], onDecide });
    await click('Chile');
    const field = host.querySelector('.groundwork-decide input')!;
    type(field as HTMLInputElement, 'No, 4');
    await act(async () => {
      const init = { key: 'Enter', bubbles: true };
      field.dispatchEvent(new KeyboardEvent('keydown', init));
    });
    expect(onDecide).toHaveBeenCalledWith(chile, 'No, 4');
  });

  it('shows that the code of a task gave a different result', async () => {
    const changed = task('Chile', { ...done, changed: 'ran' });
    draw({ tasks: [changed] });
    await click('Chile');
    expect(host.textContent).toContain(
      'The code now gives a different result.'
    );
  });

  it('shows a dispute of a task, and resolves it', async () => {
    const onResolve = jest.fn();
    const dispute = { by: 'Codex', text: 'Wrong rows', resolved: false };
    const disputes = [dispute];
    const chile = task('Chile', { ...done, notebook: null, disputes });
    draw({ tasks: [chile], onResolve });
    await click('Chile');
    await click('Resolve');
    expect(onResolve).toHaveBeenCalledWith(chile, dispute);
  });

  it('shows the setup and the note that the agents get', () => {
    const split = { instructions: 'Compare {task}.', setup: 'x = 1' };
    draw({ split, note: 'Leave 2015 out' });
    const { textContent } = host.querySelector('.groundwork-instructions')!;
    expect(textContent).toMatch(/x = 1.*Leave 2015 out/);
  });

  it('shows the invisible characters of the note as text', () => {
    const split = { instructions: 'Compare {task}.' };
    draw({ split, note: `a${String.fromCharCode(0x200b)}b` });
    const { textContent } = host.querySelector('.groundwork-instructions')!;
    expect(textContent).toContain('a\\u200bb');
  });

  it('shows the invisible characters of a message as text', () => {
    const text = `a${String.fromCharCode(0x200b)}b`;
    draw({ tasks: [task('Chile')], messages: [{ text, at: '1' }] });
    expect(host.querySelector('.groundwork-messages li')!.textContent).toBe(
      'You: a\\u200bb'
    );
  });

  describe('with findings of three levels', () => {
    const levels = { Chile: 'note', Iran: 'look', Peru: 'critical' } as const;
    const tasks = Object.entries(levels).map(([name, level]) =>
      task(name, { ...done, look: true, level })
    );
    const icons = (): (string | null)[] =>
      [...host.querySelectorAll('.groundwork-tile [data-icon]')].map(each =>
        each.getAttribute('data-icon')
      );

    it('shows each level as an icon', () => {
      draw({ tasks });
      expect(icons()).toEqual([
        'groundwork:note',
        'ui-components:error',
        'groundwork:critical'
      ]);
    });

    it('counts the findings of each level', () => {
      draw({ tasks });
      const summary = host.querySelector('.groundwork-summary')!;
      expect(summary.textContent).toBe(
        '3 of 3 tasks done1 critical1 needs a look1 note'
      );
    });

    it.each([
      ['Critical', 'Peru'],
      ['Need a look', 'Iran'],
      ['Notes', 'Chile']
    ])('lists only the findings of the level "%s"', async (words, name) => {
      draw({ tasks });
      await click(words);
      expect(names()).toEqual([name]);
    });

    it('shows what the critical findings change', () => {
      draw({ tasks, why: 'Without Peru, the mean is 2.' });
      expect(host.textContent).toContain('Without Peru, the mean is 2.');
    });

    it('opens the critical finding first after a decision', async () => {
      draw({ tasks: [task('Kenya', { ...done, look: true }), ...tasks] });
      await click('Kenya');
      await click('It is right');
      const opened = host.querySelector(
        '.groundwork-tile[aria-pressed="true"]'
      );
      expect(opened!.textContent).toBe('Peru');
    });

    it('shows a spinner for a finding that an agent will compare', () => {
      const chile = task('Chile', { ...done, look: true });
      draw({ tasks: [chile, tasks[1]], comparing: true });
      expect(icons()).toEqual(['groundwork:comparing', 'ui-components:error']);
    });

    it('shows no spinner when no agent will compare the findings', () => {
      draw({ tasks: [task('Chile', { ...done, look: true })] });
      expect(icons()).toEqual(['ui-components:error']);
    });
  });

  describe('with two findings that need a look', () => {
    const [chile, iran, peru] = ['Chile', 'Iran', 'Peru'].map(name =>
      task(name, { ...done, look: name !== 'Iran' })
    );
    const opened = (): string | undefined =>
      host.querySelector('.groundwork-tile[aria-pressed="true"]')
        ?.textContent ?? undefined;

    beforeEach(async () => {
      draw({ tasks: [chile, iran, peru] });
      await click('Chile');
      await click('It is right');
    });

    it('opens the second one after a decision about the first', () => {
      expect(opened()).toContain('Peru');
    });

    it('moves the focus to the finding that it opens', () => {
      expect(document.activeElement).toBe(
        host.querySelector('.groundwork-detail')
      );
    });

    it('goes back to the first one after "Undo"', async () => {
      await click('Undo');
      expect(opened()).toContain('Chile');
    });

    it('leaves the focus on a tile that the person clicks later', async () => {
      await click('Chile');
      button('Peru')!.focus();
      await click('Peru');
      expect(document.activeElement).toBe(button('Peru'));
    });
  });

  describe('when another finding opens', () => {
    let animate: jest.SpyInstance;

    beforeEach(async () => {
      draw({ tasks: [task('Chile', done), task('Peru', done)] });
      await click('Chile');
      animate = jest.spyOn(Element.prototype, 'animate');
    });

    afterEach(() => jest.restoreAllMocks());

    const moved = (): string[] =>
      animate.mock.contexts.map(each => (each as Element).className);

    it('moves the outline and both findings', async () => {
      await click('Peru');
      // The area changes its height one frame later.
      expect(moved().slice(0, 3)).toEqual([
        'groundwork-moving',
        'groundwork-detail',
        'groundwork-leaving'
      ]);
    });

    it('does not move for a person who prefers reduced motion', async () => {
      const reduced = { matches: true } as MediaQueryList;
      jest.spyOn(window, 'matchMedia').mockReturnValue(reduced);
      await click('Peru');
      expect(moved()).toEqual([]);
    });

    it('changes the height of the area along with the findings', async () => {
      jest
        .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
        .mockReturnValue(900);
      jest
        .spyOn(Element.prototype, 'getBoundingClientRect')
        .mockReturnValue({ height: 400 } as DOMRect);
      await click('Peru');
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
      });
      expect(animate).toHaveBeenLastCalledWith(
        [{ height: '900px' }, { height: '400px' }],
        expect.anything()
      );
    });

    it('has one finding after the movement', async () => {
      await click('Peru');
      const area = host.querySelector('.groundwork-detail-area')!;
      expect(area.childElementCount).toBe(1);
    });
  });

  describe('with agents that used the message of another one', () => {
    const tasks = ['Chile', 'Iran', 'Peru', 'Togo'].map(name =>
      task(name, done)
    );
    const linked = (): (string | undefined)[] =>
      tasks.map(({ name }) => button(name)!.dataset.linked);

    it('frames the tiles of these agents while a finding is open', async () => {
      const other = link('Chile', 'Peru', { kind: 'chose differently' });
      draw({ tasks, readLinks: () => [link('Iran', 'Chile'), other] });
      await click('Chile');
      expect(linked()).toEqual([
        undefined,
        'follows',
        'chose differently',
        undefined
      ]);
    });

    it('frames no tile for an agent that had the task before', async () => {
      const links = [link('Chile', 'Peru', { isEarlier: true })];
      draw({ tasks, readLinks: () => links });
      await click('Chile');
      expect(linked()[2]).toBeUndefined();
    });

    it('opens the finding of a task that is named below another one', async () => {
      draw({ tasks, readLinks: () => [link('Chile', 'Peru')] });
      await click('Peru');
      const name = host.querySelector<HTMLElement>('.groundwork-used button')!;
      await act(async () => name.click());
      expect(button('Chile')!.getAttribute('aria-pressed')).toBe('true');
    });

    describe('with a filter', () => {
      const [, iran, peru, togo] = tasks;
      const chile = task('Chile', { ...done, look: true });
      const openName = async (name: string): Promise<void> => {
        draw({
          tasks: [chile, task('Iran', { ...iran, look: true }), peru, togo],
          readLinks: () => [link(name, 'Chile')]
        });
        await click('Need a look');
        await click('Chile');
        const own = host.querySelector<HTMLElement>('.groundwork-used button')!;
        await act(async () => own.click());
      };

      it('opens a named finding in the same list', async () => {
        await openName('Iran');
        expect([
          button('Iran')!.getAttribute('aria-pressed'),
          host.querySelectorAll('.groundwork-tile').length
        ]).toEqual(['true', 2]);
      });

      it('shows all tiles for a named finding that the filter hides', async () => {
        await openName('Peru');
        expect(button('Peru')!.getAttribute('aria-pressed')).toBe('true');
      });
    });

    it('moves the focus to a named finding', async () => {
      draw({ tasks, readLinks: () => [link('Chile', 'Peru')] });
      await click('Peru');
      const name = host.querySelector<HTMLElement>('.groundwork-used button')!;
      name.focus();
      await act(async () => name.click());
      expect(document.activeElement!.className).toBe('groundwork-detail');
    });

    it('opens the messages at the two agents', async () => {
      const onShowMessages = jest.fn();
      const own = link('Chile', 'Peru');
      draw({ tasks, readLinks: () => [own], onShowMessages });
      await click('Peru');
      await click('Compare');
      expect(onShowMessages).toHaveBeenCalledWith(own);
    });
  });

  describe('after the person corrected a finding that others used', () => {
    const chile = task('Chile', {
      ...done,
      finding: 'No, 4',
      decision: 'corrected'
    });
    const tasks = [chile, task('Peru', { ...done, corrected: ['Chile'] })];
    const text = (): string =>
      host.querySelector('.groundwork-corrected')!.textContent!;

    it('counts these findings below the summary', () => {
      draw({ tasks });
      expect(text()).toContain(
        'You corrected Chile. 1 finding uses its message: Peru.'
      );
    });

    it('takes the correction back', async () => {
      const onUndo = jest.fn();
      draw({ tasks, onUndo });
      await click('Undo');
      expect(onUndo).toHaveBeenCalledWith(chile);
    });

    it('moves the focus to the tile of the task after "Undo"', async () => {
      draw({ tasks });
      button('Undo')!.focus();
      await click('Undo');
      expect(document.activeElement!.textContent).toBe('Chile');
    });

    it('gives the reason in each of these findings', async () => {
      draw({ tasks });
      await clickTile('look');
      expect(host.querySelector('.groundwork-detail')!.textContent).toContain(
        'Uses the message of Chile, whose finding you corrected.'
      );
    });

    it('gives an agent the words of the person', async () => {
      const onReopen = jest.fn(async () => undefined);
      draw({ tasks, onReopen });
      await clickTile('look');
      await click('Tell an agent to do it again');
      expect(onReopen).toHaveBeenCalledWith(
        ['Peru'],
        'Peru: You used the message of Chile, and the person corrected the finding of Chile: No, 4',
        true
      );
    });
  });

  it('opens the messages from their list', async () => {
    const onShowMessages = jest.fn();
    const messages = [{ task: 'Chile', text: 'Leave 2015 out', at: '1' }];
    draw({ tasks: [task('Chile')], messages, onShowMessages });
    await click('Show who used which message');
    expect(onShowMessages).toHaveBeenCalledWith();
  });

  describe('with cells in the notebook', () => {
    const chile = task('Chile', { ...done, notebook: null });

    it('has no notebook to open', async () => {
      draw({ tasks: [chile], shown: null });
      await click('Chile');
      expect(host.textContent).not.toContain('Open its notebook');
    });

    it('shows the cells of the task that the person chooses', async () => {
      const onShow = jest.fn();
      draw({ tasks: [chile], shown: null, onShow });
      await click('Chile');
      expect(onShow).toHaveBeenLastCalledWith('Chile');
    });

    it('counts the hidden cells of a task that waits', () => {
      const waiting = task('Chile', { state: 'waiting', notebook: null });
      draw({ tasks: [waiting], shown: null, hiddenCells: 2 });
      expect(host.textContent).toContain(
        '2 code cells of the tasks are hidden'
      );
    });

    it('shows the cells of all tasks', async () => {
      const onShow = jest.fn();
      draw({ tasks: [chile], shown: null, hiddenCells: 1, onShow });
      await click('Show the cells of all tasks');
      expect(onShow).toHaveBeenLastCalledWith(true);
    });
  });
});

describe('tileWidth', () => {
  it('leaves room for the end of names that begin alike', () => {
    const alike = ['women in class 1', 'women in class 2'];
    expect(tileWidth(alike)).toBeGreaterThan(tileWidth(['Chile', 'Peru']));
  });

  it('does not grow for one long name', () => {
    expect(tileWidth(['Chile', 'Bosnia and Herzegovina'])).toBe(96);
  });
});
