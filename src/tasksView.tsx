import type { IOutput } from '@jupyterlab/nbformat';
import type { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import type { TranslationBundle } from '@jupyterlab/translation';
import * as React from 'react';

import { LinkButton, Outputs } from './controls';
import type { IDispute, IMessage, ISplit, ITasksOption } from './format';
import { shownCode } from './format';
import { duration } from './agents';
import { FindingMoves, scrollToFinding } from './moves';
import type { ShownTask } from './taskCells';
import type { IDoubleChecked, ITask, ITasksChoice } from './tasks';
import {
  choicesOf,
  isReopened,
  needsLook,
  sampleOf,
  uncheckedTasks,
  usualTime
} from './tasks';
import { TasksMenu } from './tasksMenu';

const MIN_TASKS_AS_SQUARES = 200;

const MIN_TASKS_WITH_SEARCH = 30;

const SAMPLE_SIZE = 5;

const TILE = '.groundwork-tile';

export interface ITasksGridProps {
  tasks: ITask[];
  /** A new object each time, so that one task can be opened twice. */
  wanted?: { name: string } | null;
  /** Undefined when each task has a notebook. */
  shown?: ShownTask;
  onShow: (task: ShownTask) => void;
  load: (task: ITask) => Promise<IOutput[]>;
  onOpen: (task: ITask) => void;
  silent: string[];
  onRelease: (tasks: ITask[]) => void;
  /** How many tasks agents can take. By default, all of them. */
  limit?: number;
  halted?: boolean;
  asked?: boolean;
  /** In its instructions and setup, `{task}` stands for the name of a task. */
  split: Pick<ISplit, 'instructions' | 'setup'>;
  /** What the person added for the agents. */
  note?: string;
  /** How many code cells of the tasks are in the notebook. */
  hiddenCells?: number;
  /** Without a chat, the person has to paste the request. */
  chat: boolean;
  agent?: string;
  /** Whether the tasks can come from another person. */
  readsFirst?: boolean;
  /** Null when no agent has double-checked the findings. */
  doubleCheck?: IDoubleChecked | null;
  onDoubleCheck: () => Promise<void>;
  onStart: (note: string) => Promise<void>;
  onStop: () => void;
  onOpenTable: () => void;
  asList?: boolean;
  options: ITasksOption[];
  messages: IMessage[];
  onReopen: (
    tasks: string[],
    message: string,
    /** Whether the tasks that no agent has started have to wait. */
    keepLimit?: boolean
  ) => Promise<void>;
  /** Without a finding, the person agrees with the agent. */
  onDecide: (task: ITask, finding?: string) => void;
  onUndo: (task: ITask) => void;
  onResolve: (task: ITask, dispute: IDispute) => void;
  rendermime: IRenderMimeRegistry;
  trans: TranslationBundle;
}

type TileState = 'waiting' | 'working' | 'done' | 'checked' | 'look';

const SYMBOLS: Record<TileState, string> = {
  waiting: '',
  working: '',
  done: '✓',
  checked: '✓✓',
  look: '!'
};

function tileState(task: ITask): TileState {
  if (needsLook(task)) {
    return 'look';
  }
  return task.state === 'done' && task.decision ? 'checked' : task.state;
}

function isUnchecked({ state, decision }: ITask): boolean {
  return state === 'done' && decision === undefined;
}

/** JupyterLab cancels the submit event of a form inside a cell. */
function onEnter(send: () => void): (event: React.KeyboardEvent) => void {
  return event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      send();
    }
  };
}

/** Wide enough to show where names such as "class 1" and "class 2" differ. */
export function tileWidth(names: string[]): number {
  const sorted = [...names].sort();
  const needs = sorted.map((name, i) => {
    const neighbours = [sorted[i - 1], sorted[i + 1]].filter(Boolean);
    const shared = Math.max(
      0,
      ...neighbours.map(other => sharedStart(name, other))
    );
    return Math.min(name.length, shared + 1);
  });
  return Math.min(220, Math.max(96, 36 + 6 * Math.max(0, ...needs)));
}

function sharedStart(a: string, b: string): number {
  let length = 0;
  while (length < a.length && a[length] === b[length]) {
    length += 1;
  }
  return length;
}

