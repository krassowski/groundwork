/** Who used which message of the agents of a question. The notebook has all that this needs. */

import type {
  IBothRight,
  IMessage,
  INamedTasks,
  ITasksOption,
  ITaskState,
  IWorkTime
} from './format';

/** What the notebook has about the messages of one question. */
export interface IConversation {
  tasks: (ITaskState & { name: string })[];
  /** The oldest one first. */
  messages: IMessage[];
  /** Empty until an agent has compared what the others chose. */
  options: ITasksOption[];
  bothRight: IBothRight[];
}

export type LinkKind = 'follows' | 'does not fit' | 'chose differently';

/** The options of two tasks for one choice. */
export interface IDifference {
  choice?: string;
  from: string;
  to: string;
}

/** An agent that names the task of a message that it has read. */
export interface ILink {
  /** The task that the message comes from. */
  from: string;
  /** The task whose agent read the message. */
  to: string;
  kind: LinkKind;
  /** Whether the agent says that the message does not fit its task. */
  disagrees: boolean;
  message: IMessage;
  /** In milliseconds. Null when the notebook does not have the time. */
  read: number | null;
  /** What the agent wrote about the other task. */
  words: string;
  /** When it wrote that, like `read`. */
  said: number | null;
  /** Whether the words are its finding rather than a message. */
  isFinding: boolean;
  /** Whether they are of an agent that had the task before the finding. */
  isEarlier: boolean;
  differences: IDifference[];
  /** Whether the person finds the choices of both right. */
  isSettled: boolean;
}

/** What a line shows without the choices of the two agents. */
export function kindWithout({ disagrees }: Pick<ILink, 'disagrees'>): LinkKind {
  return disagrees ? 'does not fit' : 'follows';
}

/** The link as a line shows it while the options of this choice group the rows. */
export function linkIn(link: ILink, choice?: string): ILink {
  const isOther = link.differences.some(each => each.choice === choice);
  return link.kind === 'chose differently' && !isOther
    ? { ...link, kind: kindWithout(link) }
    : link;
}

/** What the person looks at: one task, or the link between two. */
export type Picked = { task: string } | Pick<ILink, 'from' | 'to'>;

/** In milliseconds. */
export interface ISpan {
  start: number;
  end: number;
}

/** The time of one agent on a task. */
export interface IWork {
  start: number;
  /** Null while the agent works. */
  end: number | null;
}

export interface IRowGroup {
  /** The option that these tasks have. Null for tasks without one. */
  title: string | null;
  tasks: string[];
  /** Whether no agent has compared their findings with the others yet. */
  isNew: boolean;
}

/** The axis leaves out a longer time in which no agent works. */
const PAUSE = 60_000;

/** The axis leaves out a longer time in which agents that have a task give no sign, such as a night. */
const SILENCE = 2 * 60 * 60_000;

const LETTER = '[\\p{L}\\p{N}_]';

function timeOf(text: string | undefined): number | null {
  const time = Date.parse(text ?? '');
  return Number.isNaN(time) ? null : time;
}

function timesOf(texts: (string | undefined)[]): number[] {
  return texts.map(timeOf).filter((time): time is number => time !== null);
}

function lastOf<T>(items: T[]): T | undefined {
  return items[items.length - 1];
}

/** How many of the sorted times are earlier. */
function countBefore(times: number[], limit: number): number {
  let [low, high] = [0, times.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle] < limit) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/** Matches whole words, so `class 1` is not in `class 10`. */
function patternOf(names: string[]): string {
  const words = [...names]
    .sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'));
  return `(?<!${LETTER})(?:${words.join('|')})(?!${LETTER})`;
}

/** Every second piece is a name. */
export function splitAtNames(text: string, names: string[]): string[] {
  return names.length === 0
    ? [text]
    : text.split(new RegExp(`(${patternOf(names)})`, 'u'));
}

/** The sentence with the name of a task, or the whole text without the name. */
export function sentenceAbout(text: string, name: string): string {
  const pattern = new RegExp(patternOf([name]), 'u');
  const sentences = text.split(/(?<=[.!?;])\s+/);
  return sentences.find(each => pattern.test(each)) ?? text;
}

/** The agents that had the task, the last one at the end. */
function agentsOf(task: ITaskState): IWorkTime[] {
  const { earlier = [], state, started, at, stopped, read_at } = task;
  const ended = state === 'working' ? undefined : (at ?? stopped);
  return state === 'waiting'
    ? earlier
    : [...earlier, { started, ended, read_at }];
}

export function worksOf(task: ITaskState): IWork[] {
  return agentsOf(task).flatMap(({ started, ended }) => {
    const start = timeOf(started);
    return start === null ? [] : [{ start, end: timeOf(ended) }];
  });
}

/** While a task is done again, the notebook keeps its earlier finding. */
function lastFinding(task: ITaskState): ITaskState | undefined {
  return task.state === 'done' ? task : task.last;
}

/** What an agent wrote, in a message or as its finding. */
interface IStatement extends INamedTasks {
  words: string;
  said: number | null;
  isFinding: boolean;
}

