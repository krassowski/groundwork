import type { TranslationBundle } from '@jupyterlab/translation';
import { runIcon } from '@jupyterlab/ui-components';
import * as React from 'react';

import { clock } from './axis';
import { LinkButton } from './controls';
import { Countdown, pauseOnUse } from './countdown';
import { shownCode } from './format';
import { agentsIcon, pauseIcon } from './icons';
import type { IDifference, ILink, IRowGroup, Picked } from './messages';
import { groupsOf, linkIn, shownTime, spansOf, timeAt } from './messages';
import type { IMessagesData } from './messagesData';
import type { IShownGroup, IShownMessage } from './messagesGraph';
import {
  BUBBLE,
  MessagesGraph,
  PERSON,
  tasksNear,
  useSize
} from './messagesGraph';
import type {
  IMessagesPanelProps,
  IPanelNote,
  PanelTab
} from './messagesPanel';
import { MessagesPanel } from './messagesPanel';
import { isMotionReduced } from './moves';
import { AllAgentsButton, needsAgent } from './stopControls';
import { choicesOf, levelOf } from './tasks';
import { copiedWords, haltedWords, StateIcon, stateWords } from './tasksView';

/** In pixels. In a narrower tab, the panel is below the graph. */
const MIN_WIDTH = 860;

/** How long the whole run plays, in milliseconds. */
const PLAY_TIME = 16_000;

/** Between two pictures without motion, in milliseconds. */
const STILL_TIME = 1000;

type PanelProps = Omit<
  IMessagesPanelProps,
  | 'at'
  | 'clockOf'
  | 'data'
  | 'isLive'
  | 'note'
  | 'onEnd'
  | 'onNote'
  | 'onPick'
  | 'onResume'
  | 'onTab'
  | 'picked'
  | 'since'
  | 'tab'
>;

export interface IMessagesViewProps extends PanelProps {
  /** Null when the question is not in the notebook. */
  data: IMessagesData | null;
  /** A new object each time, so that one line can be opened twice. */
  wanted?: { picked?: Picked };
  /** The time does not go on in a tab that nobody can see. */
  isVisible: boolean;
  /** Whether the page knows that the agent of a task works now. */
  isAtWork: (task: string) => boolean;
  /** Whether an agent has a request about the question. */
  asked: boolean;
  /** When the tasks that wait start, in milliseconds. Null without a countdown. */
  startsAt: number | null;
  onPause: () => void;
  /** Shows the agents of all open notebooks. Null when the side bar does not have them. */
  onShowList: (() => void) | null;
}

/** The time that the page shows, in milliseconds without the pauses. Null at the end. */
interface IReplay {
  shown: number | null;
  isPlaying: boolean;
  setShown: (shown: number | null) => void;
  toggle: () => void;
}

function useReplay(total: number): IReplay {
  const [shown, setShown] = React.useState<number | null>(null);
  const [isPlaying, setPlaying] = React.useState(false);
  const end = React.useRef(total);
  end.current = total;
  React.useEffect(() => {
    if (!isPlaying) {
      return;
    }
    const speed = Math.max(1, end.current / PLAY_TIME);
    const isStill = isMotionReduced();
    let last = performance.now();
    let place = shown ?? 0;
    let next: number;
    const step = (): void => {
      const now = performance.now();
      place += (now - last) * speed;
      last = now;
      if (place >= end.current) {
        setShown(null);
        setPlaying(false);
        return;
      }
      setShown(place);
      next = isStill
        ? window.setTimeout(step, STILL_TIME)
        : requestAnimationFrame(step);
    };
    step();
    return () => {
      cancelAnimationFrame(next);
      clearTimeout(next);
    };
  }, [isPlaying]);
  return {
    shown,
    isPlaying,
    setShown: wanted => {
      setPlaying(false);
      setShown(wanted);
    },
    toggle: () => setPlaying(!isPlaying)
  };
}

/** Now, while agents work. */
function useNow(isLive: boolean): number {
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    if (!isLive) {
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isLive]);
  return now;
}