interface IFilter {
  kind: 'look' | 'different' | 'sample' | 'unchecked' | 'double-checked';
  /** The tasks of a random sample or of a double-check, which stay the same while they are shown. */
  names?: string[];
}

function passes(task: ITask, filter: IFilter | null): boolean {
  switch (filter?.kind) {
    case 'look':
      return tileState(task) === 'look';
    case 'different':
      return task.assumed_differently !== undefined;
    case 'sample':
    case 'double-checked':
      return filter.names!.includes(task.name);
    case 'unchecked':
      return isUnchecked(task);
    default:
      return true;
  }
}

/** The finding of a task that is done again, until the new one replaces it. */
function earlierFinding(task: ITask, trans: TranslationBundle): string {
  switch (task.last?.decision) {
    case 'agreed':
      return trans.__('You agreed with the earlier finding: %1', task.before);
    case 'corrected':
      return trans.__('You wrote the earlier finding: %1', task.before);
    default:
      return trans.__('Earlier finding: %1', task.before);
  }
}

export function TasksGrid(props: ITasksGridProps): JSX.Element {
  const { tasks, wanted, options, shown, onShow, trans } = props;
  const { split, note } = props;
  const [filter, setFilter] = React.useState<IFilter | null>(null);
  const [search, setSearch] = React.useState('');
  const listed = tasks.filter(
    task =>
      passes(task, filter) &&
      task.name.toLowerCase().includes(search.trim().toLowerCase())
  );
  // A filter leaves few tasks, so there is room for their findings.
  const asList = props.asList || filter !== null;
  const [chosen, setChosen] = React.useState<string | null>(null);
  const isHere = shown !== undefined;
  const tiles = React.useRef<HTMLDivElement>(null);
  const [moves] = React.useState(() => new FindingMoves());
  /** Whether a decision opened the finding, so that the keys go on there. */
  const [isOpened, setOpened] = React.useState(false);
  const choose = (name: string | null, byDecision = false): void => {
    if (name !== null && name !== chosen) {
      const place = listed.findIndex(each => each.name === name);
      const all = tiles.current!.querySelectorAll<HTMLElement>(TILE);
      moves.prepare(tiles.current!, all[place]);
    }
    setOpened(byDecision);
    setChosen(name);
    if (isHere && shown !== true) {
      onShow(name);
    }
  };
  const [optionKey, setOption] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (wanted) {
      setFilter(null);
      setSearch('');
      choose(wanted.name);
    }
  }, [wanted]);
  React.useLayoutEffect(() => moves.show(tiles.current!), [chosen]);
  const option = options.find(each => keyOf(each) === optionKey);
  const task = tasks.find(each => each.name === chosen);
  const [decided, setDecided] = React.useState<ITask | null>(null);
  const openNext = (): boolean => {
    const place = listed.findIndex(each => each.name === chosen);
    const others = [...listed.slice(place + 1), ...listed.slice(0, place)];
    const isNext =
      filter?.kind === 'unchecked'
        ? isUnchecked
        : (each: ITask) => tileState(each) === 'look';
    const next = others.find(isNext);
    if (next) {
      choose(next.name, true);
    }
    return next !== undefined;
  };
  /** A decision removes the control that has the focus. */
  const focusTile = (isLeaving = false): void => {
    const all = [...tiles.current!.querySelectorAll<HTMLElement>(TILE)];
    const place = all.findIndex(each => each.matches('[aria-pressed="true"]'));
    const next = isLeaving ? (all[place + 1] ?? all[place - 1]) : all[place];
    const filters = tiles.current!.parentElement!.querySelector<HTMLElement>(
      '.groundwork-filters button'
    );
    (next ?? filters)?.focus({ preventScroll: true });
  };
  const detail: Omit<ITaskDetailProps, 'task'> = {
    ...props,
    onDecide: (...decision) => {
      const hasNext = openNext();
      setDecided(hasNext ? decision[0] : null);
      if (!hasNext) {
        focusTile(filter?.kind === 'look' || filter?.kind === 'unchecked');
      }
      props.onDecide(...decision);
    },
    onUndo: undone => {
      focusTile();
      props.onUndo(undone);
    },
    moves,
    onDrawn: () => scrollToFinding(tiles.current!),
    takesFocus: isOpened,
    decided: isOpened ? decided : null,
    onUndoDecided: undone => {
      setDecided(null);
      choose(undone.name, true);
      props.onUndo(undone);
    }
  };
  const words: Record<TileState, string> = {
    waiting: trans.__('waiting for an agent'),
    working: trans.__('an agent is working on it'),
    done: trans.__('done'),
    checked: trans.__('checked by you'),
    look: trans.__('needs a look')
  };
  return (
    <div className="groundwork-tasks">
      <Summary
        tasks={tasks}
        silent={props.silent}
        onRelease={props.onRelease}
        trans={trans}
      />
      <WorkControls {...props} />
      <DoubleChecked
        {...props}
        isShown={filter?.kind === 'double-checked'}
        onFilter={names => {
          setFilter({ kind: 'double-checked', names });
          setOption(null);
        }}
      />
      <Filters
        tasks={tasks}
        filter={filter}
        onFilter={next => {
          setFilter(next);
          setOption(null);
        }}
        search={search}
        onSearch={setSearch}
        trans={trans}
      />
      {listed.length < tasks.length && (
        <div className="groundwork-note groundwork-shown">
          {trans.__('%1 of %2 shown.', listed.length, tasks.length)}{' '}
          <LinkButton
            onClick={() => {
              setFilter(null);
              setSearch('');
            }}
          >
            {trans.__('Show all')}
          </LinkButton>
        </div>
      )}
      {choicesOf(options).map(each => (
        <Choice
          key={each.choice ?? ''}
          {...props}
          {...each}
          option={each.options.find(one => one === option)}
          onChoose={key => {
            setOption(key);
            setFilter(null);
          }}
        />
      ))}
      <details className="groundwork-instructions">
        <summary>{trans.__('What each agent has to do')}</summary>
        <pre>{shownCode(split.instructions)}</pre>
        {split.setup && (
          <>
            {trans.__('The code of each task starts with:')}
            <pre className="groundwork-setup">{shownCode(split.setup)}</pre>
          </>
        )}
        {note && <div>{trans.__('Added later: %1', shownCode(note))}</div>}
      </details>
      <div
        ref={tiles}
        className={
          asList
            ? 'groundwork-tiles groundwork-rows'
            : tasks.length < MIN_TASKS_AS_SQUARES
              ? 'groundwork-tiles'
              : 'groundwork-tiles groundwork-squares'
        }
        style={
          {
            '--groundwork-tile': `${tileWidth(tasks.map(each => each.name))}px`
          } as React.CSSProperties
        }
      >
        {listed.map(each => {
          const state = tileState(each);
          const now =
            each.state === 'waiting'
              ? trans.__('waiting for an agent to do it again')
              : words[state];
          const about = isReopened(each)
            ? `${now}. ${earlierFinding(each, trans)}`
            : (each.finding ?? words[state]);
          return (
            <React.Fragment key={each.name}>
              <button
                type="button"
                className="groundwork-tile"
                data-state={state}
                data-assumed-differently={
                  each.assumed_differently ? 'true' : undefined
                }
                data-other={
                  option && !option.tasks.includes(each.name)
                    ? 'true'
                    : undefined
                }
                title={`${each.name}: ${about}`}
                aria-label={`${each.name}: ${words[state]}`}
                aria-pressed={each.name === chosen}
                onClick={() => choose(each.name === chosen ? null : each.name)}
                data-lm-suppress-shortcuts="true"
              >
                <span aria-hidden="true">{SYMBOLS[state]}</span>
                <span className="groundwork-tile-name">{each.name}</span>
                {asList && (
                  <span className="groundwork-tile-finding">{about}</span>
                )}
              </button>
              {asList && each === task && (
                <div className="groundwork-detail-area">
                  <TaskDetail {...detail} task={task} isInList={true} />
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>
      {task && !asList && (
        <div className="groundwork-detail-area">
          <TaskDetail key={task.name} {...detail} task={task} />
        </div>
      )}
      <Messages {...props} />
      {isHere && <CellsOfTasks {...props} chosen={chosen} />}
    </div>
  );
}

/** JupyterLab does not show that some cells are hidden. */
function CellsOfTasks(
  props: ITasksGridProps & { chosen: string | null }
): JSX.Element | null {
  const { hiddenCells = 0, shown, chosen, onShow, trans } = props;
  if (hiddenCells === 0) {
    return null;
  }
  return (
    <div className="groundwork-note groundwork-cells-note">
      {shown === true
        ? trans.__(
            'The cells of all tasks are below. Each task has its own variables.'
          )
        : shown === null
          ? trans._n(
              '%1 code cell of the tasks is hidden here. Click its task to see it.',
              '%1 code cells of the tasks are hidden here. Click a task to see its cells.',
              hiddenCells
            )
          : trans.__(
              'The cells of "%1" are below. They have their own variables.',
              shown
            )}{' '}
      <LinkButton onClick={() => onShow(shown === true ? chosen : true)}>
        {shown === true
          ? chosen === null
            ? trans.__('Hide them')
            : trans.__('Hide the others')
          : trans.__('Show the cells of all tasks')}
      </LinkButton>
    </div>
  );
}

function Filters(props: {
  tasks: ITask[];
  filter: IFilter | null;
  onFilter: (filter: IFilter | null) => void;
  search: string;
  onSearch: (text: string) => void;
  trans: TranslationBundle;
}): JSX.Element | null {
  const { tasks, filter, onFilter, search, onSearch, trans } = props;
  const look = tasks.filter(task => tileState(task) === 'look').length;
  const different = tasks.filter(task => task.assumed_differently).length;
  const quiet = uncheckedTasks(tasks).length;
  const unchecked = tasks.filter(isUnchecked).length;
  const isStarted = tasks.some(task => tileState(task) === 'checked');
  const choices: { kind: IFilter['kind']; words: string }[] = [
    ...(look > 0 || filter?.kind === 'look'
      ? [{ kind: 'look' as const, words: trans.__('Need a look') }]
      : []),
    ...(different > 0 || filter?.kind === 'different'
      ? [
          {
            kind: 'different' as const,
            words: trans.__('Different assumption')
          }
        ]
      : []),
    ...((isStarted && unchecked > 0) || filter?.kind === 'unchecked'
      ? [{ kind: 'unchecked' as const, words: trans.__('Not checked') }]
      : []),
    ...(quiet > SAMPLE_SIZE || filter?.kind === 'sample'
      ? [
          {
            kind: 'sample' as const,
            words: trans.__('%1 at random', SAMPLE_SIZE)
          }
        ]
      : [])
  ];
  if (choices.length === 0 && tasks.length < MIN_TASKS_WITH_SEARCH) {
    return null;
  }
  const counts = {
    look,
    different,
    unchecked,
    sample: null,
    'double-checked': null
  };
  return (
    <div className="groundwork-filters">
      {choices.length > 0 && <span>{trans.__('Show only:')}</span>}
      {choices.map(({ kind, words }) => (
        <button
          type="button"
          key={kind}
          className="groundwork-task-option"
          aria-pressed={filter?.kind === kind}
          onClick={() =>
            onFilter(
              filter?.kind === kind
                ? null
                : {
                    kind,
                    ...(kind === 'sample'
                      ? { names: sampleOf(tasks, SAMPLE_SIZE) }
                      : {})
                  }
            )
          }
          data-lm-suppress-shortcuts="true"
        >
          {words} {counts[kind] !== null && <strong>{counts[kind]}</strong>}
        </button>
      ))}
      {tasks.length >= MIN_TASKS_WITH_SEARCH && (
        <input
          type="search"
          className="jp-mod-styled"
          value={search}
          placeholder={trans.__('Find a task')}
          aria-label={trans.__('Find a task')}
          onChange={event => onSearch(event.target.value)}
          data-lm-suppress-shortcuts="true"
        />
      )}
    </div>
  );
}

/** Two choices can have an option with the same words. */
function keyOf({ choice, text }: ITasksOption): string {
  return JSON.stringify([choice, text]);
}

function Choice(
  props: ITasksGridProps &
    ITasksChoice & {
      option: ITasksOption | undefined;
      onChoose: (key: string | null) => void;
    }
): JSX.Element {
  const { tasks, choice, options, option, onChoose, onReopen, trans } = props;
  const [message, setMessage] = React.useState<string | null>(null);
  const left = tasks.filter(
    task => task.state === 'done' && !option?.tasks.includes(task.name)
  );
  const others = left.filter(task => !task.decision).map(task => task.name);
  const decided = left.length - others.length;

  const useForAll = async (text: string): Promise<void> => {
    try {
      await onReopen(
        others,
        choice === undefined
          ? trans.__('Do this in every task: %1', text)
          : trans.__('Do this in every task (%1): %2', choice, text)
      );
      onChoose(null);
      setMessage(null);
    } catch (reason) {
      setMessage((reason as Error).message);
    }
  };

  return (
    <div className="groundwork-task-options">
      <span>
        {choice === undefined
          ? trans.__('The agents made different choices:')
          : trans.__('The agents made different choices for "%1":', choice)}
      </span>
      {options.map(each => (
        <button
          type="button"
          key={each.text}
          className="groundwork-task-option"
          aria-pressed={each === option}
          onClick={() => onChoose(each === option ? null : keyOf(each))}
          data-lm-suppress-shortcuts="true"
        >
          {each.text} <strong>{each.tasks.length}</strong>
        </button>
      ))}
      {option && others.length > 0 && (
        <LinkButton onClick={() => void useForAll(option.text)}>
          {trans._n(
            'Use this for the other one too',
            'Use this for the other %1 too',
            others.length
          )}
        </LinkButton>
      )}
      {option && others.length > 0 && decided > 0 && (
        <span className="groundwork-note">
          {trans._n(
            '%1 that you decided on stays as it is.',
            '%1 that you decided on stay as they are.',
            decided
          )}
        </span>
      )}
      {message && <span role="status">{message}</span>}
    </div>
  );
}

function Messages(props: ITasksGridProps): JSX.Element | null {
  const { messages, tasks, onReopen, trans } = props;
  const [text, setText] = React.useState('');
  const isWorking = tasks.some(task => task.state === 'working');
  const send = (): void => {
    if (text.trim()) {
      void onReopen([], text, true).then(() => setText(''));
    }
  };
  if (messages.length === 0) {
    return null;
  }
  return (
    <details className="groundwork-messages">
      <summary>
        {trans.__('What the agents told each other (%1)', messages.length)}
      </summary>
      <ul>
        {messages.map(({ task, text: words, at }) => (
          <li key={`${at}${task ?? ''}`}>
            <strong>{task ?? trans.__('You')}</strong>: {shownCode(words)}
          </li>
        ))}
      </ul>
      <div className="groundwork-decide">
        <input
          type="text"
          className="jp-mod-styled"
          value={text}
          placeholder={
            isWorking
              ? trans.__('Write to the agents')
              : trans.__('Write to the agents that start later')
          }
          aria-label={trans.__('Write to the agents')}
          onChange={event => setText(event.target.value)}
          onKeyDown={onEnter(send)}
          data-lm-suppress-shortcuts="true"
        />
        {text.trim() && (
          <LinkButton onClick={send}>{trans.__('Send')}</LinkButton>
        )}
      </div>
    </details>
  );
}

function Summary(props: {
  tasks: ITask[];
  silent: string[];
  onRelease: (tasks: ITask[]) => void;
  trans: TranslationBundle;
}): JSX.Element {
  const { tasks, onRelease, trans } = props;
  const silent = tasks.filter(task => props.silent.includes(task.name));
  const count = (state: TileState): number =>
    tasks.filter(task => tileState(task) === state).length;
  const look = count('look');
  const done = count('done') + count('checked') + look;
  const working = count('working') - silent.length;
  return (
    <div className="groundwork-summary" role="status">
      <strong>{trans.__('%1 of %2 tasks done', done, tasks.length)}</strong>
      {working > 0 && (
        <span>
          {trans._n('%1 agent is working', '%1 agents are working', working)}
        </span>
      )}
      {look > 0 && (
        <span className="groundwork-look">
          {trans._n('%1 needs a look', '%1 need a look', look)}
        </span>
      )}
      {silent.length > 0 && (
        <span>
          {trans.__(
            'No activity for more than 10 minutes: %1',
            silent.map(task => task.name).join(', ')
          )}{' '}
          <LinkButton onClick={() => onRelease(silent)}>
            {trans._n(
              'Let another agent take it',
              'Let other agents take them',
              silent.length
            )}
          </LinkButton>
        </span>
      )}
    </div>
  );
}

function DoubleChecked(
  props: ITasksGridProps & {
    isShown: boolean;
    onFilter: (tasks: string[]) => void;
  }
): JSX.Element | null {
  const { tasks, asked, doubleCheck, isShown, onFilter, trans } = props;
  if (!doubleCheck?.by || asked) {
    return null;
  }
  const { by, findings, disputed } = doubleCheck;
  const done = tasks.filter(task => task.state === 'done').length;
  return (
    <div className="groundwork-shown" role="status">
      {findings === done
        ? trans._n(
            '%2 double-checked %1 finding.',
            '%2 double-checked %1 findings.',
            findings,
            by
          )
        : trans.__(
            '%1 double-checked %2 of %3 findings.',
            by,
            findings,
            done
          )}{' '}
      {disputed.length === 0
        ? trans.__('It found no mistake.')
        : trans._n(
            '%1 does not match the output of its code.',
            '%1 do not match the output of their code.',
            disputed.length
          )}{' '}
      {disputed.length > 0 && !isShown && (
        <LinkButton onClick={() => onFilter(disputed)}>
          {trans._n('Show it', 'Show them', disputed.length)}
        </LinkButton>
      )}
    </div>
  );
}

function WorkControls(props: ITasksGridProps): JSX.Element | null {
  const { tasks, limit, chat, onStart, onStop, onOpenTable, trans } = props;
  const { asked, halted, silent, doubleCheck } = props;
  const { onReopen, onDoubleCheck } = props;
  const [note, setNote] = React.useState('');
  const [message, setMessage] = React.useState<string | null>(null);
  const waiting = tasks.filter(task => task.state === 'waiting').length;
  const working = tasks.filter(task => task.state === 'working').length;
  const done = tasks.filter(task => task.state === 'done').length;
  const isHeld = limit !== undefined && done + working >= limit;
  // Without an agent at work, the tasks would wait forever.
  const isIdle = working === silent.length && !asked;
  const canStart = waiting > 0 && (isIdle || (isHeld && done > 0));
  React.useEffect(() => {
    if (working > 0 || waiting === 0) {
      setMessage(null);
    }
  }, [working, waiting]);
  const read = doubleCheck?.findings ?? 0;
  React.useEffect(() => {
    if (read > 0) {
      setMessage(null);
    }
  }, [read]);

  const time = usualTime(tasks);

  const ask = async (send: () => Promise<void>): Promise<void> => {
    try {
      await send();
      setMessage(
        chat
          ? null
          : trans.__('Copied. Paste the request into the chat with your agent.')
      );
    } catch (reason) {
      setMessage((reason as Error).message);
    }
  };
  const start = (): Promise<void> =>
    ask(async () => {
      await onStart(note);
      setNote('');
    });
  const doAgain = (message: string, keepLimit?: boolean): Promise<void> => {
    const names = tasks
      .filter(task => task.state === 'done')
      .map(task => task.name);
    return ask(async () => {
      await onReopen(names, message, keepLimit);
      setNote('');
    });
  };

  const table = done > 0 && (
    <>
      <LinkButton onClick={onOpenTable}>
        {trans.__('Open the findings as a table')}
      </LinkButton>
      <TasksMenu
        {...props}
        onDoubleCheck={() => void ask(onDoubleCheck)}
        onDoAllAgain={() =>
          void doAgain(
            trans.__('Do this from the beginning, without the earlier finding.')
          )
        }
      />
    </>
  );
  return (
    <div className="groundwork-work-controls">
      {canStart && halted && (
        <span className="groundwork-note">
          {trans._n(
            'You stopped this. %1 task is not done.',
            'You stopped this. %1 tasks are not done.',
            waiting
          )}
        </span>
      )}
      {waiting > 0 && limit !== undefined && !canStart && (
        <span className="groundwork-note">
          {trans._n(
            'You see the first finding before the other %2 tasks start.',
            'You see the first %1 findings before the other %2 tasks start.',
            limit,
            tasks.length - limit
          )}
        </span>
      )}
      {canStart && (
        <div className="groundwork-work-form">
          <input
            type="text"
            className="jp-mod-styled"
            value={note}
            placeholder={trans.__('Tell the agents more (optional)')}
            aria-label={trans.__('Tell the agents more (optional)')}
            onChange={event => setNote(event.target.value)}
            onKeyDown={onEnter(() => void start())}
            data-lm-suppress-shortcuts="true"
          />
          <button
            type="button"
            className="jp-mod-styled jp-mod-minimal"
            onClick={() => void start()}
            data-lm-suppress-shortcuts="true"
          >
            {waiting === tasks.length
              ? trans.__('Start the %1 tasks', waiting)
              : trans._n(
                  'Start the other task',
                  'Start the other %1 tasks',
                  waiting
                )}
          </button>
          {note.trim() && done > 0 && (
            <LinkButton onClick={() => void doAgain(note, true)}>
              {trans._n(
                'Do the first one again',
                'Do the first %1 again',
                done
              )}
            </LinkButton>
          )}
          {time !== null && (
            <span className="groundwork-note">
              {trans.__('A task took about %1.', duration(time))}
            </span>
          )}
          {table}
        </div>
      )}
      {waiting + working > 0 && !canStart && (
        <LinkButton onClick={onStop}>
          {done > 0
            ? trans._n(
                'Stop, keep the one that is done',
                'Stop, keep the %1 that are done',
                done
              )
            : trans.__('Stop')}
        </LinkButton>
      )}
      {!canStart && table}
      {message && <span role="status">{message}</span>}
    </div>
  );
}

interface ITaskDetailProps extends ITasksGridProps {
  task: ITask;
  /** Whether the row above has the name and the finding. */
  isInList?: boolean;
  moves: FindingMoves;
  /** The area has its height. */
  onDrawn: () => void;
  takesFocus: boolean;
  /** The task of that decision. */
  decided: ITask | null;
  onUndoDecided: (task: ITask) => void;
}

function TaskDetail(props: ITaskDetailProps): JSX.Element {
  const { task, isInList, load, onOpen, onRelease, rendermime, trans } = props;
  const { moves, onDrawn } = props;
  const [outputs, setOutputs] = React.useState<IOutput[] | null>(null);
  /** The area keeps its height until the page has the new outputs. */
  const [height, setHeight] = React.useState(moves.height);
  const detail = React.useRef<HTMLDivElement>(null);
  /** The page does not scroll to a finding that changes while it is open. */
  const isInView = React.useRef(false);
  const isDone = task.state === 'done';
  const isAgain = !isDone && task.before !== undefined;
  React.useEffect(() => {
    if (props.takesFocus) {
      detail.current!.focus({ preventScroll: true });
    }
  }, []);
  React.useEffect(() => {
    if (!isDone) {
      return;
    }
    let current = true;
    load(task).then(
      loaded => current && setOutputs(loaded),
      () => current && setOutputs([])
    );
    return () => {
      current = false;
    };
  }, [isDone]);
  React.useEffect(() => {
    let current = true;
    const frame = requestAnimationFrame(async () => {
      // A chart has its height once its image is loaded.
      const images = [...detail.current!.querySelectorAll('img')];
      await Promise.all(images.map(each => each.decode().catch(() => null)));
      await moves.ended;
      if (current) {
        const isWhole = outputs !== null || !isDone;
        if (isWhole) {
          setHeight(undefined);
        }
        if (!isInView.current) {
          onDrawn();
          isInView.current = isWhole;
        }
      }
    });
    return () => {
      current = false;
      cancelAnimationFrame(frame);
    };
  }, [outputs, isDone]);
  return (
    <div
      className="groundwork-detail"
      ref={detail}
      style={{ minHeight: height }}
      tabIndex={-1}
      role="group"
      aria-label={`${task.name}: ${task.finding ?? ''}`}
      data-lm-suppress-shortcuts="true"
    >
      {!isInList && (
        <div>
          <strong>{task.name}</strong>
          {isDone && `: ${task.finding}`}
        </div>
      )}
      {task.disputes.map(dispute => (
        <div className="groundwork-note groundwork-look" key={dispute.text}>
          {trans.__('Disputed by %1: %2', dispute.by, dispute.text)}{' '}
          {task.notebook === null && (
            <LinkButton onClick={() => props.onResolve(task, dispute)}>
              {trans.__('Resolve')}
            </LinkButton>
          )}
        </div>
      ))}
      {task.changed && (
        <div className="groundwork-note groundwork-look">
          {task.changed === 'failed'
            ? trans.__('The code now fails.')
            : trans.__('The code now gives a different result.')}
        </div>
      )}
      {(task.decision || isAgain) && (
        <div className="groundwork-note">
          {isAgain
            ? `${
                task.state === 'working'
                  ? trans.__('An agent is doing it again.')
                  : trans.__('Waiting for an agent to do it again.')
              } ${earlierFinding(task, trans)}`
            : task.decision === 'agreed'
              ? trans.__('You agreed with this.')
              : trans.__(
                  'You corrected this. The agent wrote: %1',
                  task.before
                )}{' '}
          <LinkButton onClick={() => props.onUndo(task)}>
            {trans.__('Undo')}
          </LinkButton>
        </div>
      )}
      {task.assumed_differently && (
        <div className="groundwork-note">
          {trans.__('Different assumption: %1', task.assumed_differently)}
        </div>
      )}
      {outputs && outputs.length > 0 && (
        <Outputs outputs={outputs} rendermime={rendermime} />
      )}
      {task.state === 'waiting' ? (
        <span className="groundwork-note">
          {trans.__('No agent has started on this yet.')}
        </span>
      ) : task.notebook === null ? null : (
        <button
          type="button"
          className="groundwork-link"
          onClick={() => onOpen(task)}
          data-lm-suppress-shortcuts="true"
        >
          {trans.__('Open its notebook')}
        </button>
      )}
      {task.state === 'working' && (
        <LinkButton onClick={() => onRelease([task])}>
          {trans.__('Let another agent take it')}
        </LinkButton>
      )}
      {isDone && <DecideControls {...props} />}
      {props.decided && (
        <div className="groundwork-note">
          {trans.__('You decided on %1.', props.decided.name)}{' '}
          <LinkButton onClick={() => props.onUndoDecided(props.decided!)}>
            {trans.__('Undo')}
          </LinkButton>
        </div>
      )}
    </div>
  );
}

function DecideControls(props: ITasksGridProps & { task: ITask }): JSX.Element {
  const { task, onDecide, onReopen, trans } = props;
  const [text, setText] = React.useState('');
  const isWritten = text.trim() !== '';
  const useWords = (): void => {
    if (isWritten) {
      onDecide(task, text);
      setText('');
    }
  };
  const doAgain = (words: string): void =>
    void onReopen([task.name], `${task.name}: ${words}`, true);
  const { changed, disputes } = task;
  const faults = [
    ...(changed
      ? [
          'The code gives something else than the finding. Run it, and write the finding again.'
        ]
      : []),
    ...disputes.map(dispute => dispute.text)
  ];
  return (
    <div className="groundwork-decide">
      {(!task.decision || faults.length > 0) && !isWritten && (
        <LinkButton onClick={() => onDecide(task)}>
          {trans.__('It is right')}
        </LinkButton>
      )}
      {faults.length > 0 && !isWritten && (
        <LinkButton onClick={() => doAgain(faults.join(' '))}>
          {trans.__('Tell an agent to do it again')}
        </LinkButton>
      )}
      <input
        type="text"
        className="jp-mod-styled"
        value={text}
        placeholder={trans.__('Not right? Write what is right')}
        aria-label={trans.__('Not right? Write what is right')}
        onChange={event => setText(event.target.value)}
        onKeyDown={onEnter(useWords)}
        data-lm-suppress-shortcuts="true"
      />
      {isWritten && (
        <>
          <LinkButton onClick={useWords}>{trans.__('Use my words')}</LinkButton>
          <LinkButton onClick={() => doAgain(text)}>
            {trans.__('Tell an agent to do it again')}
          </LinkButton>
        </>
      )}
    </div>
  );
}