function statementsOf(task: ITaskState, own: IMessage[]): IStatement[] {
  const messages = own.map(({ text, at, ...named }) => ({
    ...named,
    words: text,
    said: timeOf(at),
    isFinding: false
  }));
  const last = lastFinding(task);
  // The person can have replaced the words of the agent.
  const words = last?.decision === 'corrected' ? last.before : last?.finding;
  if (!last || words === undefined) {
    return messages;
  }
  const { follows, disagrees_with, at } = last;
  const finding = { words, said: timeOf(at), follows, disagrees_with };
  return [...messages, { ...finding, isFinding: true }];
}

interface INamed {
  name: string;
  disagrees: boolean;
}

function namedIn({ follows = [], disagrees_with = [] }: INamedTasks): INamed[] {
  return [...new Set([...disagrees_with, ...follows])].map(name => ({
    name,
    disagrees: disagrees_with.includes(name)
  }));
}

interface IRead {
  message: IMessage;
  read: number | null;
}

/** The messages of one task, the oldest one first. */
interface ISent {
  messages: IMessage[];
  /** When each one was written, in milliseconds. */
  times: number[];
}

/** By the names of the tasks. */
function sentBy({ tasks, messages }: IConversation): Map<string, ISent> {
  const sent = new Map<string, ISent>(
    tasks.map(({ name }) => [name, { messages: [], times: [] }])
  );
  for (const message of messages) {
    const own = sent.get(message.task ?? '');
    own?.messages.push(message);
    own?.times.push(timeOf(message.at)!);
  }
  return sent;
}

/** When one agent read messages, in milliseconds. */
interface IReads {
  started: number;
  /** When it got messages. */
  times: number[];
}

/** A notebook can have thousands of messages, so this reads their times once. */
function readsOf(task: ITaskState): IReads[] {
  return agentsOf(task).map(({ read_at = [], started }) => ({
    started: timeOf(started) ?? 0,
    times: timesOf(read_at).sort((x, y) => x - y)
  }));
}

/** Undefined for an agent that has not read the message. */
function readTime({ times }: IReads, written: number): number | undefined {
  return times[countBefore(times, written)];
}

/** The last message that the agent had read before it said something, or null. */
function lastRead(
  agents: IReads[],
  { messages, times }: ISent,
  said: number | null
): IRead | null {
  const limit = said ?? Infinity;
  const agent =
    lastOf(agents.filter(({ started }) => started <= limit)) ?? agents[0];
  if (!agent) {
    return null;
  }
  const last: number | undefined =
    agent.times[countBefore(agent.times, limit) - 1];
  const count = countBefore(times, Math.min(limit, (last ?? -Infinity) + 1));
  return count === 0
    ? null
    : {
        message: messages[count - 1],
        read: readTime(agent, times[count - 1])!
      };
}

/** Finds the tasks of which an agent has read a message. */
export function readerFinder(
  conversation: IConversation
): (message: IMessage) => string[] {
  const readers = conversation.tasks.map(task => ({
    name: task.name,
    agents: readsOf(task)
  }));
  return ({ at, task: sender, to }) =>
    readers
      .filter(({ name }) => name !== sender && (to?.includes(name) ?? true))
      .filter(({ agents }) =>
        agents.some(agent => readTime(agent, timeOf(at)!) !== undefined)
      )
      .map(({ name }) => name);
}

/** Only the choices for which both tasks have an option, and not the same one. */
function differencesOf(
  options: ITasksOption[],
  from: string,
  to: string
): IDifference[] {
  return options
    .filter(({ tasks }) => tasks.includes(from))
    .flatMap(({ choice, text }) => {
      const other = options.find(
        each => each.choice === choice && each.tasks.includes(to)
      );
      return other && other.text !== text
        ? [
            {
              ...(choice === undefined ? {} : { choice }),
              from: text,
              to: other.text
            }
          ]
        : [];
    });
}

/** At most one for each two tasks, in the order of the tasks. */
export function linksOf(conversation: IConversation): ILink[] {
  const { tasks, options, bothRight } = conversation;
  const sent = sentBy(conversation);
  const findingTimes = new Map(tasks.map(({ name, at }) => [name, timeOf(at)]));
  /** A new finding can have another choice. */
  const isSettled = (...pair: string[]): boolean =>
    bothRight.some(
      ({ tasks: both, at }) =>
        pair.every(name => both.includes(name)) &&
        pair.every(name => (findingTimes.get(name) ?? 0) <= timeOf(at)!)
    );
  return tasks.flatMap(task => {
    const own = sent.get(task.name)!;
    const agents = readsOf(task);
    const begin = timeOf((lastFinding(task) ?? task).started) ?? 0;
    const said = new Map<string, (IStatement & INamed & IRead)[]>();
    for (const statement of statementsOf(task, own.messages)) {
      for (const named of namedIn(statement)) {
        const { name } = named;
        const theirs = sent.get(name);
        if (!theirs || theirs.messages.length === 0) {
          continue;
        }
        // The clocks of two pages can differ.
        const read = lastRead(agents, theirs, statement.said) ?? {
          message: lastOf(theirs.messages)!,
          read: statement.said
        };
        const known = said.get(name) ?? [];
        known.push({ ...statement, ...named, ...read });
        said.set(name, known);
      }
    }
    return [...said].map(([from, all]): ILink => {
      const isEarlier = (each: IStatement): boolean =>
        (each.said ?? Infinity) < begin;
      const now = all.filter(each => !isEarlier(each));
      const about = now.length > 0 ? now : all;
      const { disagrees } = lastOf(about)!;
      const first = about.find(each => each.disagrees === disagrees)!;
      const differences = differencesOf(options, from, task.name);
      const isRight = differences.length > 0 && isSettled(from, task.name);
      return {
        from,
        to: task.name,
        kind:
          differences.length > 0 && !isRight
            ? 'chose differently'
            : kindWithout({ disagrees }),
        disagrees,
        message: first.message,
        read: first.read,
        words: first.words,
        said: first.said,
        isFinding: first.isFinding,
        isEarlier: now.length === 0,
        differences,
        isSettled: isRight
      };
    });
  });
}