/** The agents of a question and their messages, over time. */
export function MessagesView(props: IMessagesViewProps): JSX.Element {
  const { data, trans } = props;
  const host = React.useRef<HTMLDivElement>(null);
  const [width] = useSize(host);
  return (
    <div
      className="groundwork-talk"
      data-column={width < MIN_WIDTH ? 'true' : undefined}
      ref={host}
    >
      {width === 0 ? null : data ? (
        <Messages {...props} data={data} />
      ) : (
        <p className="groundwork-talk-empty">
          {trans.__('The question is not in the notebook any more.')}
        </p>
      )}
    </div>
  );
}

function Messages(
  props: IMessagesViewProps & { data: IMessagesData }
): JSX.Element {
  const { wanted, isVisible, isAtWork, unasked, chat, actions, trans } = props;
  const { startsAt, onPause } = props;
  const { conversation, tasks } = props.data;
  const [picked, setPicked] = React.useState<Picked | null>(
    wanted?.picked ?? null
  );
  const isLive = tasks.some(({ state }) => state === 'working');
  const [tab, setTab] = React.useState<PanelTab>(
    isLive || conversation.messages.length === 0 ? 'messages' : 'overview'
  );
  const [isNear, setNear] = React.useState(false);
  const [isLinked, setLinked] = React.useState(false);
  const [choice, setChoice] = React.useState<string | undefined>(
    conversation.options[0]?.choice
  );
  const choices = choicesOf(conversation.options);
  const own = choices.find(each => each.choice === choice) ?? choices[0];
  // An orange line goes from one group of rows to another.
  const data = React.useMemo(
    () => ({
      ...props.data,
      links: props.data.links.map(link => linkIn(link, own?.choice))
    }),
    [props.data, own?.choice]
  );
  const { links } = data;
  const now = useNow(isLive && isVisible);
  const spans = React.useMemo(
    () => spansOf(conversation, now, isAtWork),
    [conversation, isLive ? now : 0]
  );
  const { time: total } = shownTime(spans, Infinity);
  const { shown, isPlaying, setShown, toggle } = useReplay(total);
  const at = shown === null ? null : timeAt(spans, shown);
  const [since, setSince] = React.useState(Date.now);
  const [note, setNote] = React.useState<IPanelNote | null>(null);
  React.useEffect(() => {
    const waits = (name: string): boolean =>
      tasks.some(task => task.name === name && task.state === 'waiting');
    setNote(known => (known?.request?.every(waits) === false ? null : known));
  }, [tasks]);

  const place = React.useRef({ at, links });
  place.current = { at, links };
  const pick = React.useCallback(
    (next: Picked | null, about?: Pick<IDifference, 'choice'>) => {
      const { at: time, links: lines } = place.current;
      const line = lineOf(next, lines);
      if (line && time !== null && (line.said ?? line.read ?? 0) > time) {
        // At that time, the page does not have the line yet.
        setShown(null);
      }
      if (about) {
        setChoice(about.choice);
      }
      setPicked(next);
      setNear(false);
      // The person still has to paste a request that waits.
      setNote(known => (known?.request ? known : null));
    },
    []
  );
  // Only the rows that change are drawn again, so their functions stay the same.
  const stop = React.useCallback(
    (name: string) => actions.stop(name),
    [actions]
  );
  const resume = React.useCallback(
    async (name: string): Promise<void> => {
      const isCopied =
        !chat && needsAgent(tasks.find(each => each.name === name)!);
      await actions.resume(name);
      setNote(isCopied ? { text: copiedWords(trans), request: [name] } : null);
    },
    [actions, tasks, chat]
  );
  const start = async (): Promise<void> => {
    const request = tasks
      .filter(({ state }) => state === 'waiting')
      .map(({ name }) => name);
    try {
      await actions.start();
      setNote(chat ? null : { text: copiedWords(trans), request });
    } catch (reason) {
      setNote({ text: (reason as Error).message });
    }
  };
  React.useEffect(() => {
    if (wanted) {
      const { picked: next = null } = wanted;
      const { differences = [] } = lineOf(next, links) ?? {};
      const isShown = differences.some(each => each.choice === own?.choice);
      pick(next, isShown ? undefined : differences[0]);
    }
  }, [wanted]);
  const play = (): void => {
    if (!isPlaying) {
      pick(null);
      setTab('messages');
      setSince(timeAt(spans, shown ?? 0));
    }
    toggle();
  };

  const groups = React.useMemo(
    () => groupsOf(conversation, own?.choice),
    [conversation, own?.choice]
  );
  const { shownGroups, linked } = React.useMemo(
    () => shownRows(data, groups, { picked, isNear, isLinked }),
    [data, groups, picked, isNear, isLinked]
  );
  const messages = React.useMemo(() => shownMessages(data), [data]);
  const compared = Math.max(
    ...(own?.options ?? []).map(({ at: time }) => Date.parse(time ?? '') || 0),
    0
  );
  const agents = groups.reduce((sum, group) => sum + group.tasks.length, 0);
  const near = tasksNear(picked, links);
  const known = React.useRef(spans);
  known.current = spans;
  // An earlier time stays the same while agents work.
  const clockOf = React.useCallback(
    (time: number) => clock(shownTime(known.current, time).time),
    [spans.map(({ start }) => start).join()]
  );
  const last = messages.filter(message => at !== null && message.at <= at);

  const showEnd = React.useCallback(() => setShown(null), []);

  const page = React.useRef<HTMLDivElement>(null);
  const hasFocus = React.useRef(false);
  React.useEffect(() => {
    // The control with the focus can be gone.
    if (hasFocus.current && document.activeElement === document.body) {
      page.current!.focus({ preventScroll: true });
    }
  });

  return (
    <div
      className="groundwork-talk-page"
      ref={page}
      tabIndex={-1}
      onFocus={() => {
        hasFocus.current = true;
      }}
      onBlur={() => {
        hasFocus.current = false;
      }}
      onClickCapture={event => {
        // The first click of two can change what is below the pointer.
        if (event.detail > 1) {
          event.stopPropagation();
        }
      }}
      onKeyDown={event => {
        const isField = (event.target as HTMLElement).matches('input');
        if (event.key === 'Escape' && picked && !isField) {
          event.preventDefault();
          pick(null);
        }
      }}
    >
      <div className="groundwork-talk-main" {...pauseOnUse(onPause)}>
        <header>
          <div>
            <div className="groundwork-talk-title">
              <h1>{trans.__('The agents over time')}</h1>
              {props.onShowList && (
                <LinkButton onClick={props.onShowList}>
                  <span className="groundwork-with-icon">
                    <agentsIcon.react tag="span" />
                    {trans.__('List of agents')}
                  </span>
                </LinkButton>
              )}
            </div>
            <LinkButton onClick={props.onShowQuestion}>
              {shownCode(data.question)}
            </LinkButton>
          </div>
          <div className="groundwork-note groundwork-talk-counts">
            {counts(data, agents, trans).map((count, i) => (
              <React.Fragment key={i}>
                {i > 0 && ' · '}
                <span>{count}</span>
              </React.Fragment>
            ))}
          </div>
          <div className="groundwork-play">
            {startsAt !== null ? (
              <Countdown
                at={startsAt}
                waiting={
                  tasks.filter(({ state }) => state === 'waiting').length
                }
                onStart={() => void start()}
                onPause={onPause}
                trans={trans}
              />
            ) : (
              <AllAgentsButton
                tasks={tasks}
                silent={[]}
                limit={data.limit}
                asked={props.asked}
                onStop={() => {
                  actions.stopAll();
                  setNote(null);
                }}
                onStart={() => void start()}
                trans={trans}
              />
            )}
            <span>
              {shown === null
                ? clock(total)
                : trans.__('%1 of %2', clock(shown), clock(total))}
            </span>
            <button
              type="button"
              className="jp-mod-styled jp-mod-minimal groundwork-with-icon"
              disabled={total === 0}
              onClick={play}
            >
              {isPlaying ? (
                <pauseIcon.react tag="span" />
              ) : (
                <runIcon.react tag="span" />
              )}
              {isPlaying ? trans.__('Pause') : trans.__('Play')}
            </button>
          </div>
        </header>
        {(choices.length > 1 || linked > 0) && (
          <div className="groundwork-filters">
            {choices.length > 1 && (
              <div>
                <span>{trans.__('Group the agents by:')}</span>
                {choices.map(each => (
                  <Option
                    key={each.choice ?? ''}
                    isPressed={each === own}
                    onClick={() => setChoice(each.choice)}
                  >
                    {shownCode(each.choice ?? trans.__('their choice'))}
                  </Option>
                ))}
              </div>
            )}
            {(near || linked > 0) && (
              <div className="groundwork-show-only">
                <span>{trans.__('Show only:')}</span>
                {linked > 0 && (
                  <Option
                    isPressed={isLinked}
                    title={trans.__(
                      'Agents that used the message of another one, or whose message was used. An agent that works or waits is always shown, because it can still use a message.'
                    )}
                    onClick={() => setLinked(!isLinked)}
                  >
                    <span>
                      {trans.__("Agents that used each other's messages")}
                    </span>{' '}
                    <strong>{trans.__('%1 of %2', linked, agents)}</strong>
                  </Option>
                )}
                {near && (
                  <Option isPressed={isNear} onClick={() => setNear(!isNear)}>
                    {trans._n('This agent', 'These %1 agents', near.size)}
                  </Option>
                )}
              </div>
            )}
          </div>
        )}
        {agents + messages.length === 0 ? (
          <p className="groundwork-note groundwork-talk-empty">
            {trans.__(
              'No agent has started yet. Each agent gets a row here when it starts, and its messages appear on that row.'
            )}
          </p>
        ) : (
          <MessagesGraph
            tasks={tasks}
            halted={data.halted}
            groups={shownGroups}
            links={links}
            unasked={unasked}
            messages={messages}
            spans={spans}
            isLive={isLive}
            at={at}
            now={now}
            compared={compared}
            onTime={setShown}
            since={since}
            picked={picked}
            onPick={pick}
            onStopTask={stop}
            onResume={resume}
            trans={trans}
          />
        )}
        <Legend data={data} messages={messages} trans={trans} />
      </div>
      <MessagesPanel
        {...props}
        data={data}
        picked={picked}
        onPick={pick}
        tab={tab}
        onTab={setTab}
        at={at === null ? null : (last[last.length - 1]?.at ?? 0)}
        since={since}
        onEnd={showEnd}
        isLive={isLive}
        clockOf={clockOf}
        note={note?.text ?? null}
        onNote={setNote}
        onResume={resume}
      />
    </div>
  );
}

