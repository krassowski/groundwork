import type { IOutput } from '@jupyterlab/nbformat';
import type { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import type { TranslationBundle } from '@jupyterlab/translation';
import type { LabIcon } from '@jupyterlab/ui-components';
import { checkIcon, errorIcon, stopIcon } from '@jupyterlab/ui-components';
import * as React from 'react';

import { LinkButton, Marked, Outputs } from './controls';
import { Countdown, pauseOnUse } from './countdown';
import type { IDispute, IMessage, ISplit, ITasksOption, Level } from './format';
import { shownCode, withoutMarks } from './format';
import { duration } from './agents';
import {
  agentsIcon,
  comparingIcon,
  criticalIcon,
  doubleCheckIcon,
  noteIcon,
  stuckIcon
} from './icons';
import type { ILink, Picked } from './messages';
import { FindingMoves, scrollToFinding } from './moves';
import type { IWantedTask } from './questionView';
import type { ShownTask } from './taskCells';
import type { IDoubleChecked, ITask, ITasksChoice } from './tasks';
import {
  choicesOf,
  isReopened,
  isUnrated,
  levelOf,
  needsLook,
  sampleOf,
  uncheckedTasks,
  usualTime,
  withSilent
} from './tasks';
import {
  canStart as canStartOthers,
  needsAgent,
  startWords,
  StopLine
} from './stopControls';
import { StuckTasks, whyStuck } from './stuck';
import { TasksMenu } from './tasksMenu';
import { fill, TaskNames, UsedMessages } from './usedMessages';

const MIN_TASKS_AS_SQUARES = 200;

const MIN_TASKS_WITH_SEARCH = 30;

const SAMPLE_SIZE = 5;

const TILE = '.groundwork-tile';

export interface ITasksGridProps {
  /** The ID of the question. */
  question: string;
  tasks: ITask[];
  /** A new object each time, so that one task can be opened twice. */
  wanted?: Pick<IWantedTask, 'name' | 'filter'> | null;
  /** Undefined when each task has a notebook. */
  shown?: ShownTask;
  onShow: (task: ShownTask) => void;
  load: (task: ITask) => Promise<IOutput[]>;
  onOpen: (task: ITask) => void;
  /** The tasks whose agents gave no sign for a while. */
  silent: string[];
  onRelease: (tasks: ITask[]) => void;
  /** How many tasks agents can take. By default, all of them. */
  limit?: number;
  halted?: boolean;
  /** When the tasks that wait start, in milliseconds. Null without a countdown. */
  startsAt?: number | null;
  /** The length of the countdown in seconds. With 0, the tasks wait for the person. */
  startsAfter?: number;
  /** Whether the other tasks started after the countdown. */
  hasStarted?: boolean;
  onPause: () => void;
  asked?: boolean;
  /** Whether an agent will probably still set the levels of the findings. */
  comparing?: boolean;
  /** What the critical findings change. */
  why?: string;
  /** In its instructions and setup, `{task}` stands for the name of a task. */
  split: Pick<ISplit, 'instructions' | 'setup'>;
  /** What the person added for the agents. */
  note?: string;
  /** How many code cells of the tasks are in the notebook. */
  hiddenCells?: number;
  /** Without a chat, the person has to paste the request. */
  chat: boolean;
  agent?: string;
  /** Null when no agent has double-checked the findings. */
  doubleCheck?: IDoubleChecked | null;
  onDoubleCheck: () => Promise<void>;
  onStart: (note: string) => Promise<void>;
  onStop: () => void;
  /** Stops the agent of one task. */
  onStopTask: (name: string) => void;
  onResume: (name: string) => Promise<void>;
  onOpenTable: () => void;
  asList?: boolean;
  options: ITasksOption[];
  /** The tasks that wait for another agent, although no agent has a request for them. */
  unasked: string[];
  messages: IMessage[];
  /** Which agent used the message of which other one. Only an open finding shows it. */
  readLinks: () => ILink[];
  /** Shows the agents and their messages over time, at a link or a task. */
  onShowMessages: (picked?: Picked) => void;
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

export type TileState =
  'waiting' | 'working' | 'stuck' | 'stopped' | 'done' | 'checked' | Level;

const STATE_ICONS: Partial<Record<TileState, LabIcon>> = {
  stuck: stuckIcon,
  stopped: stopIcon,
  done: checkIcon,
  checked: doubleCheckIcon,
  critical: criticalIcon,
  look: errorIcon,
  note: noteIcon
};

/** A screen reader gets the words of the state from the label beside the icon. */
export const StateIcon = React.memo(function StateIcon({
  state,
  isComparing
}: {
  state: TileState;
  isComparing?: boolean;
}): JSX.Element {
  const Icon = isComparing ? comparingIcon : STATE_ICONS[state];
  return (
    <span className="groundwork-state-icon" aria-hidden="true">
      {Icon && <Icon.react tag="span" />}
    </span>
  );
});

export function tileState(task: ITask): TileState {
  const level = levelOf(task);
  if (level) {
    return level;
  }
  return task.state === 'done' && task.decision ? 'checked' : task.state;
}

export function stateWords(
  trans: TranslationBundle
): Record<TileState, string> {
  return {
    waiting: trans.__('waiting for an agent'),
    working: trans.__('an agent is working on it'),
    stuck: trans.__('stuck'),
    stopped: trans.__('stopped by you'),
    done: trans.__('done'),
    checked: trans.__('checked by you'),
    critical: trans.__('critical'),
    look: trans.__('needs a look'),
    note: trans.__('note')
  };
}

/** After the person stopped all agents of a question. */
export function haltedWords(left: number, trans: TranslationBundle): string {
  return trans._n(
    'You stopped this. %1 task is not done.',
    'You stopped this. %1 tasks are not done.',
    left
  );
}

/** For a task that no agent has now. */
function waitingWords(
  { resumed, taken_away, wanted }: ITask,
  isUnasked: boolean,
  trans: TranslationBundle
): string {
  if (taken_away && !wanted) {
    return trans.__('You stopped the agent that worked on this.');
  }
  if (isUnasked) {
    return trans.__('No agent has taken this yet.');
  }
  if (resumed) {
    return trans.__('Waiting for another agent to go on with this.');
  }
  return taken_away
    ? trans.__('Waiting for another agent.')
    : trans.__('No agent has started on this yet.');
}

function isUnchecked({ state, decision }: ITask): boolean {
  return state === 'done' && decision === undefined;
}

/** Without a chat. */
export function copiedWords(trans: TranslationBundle): string {
  return trans.__('Copied. Paste the request into the chat with your agent.');
}

/** JupyterLab cancels the submit event of a form inside a cell. */
export function onEnter(
  send: () => void
): (event: React.KeyboardEvent) => void {
  return event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      send();
    }
  };
}