/** Whether a task that an agent has or had is without a finding. */
export function isFirstRound(tasks: ITaskState[]): boolean {
  return tasks.some(task => agentsOf(task).length > 0 && !lastFinding(task));
}

/** The tasks that an agent has started, as rows. The option that the fewest tasks have comes first. */
export function groupsOf(
  { tasks, messages, options }: IConversation,
  /** The choice whose options are the groups. */
  choice?: string
): IRowGroup[] {
  const first = new Map<string | undefined, number>();
  for (const { task, at } of [...messages].reverse()) {
    first.set(task, timeOf(at)!);
  }
  // The rows stay in their places while the person looks at agents that work, or stops them.
  const isBusy = isFirstRound(tasks);
  const place = (task: (typeof tasks)[number]): number => {
    const [work] = worksOf(task);
    const start = work?.start ?? Infinity;
    const { at } = lastFinding(task) ?? task;
    return isBusy ? start : (first.get(task.name) ?? timeOf(at) ?? start);
  };
  const rows = tasks
    .filter(task => agentsOf(task).length > 0 || first.has(task.name))
    .map(task => ({ task, at: place(task) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .map(({ task }) => task);
  const own = options.filter(option => option.choice === choice);
  const hasOption = ({ name }: { name: string }): boolean =>
    own.some(option => option.tasks.includes(name));
  const compared = Math.max(...timesOf(own.map(({ at }) => at)));
  const isNew = ({ state, at }: ITaskState): boolean =>
    state !== 'done' || (timeOf(at) ?? 0) > compared;
  const groupOf = (
    title: string | null,
    isIn: (task: (typeof tasks)[number]) => boolean,
    hasNew = false
  ): IRowGroup => ({
    title,
    tasks: rows.filter(isIn).map(({ name }) => name),
    isNew: hasNew
  });
  return [
    groupOf(null, task => !hasOption(task) && isNew(task), true),
    ...own
      .map(option =>
        groupOf(option.text, ({ name }) => option.tasks.includes(name))
      )
      .sort((a, b) => a.tasks.length - b.tasks.length),
    groupOf(null, task => !hasOption(task) && !isNew(task))
  ].filter(group => group.tasks.length > 0);
}

/** The times that the axis shows. Between them, it leaves out a pause. */
export function spansOf(
  { tasks, messages }: IConversation,
  now: number,
  /** Whether the page knows that an agent works on a task now. */
  isAtWork: (task: string) => boolean = () => false
): ISpan[] {
  const works = tasks.flatMap(task =>
    worksOf(task).map(({ start, end }) => ({
      start,
      end: end ?? now,
      isKnown: end === null && isAtWork(task.name)
    }))
  );
  const signs = [
    ...works.flatMap(({ start, end }) => [start, end]),
    ...timesOf(messages.map(({ at }) => at)),
    ...tasks.flatMap(task =>
      timesOf(agentsOf(task).flatMap(each => each.read_at ?? []))
    )
  ].sort((a, b) => a - b);
  const spans: ISpan[] = [];
  for (const at of signs) {
    const last = lastOf(spans);
    const during = works.filter(
      ({ start, end }) => last && start <= last.end && end >= at
    );
    const longest = during.some(({ isKnown }) => isKnown)
      ? Infinity
      : during.length > 0
        ? SILENCE
        : PAUSE;
    if (last && at - last.end <= longest) {
      last.end = at;
    } else {
      spans.push({ start: at, end: at });
    }
  }
  return spans;
}

/** The time without the pauses until then, and the number of these pauses. */
export function shownTime(
  spans: ISpan[],
  at: number
): { time: number; pauses: number } {
  const begun = spans.filter(({ start }) => start <= at);
  const times = begun.map(({ start, end }) => Math.min(at, end) - start);
  return {
    time: times.reduce((sum, each) => sum + each, 0),
    pauses: Math.max(0, begun.length - 1)
  };
}

/** The opposite of `shownTime`. */
export function timeAt(spans: ISpan[], shown: number): number {
  let left = shown;
  for (const { start, end } of spans) {
    if (left <= end - start) {
      return start + left;
    }
    left -= end - start;
  }
  return lastOf(spans)?.end ?? 0;
}
