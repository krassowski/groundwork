import { nullTranslator } from '@jupyterlab/translation';
import * as React from 'react';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import { AllAgentsButton, StopButton } from '../stopControls';
import type { ITask } from '../tasks';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type State = ITask['state'];

const trans = nullTranslator.load('whybook_groundwork');
let host: HTMLElement;
let root: Root;

const button = (): HTMLButtonElement | null => host.querySelector('button');

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  jest.useRealTimers();
});

describe('StopButton', () => {
  const onResume = jest.fn();
  const draw = (state: State): void =>
    act(() =>
      root.render(
        <StopButton
          task={{ name: 'Italy', state }}
          isUnasked={true}
          onStopTask={jest.fn()}
          onResume={onResume}
          trans={trans}
        />
      )
    );

  it.each<[string, State]>([
    ['Stop', 'working'],
    ['Resume', 'stopped'],
    ['Start', 'waiting']
  ])('has the word "%s" for an agent that is %s', (word, state) => {
    draw(state);
    expect(button()!.textContent).toBe(word);
  });

  it('does not resume an agent with the second click of a double click', () => {
    draw('stopped');
    const second = new MouseEvent('click', { bubbles: true, detail: 2 });
    act(() => void button()!.dispatchEvent(second));
    expect(onResume).not.toHaveBeenCalled();
  });
});

describe('AllAgentsButton', () => {
  const onStart = jest.fn();
  const onStop = jest.fn();

  const draw = (
    states: State[],
    props: Partial<React.ComponentProps<typeof AllAgentsButton>> = {}
  ): void =>
    act(() =>
      root.render(
        <AllAgentsButton
          tasks={states.map(state => ({ state }))}
          silent={[]}
          onStart={onStart}
          onStop={onStop}
          trans={trans}
          {...props}
        />
      )
    );
  const words = (): string | undefined => button()?.textContent ?? undefined;
  const click = (): void => act(() => button()!.click());

  it('stops all agents while one works', () => {
    draw(['done', 'working', 'waiting']);
    click();
    expect(onStop).toHaveBeenCalled();
  });

  it('stops an agent that has the request but no task yet', () => {
    draw(['waiting', 'waiting'], { asked: true });
    expect(words()).toBe('Stop all agents');
  });

  it('stops the first agents before the other tasks can start', () => {
    draw(['done', 'working', 'waiting'], { limit: 2 });
    expect(words()).toBe('Stop all agents');
  });

  it('starts the tasks that no agent works on', () => {
    draw(['done', 'waiting', 'waiting']);
    click();
    expect(onStart).toHaveBeenCalled();
  });

  it('starts the other tasks when all agents at work are silent', () => {
    draw(['working', 'waiting'], { silent: ['Chile'] });
    expect(words()).toBe('Start the other task');
  });

  it('is gone when all tasks are done', () => {
    draw(['done', 'done']);
    expect(button()).toBeNull();
  });

  describe('right after a stop', () => {
    beforeEach(() => {
      draw(['done', 'working', 'waiting']);
      draw(['done', 'waiting', 'waiting']);
    });

    it('has the way to go on in its place', () => {
      expect(words()).toBe('Start the other 2 tasks');
    });

    it('starts nothing with a second click', () => {
      click();
      expect(onStart).not.toHaveBeenCalled();
    });

    it('starts the tasks a second later', () => {
      act(() => jest.advanceTimersByTime(1000));
      click();
      expect(onStart).toHaveBeenCalled();
    });
  });
});