/** How many letters tell each name from the others, such as 7 for "class 1" and "class 2". */
export function lettersToTell(names: string[]): number {
  const sorted = [...names].sort();
  const needs = sorted.map((name, i) => {
    const neighbours = [sorted[i - 1], sorted[i + 1]].filter(Boolean);
    const shared = Math.max(
      0,
      ...neighbours.map(other => sharedStart(name, other))
    );
    return Math.min(name.length, shared + 1);
  });
  return Math.max(0, ...needs);
}

/** In pixels. */
export function tileWidth(names: string[]): number {
  return Math.min(220, Math.max(96, 36 + 6 * lettersToTell(names)));
}

function sharedStart(a: string, b: string): number {
  let length = 0;
  while (length < a.length && a[length] === b[length]) {
    length += 1;
  }
  return length;
}

interface IFilter {
  kind:
    | Level
    /** The findings that are critical or need a look. */
    | 'open'
    | 'stuck'
    | 'different'
    | 'sample'
    | 'unchecked'
    | 'double-checked';
  /** The tasks of a random sample or of a double-check, which stay the same while they are shown. */
  names?: string[];
}

/** A finding leaves these lists when the person decides about it. */
const LEAVES: IFilter['kind'][] = [
  'critical',
  'look',
  'note',
  'open',
  'unchecked'
];