/** Groups or filters the agents while it is pressed. */
function Option(props: {
  isPressed: boolean;
  title?: string;
  onClick: () => void;
  children: React.ReactNode;
}): JSX.Element {
  const { isPressed, title, onClick, children } = props;
  return (
    <button
      type="button"
      className="groundwork-task-option"
      aria-pressed={isPressed}
      title={title}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function lineOf(picked: Picked | null, links: ILink[]): ILink | undefined {
  return picked && 'from' in picked
    ? links.find(({ from, to }) => from === picked.from && to === picked.to)
    : undefined;
}

function counts(
  { conversation, halted, tasks }: IMessagesData,
  agents: number,
  trans: TranslationBundle
): string[] {
  const count = (wanted: string): number =>
    tasks.filter(({ state }) => state === wanted).length;
  const working = count('working');
  const stuck = count('stuck');
  const stopped = count('stopped');
  const waiting = count('waiting');
  const isHalted = halted && working === 0 && waiting > 0;
  return [
    trans._n('%1 message', '%1 messages', conversation.messages.length),
    trans._n('%1 agent', '%1 agents', agents),
    ...(working > 0 ? [trans.__('%1 working', working)] : []),
    ...(stuck > 0 ? [trans.__('%1 stuck', stuck)] : []),
    ...(isHalted ? [haltedWords(stopped + waiting, trans)] : []),
    ...(stopped > 0 && !isHalted ? [trans.__('%1 stopped', stopped)] : []),
    ...(waiting > 0 && !isHalted
      ? [trans._n('%1 task waits', '%1 tasks wait', waiting)]
      : [])
  ];
}

function shownMessages({
  conversation,
  links
}: IMessagesData): IShownMessage[] {
  const used = new Set(
    links.filter(({ disagrees }) => !disagrees).map(({ message }) => message)
  );
  return conversation.messages.map(message => {
    const { task = PERSON, at, text } = message;
    return {
      key: `${at}${task}`,
      from: task,
      at: Date.parse(at),
      text,
      isUsed: used.has(message)
    };
  });
}

interface IFilters {
  picked: Picked | null;
  /** Whether the person wants only the agents around the picked one. */
  isNear: boolean;
  /** Whether the person wants only the agents with a line. */
  isLinked: boolean;
}

/** The rows that the person wants to see, and how many agents have a line. */
export function shownRows(
  { tasks, links }: IMessagesData,
  groups: IRowGroup[],
  { picked, isNear, isLinked }: IFilters
): { shownGroups: IShownGroup[]; linked: number } {
  const near = tasksNear(picked, links);
  const withLine = new Set(links.flatMap(({ from, to }: ILink) => [from, to]));
  const linked = groups
    .flatMap(group => group.tasks)
    .filter(name => withLine.has(name)).length;
  const quiet = new Set(
    tasks
      .filter(({ name, state }) => state === 'done' && !withLine.has(name))
      .map(({ name }) => name)
  );
  const isShown = (name: string): boolean =>
    isNear && near
      ? near.has(name)
      : !isLinked || linked === 0 || !quiet.has(name) || !!near?.has(name);
  const shownGroups = groups
    .map(group => ({
      ...group,
      tasks: group.tasks.filter(isShown),
      count: group.tasks.length
    }))
    .filter(group => group.tasks.length > 0);
  return { shownGroups, linked };
}

/** Only what the graph has. */
function Legend(props: {
  data: IMessagesData;
  messages: IShownMessage[];
  trans: TranslationBundle;
}): JSX.Element | null {
  const { data, messages, trans } = props;
  const { links, tasks } = data;
  const has = (kind: ILink['kind'], disagrees: boolean): boolean =>
    links.some(link => link.kind === kind && link.disagrees === disagrees);
  const lines = [
    {
      kind: 'follows',
      isShown: has('follows', false),
      words: trans.__('used the message')
    },
    {
      kind: 'chose differently',
      isShown: has('chose differently', false),
      words: trans.__('used it, but chose differently')
    },
    {
      kind: 'does not fit',
      disagrees: true,
      isShown: has('does not fit', true),
      words: trans.__('says that it does not fit')
    },
    {
      kind: 'chose differently',
      disagrees: true,
      isShown: has('chose differently', true),
      words: trans.__('says that it does not fit, and chose differently')
    }
  ].filter(({ isShown }) => isShown);
  const agents = messages.filter(({ from }) => from !== PERSON);
  const bubbles = [
    { isUsed: true, words: trans.__('message that others used') },
    { isUsed: false, words: trans.__('message that nobody used') }
  ].filter(({ isUsed }) => agents.some(each => each.isUsed === isUsed));
  return lines.length === 0 ? null : (
    <div className="groundwork-legend">
      {bubbles.map(({ isUsed, words }) => (
        <span key={words}>
          <svg
            className="groundwork-bubble"
            data-used={isUsed ? 'true' : undefined}
            viewBox="-9 -8 18 16"
          >
            <path d={BUBBLE} />
          </svg>
          {words}
        </span>
      ))}
      {lines.map(({ kind, disagrees, words }) => (
        <span key={words}>
          <i data-kind={kind} data-disagrees={disagrees ? 'true' : undefined} />
          {words}
        </span>
      ))}
      {(['critical', 'look', 'note'] as const)
        .filter(level => tasks.some(task => levelOf(task) === level))
        .map(level => (
          <span key={level} data-state={level}>
            <StateIcon state={level} />
            {stateWords(trans)[level]}
          </span>
        ))}
      {tasks.some(({ state }) => state === 'stuck') && (
        <span data-state="stuck">
          <StateIcon state="stuck" />
          {trans.__('stuck')}
        </span>
      )}
      <span>{trans.__('A line ends when the agent read the message.')}</span>
    </div>
  );
}
