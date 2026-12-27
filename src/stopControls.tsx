import type { TranslationBundle } from '@jupyterlab/translation';
import { runIcon, stopIcon } from '@jupyterlab/ui-components';
import * as React from 'react';

import { LinkButton } from './controls';
import type { ITask } from './tasks';

/** In milliseconds. Someone who clicks twice does not want what the next button does. */
const SECOND_CLICK = 1000;

const OPEN: ITask['state'][] = ['working', 'waiting'];

export interface IStopControlsProps {
  task: Pick<ITask, 'name' | 'state' | 'told'>;
  /** Whether the task waits for another agent, although no agent has a request for it. */
  isUnasked?: boolean;
  onStopTask: (name: string) => void;
  onResume: (name: string) => Promise<void>;
  trans: TranslationBundle;
}

interface IStopChoice {
  label: string;
  /** In a row, whose name tells the agent. By default, the label. */
  word?: string;
  /** What the click does. */
  title: string;
  run: () => void;
}

/** Whether "Resume" or "Ask again" needs another agent. */
export function needsAgent({
  state,
  told
}: IStopControlsProps['task']): boolean {
  return state === 'waiting' || told === true;
}

interface IQuestionWork {
  tasks: Pick<ITask, 'state'>[];
  /** The tasks whose agents gave no sign for a long time. */
  silent: string[];
  /** How many tasks agents can take. By default, all of them. */
  limit?: number;
  /** Whether an agent has a request about the question. */
  asked?: boolean;
}

/** Whether the person can start the tasks that wait. */
export function canStart(work: IQuestionWork): boolean {
  const { tasks, silent, limit, asked } = work;
  const count = (wanted: ITask['state']): number =>
    tasks.filter(({ state }) => state === wanted).length;
  const waiting = count('waiting');
  const isHeld = limit !== undefined && tasks.length - waiting >= limit;
  // Without an agent at work, the tasks would wait forever.
  const isIdle = count('working') === silent.length && !asked;
  return waiting > 0 && (isIdle || (isHeld && count('done') > 0));
}

export function startWords(
  tasks: IQuestionWork['tasks'],
  trans: TranslationBundle
): string {
  const waiting = tasks.filter(({ state }) => state === 'waiting').length;
  return waiting === tasks.length
    ? trans.__('Start the %1 tasks', waiting)
    : trans._n('Start the other task', 'Start the other %1 tasks', waiting);
}

/** Null for a task that has no agent, or whose agent the person has asked for. */
function stopChoice(props: IStopControlsProps): IStopChoice | null {
  const { task, isUnasked, onStopTask, onResume, trans } = props;
  if (task.state === 'working') {
    return {
      label: trans.__('Stop this agent'),
      word: trans.__('Stop'),
      title: trans.__(
        'Stop the agent of "%1". Its cells stay, and no other agent starts.',
        task.name
      ),
      run: () => onStopTask(task.name)
    };
  }
  if (task.state === 'waiting' && isUnasked) {
    return {
      label: trans.__('Ask again'),
      word: trans.__('Start'),
      title: trans.__('Ask for an agent for "%1" again.', task.name),
      run: () => void onResume(task.name)
    };
  }
  if (task.state !== 'stopped') {
    return null;
  }
  return {
    label: trans.__('Resume'),
    title: task.told
      ? trans.__(
          'Another subagent starts and goes on with "%1", because the first one was told to end its turn.',
          task.name
        )
      : trans.__(
          'The agent of "%1" goes on as before. No other agent starts.',
          task.name
        ),
    run: () => void onResume(task.name)
  };
}

/** In a row, while the person points at it. */
export function StopButton(props: IStopControlsProps): JSX.Element | null {
  const choice = stopChoice(props);
  if (!choice) {
    return null;
  }
  const { label, word = label, title, run } = choice;
  const Icon = props.task.state === 'working' ? stopIcon : runIcon;
  return (
    <button
      type="button"
      className="groundwork-stop"
      data-state={props.task.state}
      title={title}
      aria-label={`${word}: ${props.task.name}`}
      onClick={event => {
        // The row around it opens its agent with a click.
        event.stopPropagation();
        // The second click of a double click is on the button that came in the place of this one.
        if (event.detail < 2) {
          run();
        }
      }}
      data-lm-suppress-shortcuts="true"
    >
      <span className="groundwork-stop-ring">
        <Icon.react tag="span" />
      </span>
      <span>{word}</span>
    </button>
  );
}

/** With the state of the agent in words. */
export function StopLine(props: IStopControlsProps): JSX.Element | null {
  const { task, trans } = props;
  const choice = stopChoice(props);
  return (
    choice && (
      <span title={choice.title}>
        {task.state === 'stopped' && (
          <span className="groundwork-note">
            {task.told
              ? trans.__(
                  'You stopped this, and its agent was told to end its turn. Another subagent can go on.'
                )
              : trans.__(
                  'You stopped this. Its agent does not know it yet, so it can go on.'
                )}{' '}
          </span>
        )}
        <LinkButton onClick={choice.run}>{choice.label}</LinkButton>
      </span>
    )
  );
}

/** Stops all agents of a question. After that, the tasks that are left can start here. */
export function AllAgentsButton(
  props: IQuestionWork & {
    onStop: () => void;
    onStart: () => void;
    trans: TranslationBundle;
  }
): JSX.Element | null {
  const { tasks, silent, onStop, onStart, trans } = props;
  const working = tasks.filter(({ state }) => state === 'working').length;
  const isStart = working === silent.length && canStart(props);
  const [known, setKnown] = React.useState(isStart);
  React.useEffect(() => {
    const timer = setTimeout(() => setKnown(isStart), SECOND_CLICK);
    return () => clearTimeout(timer);
  }, [isStart]);
  if (!isStart && !tasks.some(({ state }) => OPEN.includes(state))) {
    return null;
  }
  const Icon = isStart ? runIcon : stopIcon;
  return (
    <button
      type="button"
      key={String(isStart)}
      className="jp-mod-styled jp-mod-minimal groundwork-with-icon"
      title={
        isStart
          ? undefined
          : trans.__(
              'Stop all agents of this question and their code. The findings that are done and all cells stay. The other tasks can start again later, from the beginning.'
            )
      }
      disabled={known !== isStart}
      onClick={isStart ? onStart : onStop}
      data-lm-suppress-shortcuts="true"
    >
      <Icon.react tag="span" />
      {isStart ? startWords(tasks, trans) : trans.__('Stop all agents')}
    </button>
  );
}