function passes(task: ITask, filter: IFilter | null): boolean {
  switch (filter?.kind) {
    case 'critical':
    case 'look':
    case 'note':
      return levelOf(task) === filter.kind;
    case 'open':
      return needsLook(task);
    case 'stuck':
      return task.state === 'stuck';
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
  const { silent, wanted, options, shown, onShow, trans } = props;
  const { split, note, comparing, why } = props;
  const tasks = withSilent(props.tasks, ({ name }) => silent.includes(name));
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
  /** Whether the control with the focus is gone, so that the keys go on in the finding. */
  const [isOpened, setOpened] = React.useState(false);
  const isListed = (name: string): boolean =>
    listed.some(each => each.name === name);
  const tileOf = (name: string): HTMLElement | undefined => {
    const all = tiles.current!.querySelectorAll<HTMLElement>(TILE);
    return all[listed.findIndex(each => each.name === name)];
  };
  const choose = (name: string | null, takesFocus = false): void => {
    if (name !== null && name !== chosen) {
      moves.prepare(tiles.current!, tileOf(name));
    }
    setOpened(takesFocus);
    setChosen(name);
    if (isHere && shown !== true) {
      onShow(name);
    }
  };
  const [optionKey, setOption] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (wanted) {
      setFilter(wanted.filter ? { kind: wanted.filter } : null);
      setSearch('');
      choose(wanted.name ?? null);
    }
  }, [wanted]);
  React.useLayoutEffect(() => moves.show(tiles.current!), [chosen]);
  const option = options.find(each => keyOf(each) === optionKey);
  const task = tasks.find(each => each.name === chosen);
  const [decided, setDecided] = React.useState<ITask | null>(null);
  const openNext = (): boolean => {
    const place = listed.findIndex(each => each.name === chosen);
    const others = [...listed.slice(place + 1), ...listed.slice(0, place)];
    const next =
      filter?.kind === 'unchecked' || filter?.kind === 'note'
        ? others.find(each => passes(each, filter))
        : (others.find(each => levelOf(each) === 'critical') ??
          others.find(needsLook));
    if (next) {
      choose(next.name, true);
    }
    return next !== undefined;
  };
  const focusOn = (tile: HTMLElement | undefined): void => {
    const filters = tiles.current!.parentElement!.querySelector<HTMLElement>(
      '.groundwork-filters button'
    );
    (tile ?? filters)?.focus({ preventScroll: true });
  };
  /** A decision removes the control that has the focus. */
  const focusTile = (isLeaving = false): void => {
    const all = [...tiles.current!.querySelectorAll<HTMLElement>(TILE)];
    const place = all.findIndex(each => each.matches('[aria-pressed="true"]'));
    focusOn(isLeaving ? (all[place + 1] ?? all[place - 1]) : all[place]);
  };
  const links = task ? props.readLinks() : [];
  const detail: Omit<ITaskDetailProps, 'task'> = {
    ...props,
    links,
    onDecide: (...decision) => {
      const hasNext = openNext();
      setDecided(hasNext ? decision[0] : null);
      if (!hasNext) {
        focusTile(filter !== null && LEAVES.includes(filter.kind));
      }
      props.onDecide(...decision);
    },
    onUndo: undone => {
      focusTile();
      props.onUndo(undone);
    },
    onChoose: name => {
      if (!isListed(name)) {
        setFilter(null);
        setSearch('');
      }
      setDecided(null);
      choose(name, true);
    },
    onScroll: () => scrollToFinding(tiles.current!),
    onWhole: () => moves.resize(tiles.current!),
    takesFocus: isOpened,
    decided: isOpened ? decided : null,
    onUndoDecided: undone => {
      setDecided(null);
      choose(undone.name, true);
      props.onUndo(undone);
    }
  };
  const linked = new Map(
    links
      .filter(each => !each.isEarlier)
      .flatMap(({ from, to, kind }): [string, ILink['kind']][] =>
        from === task?.name
          ? [[to, kind]]
          : to === task?.name
            ? [[from, kind]]
            : []
      )
  );
  const words = stateWords(trans);
  return (
    <div
      className="groundwork-tasks"
      data-question={props.question}
      {...pauseOnUse(props.onPause)}
    >
      <div className="groundwork-summary-line">
        <Summary {...props} tasks={tasks} />
        <LinkButton onClick={() => props.onShowMessages()}>
          <span className="groundwork-with-icon">
            <agentsIcon.react tag="span" />
            {trans.__('Show the agents over time')}
          </span>
        </LinkButton>
      </div>
      <Corrections
        {...props}
        onChoose={detail.onChoose}
        onUndo={undone => {
          focusOn(tileOf(undone.name));
          props.onUndo(undone);
        }}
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
      {why && (
        <div className="groundwork-levels-why">
          <Marked text={why} />
        </div>
      )}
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
          const isComparing = comparing && isUnrated(each);
          const now =
            each.state === 'waiting'
              ? trans.__('waiting for an agent to do it again')
              : words[state];
          const about =
            each.state === 'stuck'
              ? whyStuck(each, trans)
              : isReopened(each)
                ? `${now}. ${earlierFinding(each, trans)}`
                : (each.finding ?? words[state]);
          return (
            <React.Fragment key={each.name}>
              <button
                type="button"
                className="groundwork-tile"
                data-task={each.name}
                data-jp-suppress-context-menu="true"
                data-state={state}
                data-comparing={isComparing ? 'true' : undefined}
                data-assumed-differently={
                  each.assumed_differently ? 'true' : undefined
                }
                data-other={
                  option && !option.tasks.includes(each.name)
                    ? 'true'
                    : undefined
                }
                data-linked={linked.get(each.name)}
                title={withoutMarks(`${each.name}: ${about}`)}
                aria-label={`${each.name}: ${words[state]}`}
                aria-pressed={each.name === chosen}
                onClick={() => choose(each.name === chosen ? null : each.name)}
                data-lm-suppress-shortcuts="true"
              >
                <StateIcon state={state} isComparing={isComparing} />
                <span className="groundwork-tile-name">{each.name}</span>
                {asList && (
                  <span className="groundwork-tile-finding">
                    <Marked text={about} />
                  </span>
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
            'The cells of all tasks are below. To run a task yourself, start with its first cell.'
          )
        : shown === null
          ? trans._n(
              '%1 code cell of the tasks is hidden here. Click its task to see it.',
              '%1 code cells of the tasks are hidden here. Click a task to see its cells.',
              hiddenCells
            )
          : trans.__(
              'The cells of "%1" are below. To run them yourself, start with the first one.',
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
  const levels = countLevels(tasks);
  const stuck = tasks.filter(({ state }) => state === 'stuck').length;
  const different = tasks.filter(task => task.assumed_differently).length;
  const quiet = uncheckedTasks(tasks).length;
  const unchecked = tasks.filter(isUnchecked).length;
  const isStarted = tasks.some(task => tileState(task) === 'checked');
  const choices: { kind: IFilter['kind']; words: string }[] = [
    ...[
      { kind: 'critical' as const, words: trans.__('Critical') },
      { kind: 'look' as const, words: trans.__('Need a look') },
      { kind: 'note' as const, words: trans.__('Notes') }
    ].filter(({ kind }) => levels[kind] > 0 || filter?.kind === kind),
    ...(stuck > 0 || filter?.kind === 'stuck'
      ? [{ kind: 'stuck' as const, words: trans.__('Stuck') }]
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
    ...levels,
    open: null,
    stuck,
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
          <Marked text={each.text} /> <strong>{each.tasks.length}</strong>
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
  const { messages, tasks, onReopen, onShowMessages, trans } = props;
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
  const list = (
    <details>
      <summary>
        {trans.__('What the agents told each other (%1)', messages.length)}
      </summary>
      <ul>
        {messages.map(({ task, to, text: words, at, taken_back }) => (
          <li key={`${at}${task ?? ''}`}>
            <strong>
              {task ??
                (to ? trans.__('You to %1', to.join(', ')) : trans.__('You'))}
            </strong>
            : {shownCode(words)}
            {taken_back && (
              <span className="groundwork-note">
                {' '}
                {trans.__('You took it back.')}
              </span>
            )}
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
  return (
    <div className="groundwork-messages">
      {list}
      <LinkButton onClick={() => onShowMessages()}>
        {trans.__('Show who used which message')}
      </LinkButton>
    </div>
  );
}

function countLevels(tasks: ITask[]): Record<Level, number> {
  const count = (level: Level): number =>
    tasks.filter(task => levelOf(task) === level).length;
  return {
    critical: count('critical'),
    look: count('look'),
    note: count('note')
  };
}

function Summary(props: ITasksGridProps): JSX.Element {
  const { tasks, comparing, onRelease, trans } = props;
  const count = (state: ITask['state']): number =>
    tasks.filter(task => task.state === state).length;
  const { critical, look, note } = countLevels(tasks);
  const done = count('done');
  const isDone = done === tasks.length;
  const working = count('working');
  const stopped = count('stopped');
  const stuck = tasks.filter(({ state }) => state === 'stuck');
  return (
    <div className="groundwork-summary" role="status">
      <strong>{trans.__('%1 of %2 tasks done', done, tasks.length)}</strong>
      {working > 0 && (
        <span>
          {trans._n('%1 agent is working', '%1 agents are working', working)}
        </span>
      )}
      {stopped > 0 && <span>{trans.__('%1 stopped', stopped)}</span>}
      {critical > 0 && (
        <span className="groundwork-critical">
          <StateIcon state="critical" />
          {trans.__('%1 critical', critical)}
        </span>
      )}
      {look > 0 && (
        <span className="groundwork-look">
          <StateIcon state="look" />
          {trans._n('%1 needs a look', '%1 need a look', look)}
        </span>
      )}
      {note > 0 && (
        <span className="groundwork-level-note">
          <StateIcon state="note" />
          {trans._n('%1 note', '%1 notes', note)}
        </span>
      )}
      {isDone && comparing && tasks.some(isUnrated) && (
        <span>{trans.__('not compared yet')}</span>
      )}
      {stuck.length > 0 && (
        <span>
          <StuckTasks tasks={stuck} trans={trans} />
          <LinkButton onClick={() => onRelease(stuck)}>
            {trans._n(
              'Let another agent take it',
              'Let other agents take them',
              stuck.length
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

/** The findings to look at again after the person corrected another one. */
function Corrections(
  props: ITasksGridProps & { onChoose: (name: string) => void }
): JSX.Element {
  const { tasks, onChoose, onUndo, trans } = props;
  const users = (name: string): string[] =>
    tasks
      .filter(({ corrected }) => corrected?.includes(name))
      .map(each => each.name);
  return (
    <>
      {tasks
        .filter(({ name }) => users(name).length > 0)
        .map(task => (
          <div
            className="groundwork-shown groundwork-corrected"
            key={task.name}
            role="status"
          >
            {fill(
              trans._n(
                'You corrected %2. %1 finding uses its message: %3.',
                'You corrected %2. %1 findings use its message: %3.',
                users(task.name).length,
                '%2',
                '%3'
              ),
              {
                '%2': (
                  <TaskNames
                    names={[task.name]}
                    onChoose={onChoose}
                    trans={trans}
                  />
                ),
                '%3': (
                  <TaskNames
                    names={users(task.name)}
                    onChoose={onChoose}
                    trans={trans}
                  />
                )
              }
            )}{' '}
            <LinkButton onClick={() => onUndo(task)}>
              {trans.__('Undo')}
            </LinkButton>
          </div>
        ))}
    </>
  );
}

function WorkControls(props: ITasksGridProps): JSX.Element | null {
  const { tasks, limit, chat, onStart, onStop, onOpenTable, trans } = props;
  const { halted, doubleCheck, onReopen, onDoubleCheck } = props;
  const { startsAt = null, startsAfter = 0, hasStarted, onPause } = props;
  const [note, setNote] = React.useState('');
  const [message, setMessage] = React.useState<string | null>(null);
  const waiting = tasks.filter(task => task.state === 'waiting').length;
  const working = tasks.filter(task => task.state === 'working').length;
  const done = tasks.filter(task => task.state === 'done').length;
  const isCounting = startsAt !== null;
  const canStart = canStartOthers(props) && !isCounting;
  const field = React.useRef<HTMLInputElement>(null);
  const [takesFocus, setTakesFocus] = React.useState(false);
  React.useEffect(() => {
    // The button that had the focus is gone.
    if (takesFocus && canStart) {
      field.current!.focus({ preventScroll: true });
      setTakesFocus(false);
    }
  }, [takesFocus, canStart]);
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
      setMessage(chat ? null : copiedWords(trans));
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
          {haltedWords(tasks.length - done, trans)}
        </span>
      )}
      {isCounting && (
        <Countdown
          at={startsAt}
          waiting={waiting}
          onStart={() => void start()}
          onPause={() => {
            onPause();
            setTakesFocus(true);
          }}
          trans={trans}
        />
      )}
      {waiting > 0 &&
        limit !== undefined &&
        !halted &&
        !canStart &&
        !isCounting && (
          <span className="groundwork-note">
            {chat && startsAfter > 0
              ? trans._n(
                  'The other %2 tasks start %3 s after the first finding. You can pause them then.',
                  'The other %2 tasks start %3 s after the first %1 findings. You can pause them then.',
                  limit,
                  tasks.length - limit,
                  startsAfter
                )
              : trans._n(
                  'You see the first finding before the other %2 tasks start.',
                  'You see the first %1 findings before the other %2 tasks start.',
                  limit,
                  tasks.length - limit
                )}
          </span>
        )}
      {hasStarted && waiting + working > 0 && !halted && (
        <span className="groundwork-note">
          {trans.__('You did not pause, so the other tasks started.')}
        </span>
      )}
      {canStart && (
        <div className="groundwork-work-form">
          <input
            ref={field}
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
            {startWords(tasks, trans)}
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
      {waiting + working > 0 && !canStart && !isCounting && (
        <LinkButton onClick={onStop}>
          {done > 0
            ? trans._n(
                'Stop, keep the one that is done',
                'Stop, keep the %1 that are done',
                done
              )
            : trans.__('Stop all agents')}
        </LinkButton>
      )}
      {!canStart && table}
      {message && <span role="status">{message}</span>}
    </div>
  );
}

interface ITaskDetailProps extends ITasksGridProps {
  task: ITask;
  links: ILink[];
  /** Whether the row above has the name and the finding. */
  isInList?: boolean;
  /** Brings the finding into view. */
  onScroll: () => void;
  /** The page has the finding with its outputs. */
  onWhole: () => void;
  takesFocus: boolean;
  /** Opens the finding of another task. */
  onChoose: (name: string) => void;
  /** The task of that decision. */
  decided: ITask | null;
  onUndoDecided: (task: ITask) => void;
}

function TaskDetail(props: ITaskDetailProps): JSX.Element {
  const { task, isInList, load, onOpen, onRelease, rendermime, trans } = props;
  const [outputs, setOutputs] = React.useState<IOutput[] | null>(null);
  const detail = React.useRef<HTMLDivElement>(null);
  const [note, setNote] = React.useState<string | null>(null);
  const isUnasked = props.unasked.includes(task.name);
  const resume = async (name: string): Promise<void> => {
    await props.onResume(name);
    setNote(needsAgent(task) && !props.chat ? copiedWords(trans) : null);
  };
  /** The page does not scroll to a finding that changes while it is open. */
  const isInView = React.useRef(false);
  const isDone = task.state === 'done';
  const isStuck = task.state === 'stuck';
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
      if (current) {
        const isWhole = outputs !== null || !isDone;
        if (!isInView.current) {
          props.onScroll();
          isInView.current = isWhole;
        }
        if (isWhole) {
          props.onWhole();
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
      tabIndex={-1}
      role="group"
      aria-label={withoutMarks(`${task.name}: ${task.finding ?? ''}`)}
      data-lm-suppress-shortcuts="true"
    >
      {!isInList && (
        <div>
          <strong>{task.name}</strong>
          {isDone && <Marked text={`: ${task.finding}`} />}
        </div>
      )}
      {task.disputes.map(dispute => (
        <div className="groundwork-note groundwork-look" key={dispute.text}>
          <Marked
            text={trans.__('Disputed by %1: %2', dispute.by, dispute.text)}
          />{' '}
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
      {task.corrected?.map(name => (
        <div className="groundwork-note groundwork-look" key={name}>
          {trans.__(
            'Uses the message of %1, whose finding you corrected.',
            name
          )}
        </div>
      ))}
      {isStuck && (
        <div className="groundwork-note groundwork-stuck">
          {whyStuck(task, trans)}
        </div>
      )}
      {(task.decision || isAgain) && (
        <div className="groundwork-note">
          {isAgain
            ? isStuck
              ? earlierFinding(task, trans)
              : `${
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
      <UsedMessages
        name={task.name}
        links={props.links}
        hasChoices={choicesOf(props.options).length > 1}
        onChoose={props.onChoose}
        onCompare={props.onShowMessages}
        trans={trans}
      />
      {outputs && outputs.length > 0 && (
        <Outputs outputs={outputs} rendermime={rendermime} />
      )}
      {task.state === 'waiting' ? (
        <span className="groundwork-note">
          {waitingWords(task, isUnasked, trans)}{' '}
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
      <StopLine {...props} isUnasked={isUnasked} onResume={resume} />
      {(task.state === 'working' || isStuck) && (
        <LinkButton onClick={() => onRelease([task])}>
          {trans.__('Let another agent take it')}
        </LinkButton>
      )}
      {note && task.state === 'waiting' && (
        <div className="groundwork-note" role="status">
          {note}
        </div>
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
  const { task, tasks, onDecide, onReopen, trans } = props;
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
  const { changed, corrected = [], disputes } = task;
  const faults = [
    ...(changed
      ? [
          'The code gives something else than the finding. Run it, and write the finding again.'
        ]
      : []),
    ...disputes.map(dispute => dispute.text),
    ...corrected.map(name => {
      const { finding } = tasks.find(each => each.name === name)!;
      return `You used the message of ${name}, and the person corrected the finding of ${name}: ${finding}`;
    })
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
