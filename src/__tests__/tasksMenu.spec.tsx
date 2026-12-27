import { nullTranslator } from '@jupyterlab/translation';
import { MessageLoop } from '@lumino/messaging';
import * as React from 'react';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import type { ITask } from '../tasks';
import type { ITasksMenuProps } from '../tasksMenu';
import { TasksMenu } from '../tasksMenu';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const task = (name: string, state: Partial<ITask> = {}): ITask => ({
  name,
  notebook: null,
  state: 'done',
  finding: 'Agrees',
  disputes: [],
  ...state
});

describe('TasksMenu', () => {
  let host: HTMLElement;
  let root: Root;
  let clicked: string[];

  const draw = (props: Partial<ITasksMenuProps> = {}): void => {
    act(() =>
      root.render(
        <TasksMenu
          tasks={[task('Chile'), task('Peru')]}
          agent="Codex"
          onDoubleCheck={() => clicked.push('double-check')}
          onDoAllAgain={() => clicked.push('again')}
          trans={nullTranslator.load('whybook_groundwork')}
          {...props}
        />
      )
    );
  };
  const dots = (): HTMLElement => host.querySelector('.groundwork-more')!;
  /** The words of each choice, and what is below them. */
  const shown = (): string[][] => {
    const items = document.querySelectorAll('.groundwork-menu li');
    return [...items].map(item =>
      ['Label', 'Shortcut'].map(
        part => item.querySelector(`.lm-Menu-item${part}`)!.textContent!
      )
    );
  };
  const open = (props: Partial<ITasksMenuProps> = {}): string[][] => {
    draw(props);
    act(() => dots().click());
    MessageLoop.flush();
    return shown();
  };
  const press = (keyCode: number): void => {
    const menu = document.querySelector('.groundwork-menu')!;
    act(() => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { keyCode }));
    });
  };

  beforeEach(() => {
    clicked = [];
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('tells how many agents each choice starts', () => {
    expect(open()).toEqual([
      [
        'Double-check the findings',
        'One agent compares 2 findings with the output of their code. No code runs.'
      ],
      ['Do all 2 tasks again', '2 subagents start from the beginning.']
    ]);
  });

  it('runs a choice with the keyboard', () => {
    open();
    press(40);
    press(13);
    expect(clicked).toEqual(['double-check']);
  });

  it('gives the focus back to the dots after Escape', () => {
    open();
    press(27);
    expect(document.activeElement).toBe(dots());
  });

  it('closes when the page no longer shows the question', () => {
    open();
    act(() => root.render(null));
    expect(document.querySelector('.groundwork-menu')).toBeNull();
  });

  it.each([
    [
      'while subagents work',
      { tasks: [task('Chile'), task('Peru', { state: 'working' })] },
      'Wait until the subagents are done.'
    ],
    [
      'while an agent has a request about the question',
      { asked: true },
      'Wait until Codex is done with this question.'
    ]
  ])('starts nothing %s, and tells why', (_, props, reason) => {
    const reasons = open(props).map(([, below]) => below);
    press(40);
    press(13);
    expect([reasons, clicked]).toEqual([[reason, reason], []]);
  });

  it('follows the tasks while it is open', () => {
    open({ tasks: [task('Chile'), task('Peru', { state: 'working' })] });
    draw();
    MessageLoop.flush();
    expect(shown()[1][1]).toBe('2 subagents start from the beginning.');
  });

  it('starts nothing when a subagent began while the menu was open', () => {
    open();
    draw({ tasks: [task('Chile'), task('Peru', { state: 'working' })] });
    press(40);
    press(13);
    expect(clicked).toEqual([]);
  });

  it('double-checks the findings that are there while other tasks wait', () => {
    const [[, starts], [, reason]] = open({
      tasks: [task('Chile'), task('Peru', { state: 'waiting' })]
    });
    expect([starts, reason]).toEqual([
      'One agent compares 1 finding with the output of its code. No code runs.',
      'Some tasks are not done yet.'
    ]);
  });

  it('does not start tasks that can come from another person', () => {
    const [[, starts], [, reason]] = open({ readsFirst: true });
    expect([starts, reason]).toEqual([
      expect.stringContaining('One agent compares'),
      expect.stringContaining('"Trust Notebook"')
    ]);
  });

  it('does not double-check the words of the person', () => {
    const own = { decision: 'corrected' as const };
    const [[, reason]] = open({
      tasks: [task('Chile', own), task('Peru', own)]
    });
    expect(reason).toBe('All findings are already corrected or disputed.');
  });
});
