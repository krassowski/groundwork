import type { TranslationBundle } from '@jupyterlab/translation';
import * as React from 'react';

import type { IAxis } from './axis';
import { axisOf, clock } from './axis';
import { shownCode } from './format';
import type {
  ILink,
  IRowGroup,
  ISpan,
  IWork,
  LinkKind,
  Picked
} from './messages';
import { isFirstRound, kindWithout, shownTime, worksOf } from './messages';
import { isMotionReduced } from './moves';
import type { IStopControlsProps } from './stopControls';
import { StopButton } from './stopControls';
import { whyStuck } from './stuck';
import type { ITask } from './tasks';
import { isHalted } from './tasks';
import type { TileState } from './tasksView';
import { lettersToTell, StateIcon, stateWords, tileState } from './tasksView';
import { linkSentence, namesText } from './usedMessages';

/** The row of the person. No task has an empty name. */
export const PERSON = '';

/** In pixels. */
const AXIS_HEIGHT = 30;
const TITLE_HEIGHT = 34;
const TITLE_LINE = 17;
const LETTER = 7.2;
const MAX_ROW = 33;
const MIN_ROW = 25;
const MIN_ROW_OF_MANY = 20;
const MIN_WIDTH = 440;
const RIGHT = 40;

/** More rows are lower, and they do not move, because hundreds of elements that move are slow. */
const MAX_MOVING_ROWS = 60;

/** The outline of a message in the graph. */
export const BUBBLE =
  'M-6-6h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-6l-4 4v-4h-2a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z';

/** A message with its place in the graph. */
export interface IShownMessage {
  key: string;
  /** `PERSON` for a message of the person. */
  from: string;
  /** In milliseconds. */
  at: number;
  text: string;
  isUsed: boolean;
}

/** The rows of a group that the graph shows. */
export interface IShownGroup extends IRowGroup {
  /** How many tasks the group has, with the ones that are not shown. */
  count: number;
}

type StopProps = Omit<IStopControlsProps, 'task' | 'isUnasked'>;

export interface IMessagesGraphProps extends StopProps {
  tasks: ITask[];
  /** Whether the person stopped all agents of the question. */
  halted: boolean;
  groups: IShownGroup[];
  links: ILink[];
  /** The tasks that wait for another agent, although no agent has a request for them. */
  unasked: string[];
  messages: IShownMessage[];
  spans: ISpan[];
  isLive: boolean;
  /** In milliseconds. Null at the end, which goes on while agents work. */
  at: number | null;
  now: number;
  /** When an agent compared the findings. Before that, no line is orange. */
  compared: number;
  /** Without the pauses, or null for the end. */
  onTime: (shown: number | null) => void;
  /** What appears later than this comes with a movement. */
  since: number;
  picked: Picked | null;
  onPick: (picked: Picked | null) => void;
}

interface IRows {
  /** The middle of each row, by the name of the task. */
  places: Map<string, number>;
  /** `shown` is the number of its rows. */
  titles: (Omit<IShownGroup, 'tasks'> & { top: number; shown: number })[];
  /** The height of a row. */
  tall: number;
  height: number;
}

export function rowsOf(
  groups: IShownGroup[],
  hasPerson: boolean,
  /** The height that all rows can have. */
  room: number,
  width = Infinity
): IRows {
  const hasTitles = groups.some(({ title }) => title !== null);
  /** The page shows at most two lines of a title. */
  const heightOf = ({ title }: Pick<IShownGroup, 'title'>): number =>
    ((title ?? '').length + 12) * LETTER > width
      ? TITLE_HEIGHT + TITLE_LINE
      : TITLE_HEIGHT;
  const rows = groups.reduce((sum, { tasks }) => sum + tasks.length, 0);
  const least = rows > MAX_MOVING_ROWS ? MIN_ROW_OF_MANY : MIN_ROW;
  const above = groups.reduce((sum, group) => sum + heightOf(group), 0);
  const left = room - (hasTitles ? above : 0) - 8;
  const free = Math.floor(left / (rows + (hasPerson ? 1 : 0)));
  const tall = Math.max(least, Math.min(free, MAX_ROW));
  const places = new Map<string, number>();
  const titles: IRows['titles'] = [];
  let top = 0;
  const add = (name: string): void => {
    places.set(name, top + tall / 2);
    top += tall;
  };
  if (hasPerson) {
    add(PERSON);
  }
  for (const { tasks, ...group } of groups) {
    if (hasTitles) {
      titles.push({ ...group, top: top + 8, shown: tasks.length });
      top += heightOf(group);
    }
    tasks.forEach(add);
  }
  return { places, titles, tall, height: top + 8 };
}

/** The width of the names, with a mark before each one and a button after it. */
function widthOf(names: string[], available: number): number {
  const widthFor = (letters: number): number =>
    Math.ceil(104 + LETTER * letters);
  const whole = widthFor(Math.max(0, ...names.map(name => name.length)));
  const needed = Math.min(widthFor(lettersToTell(names)), available / 3);
  return Math.max(154, Math.min(whole, Math.max(244, needed)));
}

/** The size of an element, without its scroll bars. A hidden element keeps its last size. */
export function useSize(
  host: React.RefObject<HTMLElement>
): [width: number, height: number] {
  const [size, setSize] = React.useState<[number, number]>([0, 0]);
  React.useLayoutEffect(() => {
    const node = host.current!;
    const measure = (): void =>
      setSize(known => {
        const { clientWidth: width, clientHeight: height } = node;
        const isSame = known[0] === width && known[1] === height;
        return isSame || width === 0 ? known : [width, height];
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return size;
}

function tickText(
  shown: number,
  step: number,
  trans: TranslationBundle
): string {
  const minutes = shown / 60_000;
  return step >= 3_600_000
    ? trans.__('%1 h', minutes / 60)
    : step >= 60_000
      ? trans.__('%1 min', minutes)
      : clock(shown);
}

function pauseText(length: number, trans: TranslationBundle): string {
  const minutes = Math.round(length / 60_000);
  const hours = Math.round(minutes / 60);
  return minutes < 90
    ? trans.__('%1 min', minutes)
    : hours < 36
      ? trans.__('%1 h', hours)
      : trans._n('%1 day', '%1 days', Math.round(hours / 24));
}

/** What the row of a task shows now. */
export function stateNow(task: ITask, halted: boolean): TileState {
  return isHalted(task, halted) ? 'stopped' : tileState(task);
}

/** What the row of a task shows at a time, or at the end (null). */
function stateAt(
  task: ITask,
  works: IWork[],
  at: number | null,
  halted: boolean
): TileState {
  if (at === null) {
    return stateNow(task, halted);
  }
  const begun = works.filter(({ start }) => start <= at);
  const last = begun[begun.length - 1];
  if (!last) {
    return 'waiting';
  }
  return (last.end ?? Infinity) > at
    ? 'working'
    : begun.length === works.length
      ? stateNow(task, halted)
      : 'done';
}

interface IRowProps extends IStopControlsProps {
  task: ITask;
  works: IWork[];
  axis: IAxis;
  /** The time until which the page shows the work of the agent. */
  until: number;
  state: TileState;
  /** What a screen reader says. */
  label: string;
  top: number;
  tall: number;
  width: number;
  /** Whether the page shows the end of the time. */
  isNow: boolean;
  isPicked: boolean;
  isFaded: boolean;
  isFocusable: boolean;
  onPick: IMessagesGraphProps['onPick'];
  onFocus: (name: string) => void;
}

const Row = React.memo(function Row(props: IRowProps): JSX.Element {
  const { task, works, axis, until, state, label } = props;
  const { top, tall, width, isPicked, isFaded, onPick, trans } = props;
  const { name } = task;
  const bars = works
    .filter(({ start }) => start <= until)
    .map(({ start, end }) => ({
      left: axis.placeOf(start),
      right: axis.placeOf(Math.min(end ?? until, until)),
      isOpen: end === null || end > until
    }));
  const isStopped = props.isNow && state === 'stopped';
  const waits = props.isNow && task.state === 'waiting' && task.wanted;
  return (
    <div
      className="groundwork-row groundwork-task-row"
      data-state={state}
      data-picked={isPicked ? 'true' : undefined}
      data-faded={isFaded ? 'true' : undefined}
      style={{ height: tall, transform: `translateY(${top}px)` }}
      onClick={event => {
        // A click beside the rows shows all of them again.
        event.stopPropagation();
        onPick(isPicked ? null : { task: name });
      }}
    >
      <div className="groundwork-row-head" style={{ width }}>
        <button
          type="button"
          className="groundwork-row-name"
          data-task={name}
          tabIndex={props.isFocusable ? 0 : -1}
          aria-pressed={isPicked}
          aria-label={label}
          title={`${name}: ${
            task.finding ??
            (state === 'stuck'
              ? whyStuck(task, trans)
              : stateWords(trans)[state])
          }`}
          onFocus={() => props.onFocus(name)}
        >
          <StateIcon state={state} />
          <span>{shownCode(name)}</span>
        </button>
        {props.isNow && <StopButton {...props} />}
      </div>
      {bars.map(({ left, right, isOpen }, i) => (
        <span
          key={i}
          className="groundwork-bar"
          data-end={
            isOpen
              ? 'open'
              : isStopped && i === bars.length - 1
                ? 'stopped'
                : 'done'
          }
          style={{ left, width: right - left }}
        />
      ))}
      {waits && (
        <span
          className="groundwork-bar"
          data-end="waits"
          data-asked={props.isUnasked ? undefined : 'true'}
          title={trans.__('waiting for an agent')}
          style={{ left: axis.placeOf(Infinity) + 8, width: 20 }}
        />
      )}
    </div>
  );
});

type Place = [x: number, y: number];

/** From a message to the agent that used it. */
interface IPlacedLine {
  link: ILink;
  kind: LinkKind;
  from: Place;
  to: Place;
}

interface ILinePathProps extends IPlacedLine {
  isPicked?: boolean;
  isFaded?: boolean;
  /** Whether the line is on top of the others for the pointer. */
  isNear?: boolean;
  onPick: IMessagesGraphProps['onPick'];
  trans: TranslationBundle;
}

/** The four points of the curve of a line. */
function curveOf({ from, to }: IPlacedLine): Place[] {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const isDown = y2 > y1;
  const start = y1 + (isDown ? 6 : -6);
  const end = y2 + (isDown ? -3 : 3);
  const middle = (start + end) / 2;
  return [
    [x1, start],
    [x1, middle],
    [x2, middle],
    [x2, end]
  ];
}

/** Places along a curve, as the weights of its four points. */
const PLACES = Array.from({ length: 201 }, (_, i) => {
  const t = i / 200;
  const rest = 1 - t;
  return [rest ** 3, 3 * t * rest ** 2, 3 * t ** 2 * rest, t ** 3];
});

/** In pixels. */
function distanceTo([x, y]: Place, line: IPlacedLine): number {
  const curve = curveOf(line);
  const at = (weights: number[], axis: 0 | 1): number =>
    weights.reduce((sum, weight, i) => sum + weight * curve[i][axis], 0);
  return Math.min(
    ...PLACES.map(each => Math.hypot(at(each, 0) - x, at(each, 1) - y))
  );
}

/** The numbers of a place are equal in a new array. */
function isSameLine(before: ILinePathProps, after: ILinePathProps): boolean {
  const places = ({ from, to }: ILinePathProps): string =>
    [...from, ...to].join();
  return (
    before.link === after.link &&
    before.kind === after.kind &&
    before.isPicked === after.isPicked &&
    before.isFaded === after.isFaded &&
    places(before) === places(after)
  );
}

const Line = React.memo(function Line(props: ILinePathProps): JSX.Element {
  const { link, kind, isPicked, isFaded, isNear, onPick, trans } = props;
  const [start, ...others] = curveOf(props).map(place => place.join(' '));
  const path = `M${start}C${others.join(' ')}`;
  const [x2, end] = curveOf(props)[3];
  return (
    <g
      className="groundwork-line"
      data-kind={kind}
      data-disagrees={link.disagrees ? 'true' : undefined}
      data-earlier={link.isEarlier ? 'true' : undefined}
      data-picked={isPicked ? 'true' : undefined}
      data-faded={isFaded ? 'true' : undefined}
      data-near={isNear ? 'true' : undefined}
      onClick={event => {
        event.stopPropagation();
        onPick({ from: link.from, to: link.to });
      }}
    >
      <title>{linkSentence(link, trans)}</title>
      <path className="groundwork-line-area" d={path} />
      <path pathLength={link.disagrees ? undefined : 1} d={path} />
      <circle cx={x2} cy={end} r={3.2} />
      {isPicked && !isMotionReduced() && (
        <circle className="groundwork-line-dot" r={4}>
          <animateMotion dur="1.4s" repeatCount="indefinite" path={path} />
        </circle>
      )}
    </g>
  );
}, isSameLine);

interface ILinesProps {
  lines: IPlacedLine[];
  width: number;
  height: number;
  picked: Picked | null;
  onPick: IMessagesGraphProps['onPick'];
  trans: TranslationBundle;
}

function Lines(props: ILinesProps): JSX.Element {
  const { lines, width, height, picked, onPick, trans } = props;
  const [near, setNear] = React.useState<ILink | null>(null);
  const top = lines.find(({ link }) => isLinkPicked(near, link));
  return (
    <svg
      className="groundwork-lines"
      width={width}
      height={height}
      aria-hidden="true"
      onMouseMove={({ clientX, clientY, currentTarget }) => {
        // Lines can run side by side, and each has a wide area for the pointer.
        const box = currentTarget.getBoundingClientRect();
        const pointer: Place = [clientX - box.left, clientY - box.top];
        const distances = lines.map(line => distanceTo(pointer, line));
        setNear(lines[distances.indexOf(Math.min(...distances))].link);
      }}
      onMouseLeave={() => setNear(null)}
    >
      {lines.map(line => (
        <Line
          {...line}
          key={`${line.link.from}\n${line.link.to}`}
          isPicked={isLinkPicked(picked, line.link)}
          isFaded={picked !== null && !isLinkPicked(picked, line.link)}
          onPick={onPick}
          trans={trans}
        />
      ))}
      {top && <Line {...top} isNear onPick={onPick} trans={trans} />}
    </svg>
  );
}

interface IBubbleProps {
  message: IShownMessage;
  x: number;
  y: number;
  isNew: boolean;
  isFaded: boolean;
  onPick: IMessagesGraphProps['onPick'];
}

const Bubble = React.memo(function Bubble(props: IBubbleProps): JSX.Element {
  const { message, x, y, isNew, isFaded, onPick } = props;
  return (
    <svg
      className="groundwork-bubble"
      data-used={message.isUsed ? 'true' : undefined}
      data-own={message.from === PERSON ? 'true' : undefined}
      data-new={isNew ? 'true' : undefined}
      data-faded={isFaded ? 'true' : undefined}
      viewBox="-9 -8 18 16"
      style={{ transform: `translate(${x - 9}px, ${y - 8}px)` }}
      onClick={event => {
        event.stopPropagation();
        onPick({ task: message.from });
      }}
    >
      <title>{shownCode(message.text)}</title>
      <path d={BUBBLE} />
    </svg>
  );
});

function isPicked(picked: Picked | null, name: string): boolean {
  return picked !== null && 'task' in picked && picked.task === name;
}

function isOther({ kind }: ILink): boolean {
  return kind === 'chose differently';
}

function isLinkPicked(picked: Picked | null, { from, to }: ILink): boolean {
  return (
    picked !== null &&
    ('task' in picked
      ? picked.task === from || picked.task === to
      : picked.from === from && picked.to === to)
  );
}

/** The tasks that belong to what the person looks at. Null when all do. */
export function tasksNear(
  picked: Picked | null,
  links: ILink[]
): Set<string> | null {
  if (!picked || ('task' in picked && picked.task === PERSON)) {
    return null;
  }
  return new Set(
    'task' in picked
      ? [
          picked.task,
          ...links
            .filter(link => isLinkPicked(picked, link))
            .flatMap(({ from, to }) => [from, to])
        ]
      : [picked.from, picked.to]
  );
}

function rowLabel(
  task: ITask,
  state: TileState,
  title: string | null,
  links: ILink[],
  trans: TranslationBundle
): string {
  const { name } = task;
  const used = links.filter(
    ({ to, kind }) => to === name && kind === 'follows'
  );
  const others = links.filter(
    ({ to, kind }) => to === name && kind !== 'follows'
  );
  const users = links.filter(
    ({ from, disagrees }) => from === name && !disagrees
  );
  return [
    `${name}: ${stateWords(trans)[state]}`,
    ...(title === null ? [] : [title]),
    ...(used.length > 0
      ? [
          trans._n(
            'Used the message of %2',
            'Used the messages of %2',
            used.length,
            namesText(
              used.map(({ from }) => from),
              trans
            )
          )
        ]
      : []),
    ...others.map(link => linkSentence(link, trans)),
    ...(users.length > 0
      ? [
          trans.__(
            'Its message was used by %1',
            namesText(
              users.map(({ to }) => to),
              trans
            )
          )
        ]
      : [])
  ]
    .map(sentence => `${sentence}.`)
    .join(' ');
}

/** Each agent has a row, and a line goes from a message to the agent that used it. */
export function MessagesGraph(props: IMessagesGraphProps): JSX.Element {
  const { tasks, halted, groups, links, messages, spans, isLive } = props;
  const { at, now, compared, since, picked, onPick, trans } = props;
  const host = React.useRef<HTMLDivElement>(null);
  const body = React.useRef<HTMLDivElement>(null);
  const [available, room] = useSize(host);
  const [focused, setFocused] = React.useState<string | null>(null);
  const isAtEnd = React.useRef(true);

  const width = Math.max(MIN_WIDTH, available);
  const left = React.useMemo(
    () =>
      widthOf(
        tasks.map(({ name }) => name),
        width
      ),
    [tasks, width]
  );
  const axis = React.useMemo(
    () => axisOf(spans, left, width - left - RIGHT, isLive),
    [spans, left, width, isLive]
  );
  const hasPerson = messages.some(({ from }) => from === PERSON);
  const { places, titles, tall, height } = React.useMemo(
    () => rowsOf(groups, hasPerson, room - AXIS_HEIGHT, width),
    [groups, hasPerson, room, width]
  );
  const works = React.useMemo(
    () => new Map(tasks.map(task => [task.name, worksOf(task)])),
    [tasks]
  );
  const labels = React.useMemo(() => {
    const options = new Map(
      groups.flatMap(({ title, tasks: names }) =>
        names.map(name => [name, title])
      )
    );
    return new Map(
      tasks.map(task => [
        task.name,
        rowLabel(
          task,
          stateNow(task, halted),
          options.get(task.name) ?? null,
          links,
          trans
        )
      ])
    );
  }, [tasks, halted, groups, links]);
  const near = tasksNear(picked, links);
  const isFar = (name: string): boolean => near !== null && !near.has(name);
  const isShown = (time: number | null): boolean =>
    at === null || (time ?? 0) <= at;
  const names = [...places.keys()];
  const first = focused !== null && places.has(focused) ? focused : names[0];

  React.useEffect(() => {
    const wanted = !picked
      ? []
      : 'task' in picked
        ? [picked.task]
        : [picked.from, picked.to];
    for (const name of wanted) {
      rowOf(body.current!, name)?.scrollIntoView({ block: 'nearest' });
    }
  }, [picked]);

  React.useLayoutEffect(() => {
    // The agents that started last are at the end.
    const isStarting = isLive && isFirstRound(tasks);
    if (isStarting && at === null && isAtEnd.current) {
      host.current!.scrollTop = host.current!.scrollHeight;
    }
  }, [height]);

  const goTo = (event: React.KeyboardEvent): void => {
    const place = names.indexOf(
      (event.target as HTMLElement).dataset.task ?? '-'
    );
    const next = {
      ArrowDown: place + 1,
      ArrowUp: place - 1,
      Home: 0,
      End: names.length - 1
    }[event.key];
    if (place !== -1 && next !== undefined && names[next] !== undefined) {
      event.preventDefault();
      rowOf(body.current!, names[next])?.focus();
    }
  };

  /** Lines start at the right end of the time while agents work. */
  const nowPlace = axis.placeOf(at ?? (isLive ? now : Infinity));
  const layout = `${width} ${groups.map(each => each.tasks.join()).join('|')}`;
  const isCompared = at === null || at >= compared;
  const lines = links
    .filter(
      ({ from, to, said, read }) =>
        places.has(from) && places.has(to) && isShown(said ?? read)
    )
    .sort((a, b) => Number(isOther(a)) - Number(isOther(b)))
    .map((link): IPlacedLine => {
      const sent = Date.parse(link.message.at);
      return {
        link,
        kind: isOther(link) && !isCompared ? kindWithout(link) : link.kind,
        from: [axis.placeOf(sent), places.get(link.from)!],
        to: [axis.placeOf(link.read ?? sent), places.get(link.to)!]
      };
    });
  return (
    <div
      className="groundwork-graph"
      data-many={places.size > MAX_MOVING_ROWS ? 'true' : undefined}
      ref={host}
      role="group"
      aria-label={trans.__('The messages of the agents over time')}
      onScroll={({ currentTarget }) => {
        const { scrollHeight, scrollTop, clientHeight } = currentTarget;
        isAtEnd.current = scrollHeight - scrollTop - clientHeight < tall;
      }}
    >
      <TimeAxis {...props} axis={axis} width={width} place={nowPlace} />
      <div
        className="groundwork-graph-body"
        ref={body}
        style={{ width, height }}
        onClick={() => onPick(null)}
        onKeyDown={goTo}
      >
        {axis.ticks.map(({ place, shown }) => (
          <span
            key={shown}
            className="groundwork-graph-tick"
            style={{ left: place }}
          />
        ))}
        {axis.pauses.map(({ place, width: gap }) => (
          <span
            key={place}
            className="groundwork-graph-pause"
            style={{ left: place, width: gap }}
          />
        ))}
        {hasPerson && (
          <div
            className="groundwork-row"
            data-picked={isPicked(picked, PERSON) ? 'true' : undefined}
            style={{ height: tall }}
            onClick={event => {
              event.stopPropagation();
              onPick(isPicked(picked, PERSON) ? null : { task: PERSON });
            }}
          >
            <button
              type="button"
              className="groundwork-row-name"
              data-task={PERSON}
              style={{ width: left - 8 }}
              tabIndex={first === PERSON ? 0 : -1}
              aria-pressed={isPicked(picked, PERSON)}
              onFocus={() => setFocused(PERSON)}
            >
              <span />
              <span>{trans.__('You')}</span>
            </button>
          </div>
        )}
        {tasks
          .filter(({ name }) => places.has(name))
          .map(task => {
            const { name } = task;
            const own = works.get(name)!;
            const last = own[own.length - 1];
            const isOpen = last && last.end === null;
            return (
              <Row
                key={name}
                {...stopProps(props)}
                task={task}
                works={own}
                axis={axis}
                until={
                  at === null
                    ? isOpen
                      ? now
                      : Infinity
                    : last && last.end !== null && last.end <= at
                      ? Infinity
                      : at
                }
                state={stateAt(task, own, at, halted)}
                label={labels.get(name)!}
                top={places.get(name)! - tall / 2}
                tall={tall}
                isUnasked={props.unasked.includes(name)}
                width={left - 8}
                isNow={at === null}
                isPicked={isPicked(picked, name)}
                isFaded={isFar(name)}
                isFocusable={first === name}
                onPick={onPick}
                onFocus={setFocused}
              />
            );
          })}
        <Lines
          key={layout}
          lines={lines}
          width={width}
          height={height}
          picked={picked}
          onPick={onPick}
          trans={trans}
        />
        {messages
          .filter(message => places.has(message.from) && isShown(message.at))
          .map(message => (
            <Bubble
              key={message.key}
              message={message}
              x={axis.placeOf(message.at)}
              y={places.get(message.from)!}
              isNew={message.at > since}
              isFaded={isFar(message.from)}
              onPick={onPick}
            />
          ))}
        {titles.map(({ title, count, shown, isNew, top }) => (
          <div
            key={`${title ?? ''}${isNew}`}
            className="groundwork-graph-title"
            style={{ transform: `translateY(${top}px)` }}
          >
            <strong title={title === null ? undefined : shownCode(title)}>
              {title !== null
                ? shownCode(title)
                : isNew
                  ? trans.__('Not compared yet')
                  : trans.__('None of these')}
            </strong>
            <span>
              {shown < count ? trans.__('%1, %2 shown', count, shown) : count}
            </span>
          </div>
        ))}
        {(at !== null || isLive) && (
          <span
            className="groundwork-now"
            style={{ transform: `translateX(${nowPlace}px)` }}
          />
        )}
      </div>
    </div>
  );
}

function stopProps(props: IMessagesGraphProps): StopProps {
  const { onStopTask, onResume, trans } = props;
  return { onStopTask, onResume, trans };
}

function rowOf(body: HTMLElement, name: string): HTMLElement | undefined {
  return [...body.querySelectorAll<HTMLElement>('.groundwork-row-name')].find(
    each => each.dataset.task === name
  );
}

/** The person drags the time here, or moves it with the arrow keys. */
function TimeAxis(
  props: IMessagesGraphProps & { axis: IAxis; width: number; place: number }
): JSX.Element {
  const { axis, width, place, spans, at, messages, tasks, trans } = props;
  const { onTime } = props;
  const total = shownTime(spans, Infinity).time;
  const shown = at === null ? total : shownTime(spans, at).time;
  const setTime = (time: number): void =>
    onTime(time >= total ? null : Math.max(0, time));
  const drag = (event: React.PointerEvent<HTMLElement>): void => {
    const { left } = event.currentTarget.getBoundingClientRect();
    setTime(axis.shownAt(event.clientX - left));
  };
  /** The times when something new appears. */
  const steps = (): number[] =>
    [
      ...messages.map(message => message.at),
      ...tasks.flatMap(worksOf).flatMap(({ end }) => end ?? [])
    ]
      .map(time => shownTime(spans, time).time)
      .sort((a, b) => a - b);
  const onKey = (event: React.KeyboardEvent): void => {
    const next = {
      ArrowRight: () => steps().find(time => time > shown) ?? total,
      ArrowLeft: () =>
        steps()
          .reverse()
          .find(time => time < shown) ?? 0,
      PageUp: () => shown + total / 10,
      PageDown: () => shown - total / 10,
      Home: () => 0,
      End: () => total
    }[event.key];
    if (next) {
      event.preventDefault();
      setTime(next());
    }
  };
  return (
    <div
      className="groundwork-axis"
      style={{ width }}
      onPointerDown={event => {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag(event);
      }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          drag(event);
        }
      }}
    >
      {axis.ticks.map(tick => (
        <span
          key={tick.shown}
          className="groundwork-axis-tick"
          style={{ left: tick.place }}
        >
          {tick.hasLabel && tickText(tick.shown, axis.step, trans)}
        </span>
      ))}
      {axis.pauses.map(pause => (
        <span
          key={pause.place}
          className="groundwork-axis-pause"
          style={{ left: pause.place, width: pause.width }}
          title={trans.__(
            'No agent gave a sign for %1.',
            pauseText(pause.length, trans)
          )}
        >
          {pause.hasLabel && (
            <span>{trans.__('%1 later', pauseText(pause.length, trans))}</span>
          )}
        </span>
      ))}
      <div
        className="groundwork-axis-time"
        style={{ left: place }}
        role="slider"
        tabIndex={0}
        aria-label={trans.__('The time that the page shows')}
        aria-valuemin={0}
        aria-valuemax={Math.round(total / 1000)}
        aria-valuenow={Math.round(shown / 1000)}
        aria-valuetext={trans.__('%1 of %2', clock(shown), clock(total))}
        title={trans.__('Drag it, or use the arrow keys')}
        onKeyDown={onKey}
      />
    </div>
  );
}
