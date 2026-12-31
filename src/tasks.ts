import type {
  ISharedCell,
  ISharedMarkdownCell,
  ISharedNotebook,
  SharedCell
} from '@jupyter/ydoc';
import type { ICell, INotebookContent, IOutput } from '@jupyterlab/nbformat';
import { UUID } from '@lumino/coreutils';

import type { IAnswer } from './cells';
import {
  cellsOf,
  endOf,
  findAnswer,
  lastRun,
  newId,
  newsOfTasks,
  questionRun,
  readAnswers,
  resultHash,
  setRun
} from './cells';
import { pathBeside } from './closedNotebooks';
import type {
  CodeRunRecord,
  IAnswerLink,
  IDispute,
  IDoubleCheck,
  IMessage,
  INamedTasks,
  ITaskNews,
  ITaskState,
  ITasksOption,
  ITaskKey,
  IQuestionRecord,
  IQuestionRun,
  ISplit,
  Level,
  TasksWhere
} from './format';
import type { IConversation } from './messages';
import { linksOf, readerFinder } from './messages';
import { hasImage } from './outputs';
import { promptFor, sentTo } from './prompt';
import type { IRequestedAssumption } from './request';
import { readAssumes } from './request';
import {
  escapeCharacters,
  escapeText,
  METADATA_KEY,
  oneLine,
  plainName,
  taskId,
  parseTaskId,
  questionMetadata,
  RUN_KEY
} from './format';
import {
  headingAddress,
  readDisputes,
  readFindingsMark,
  writeFindingsMark,
  writeQuestion
} from './text';

export interface ISplitRequest {
  question: string;
  instructions: string;
  tasks: string[];
  /** By default, in a notebook for each task. */
  where?: TasksWhere;
  /** The name of the folder of the notebooks, or of the table. */
  folder: string;
  setup?: string;
  /** Plain text comes from an older version of the package on the server. */
  assumes?: (string | Pick<IRequestedAssumption, 'text' | 'icon'>)[];
  /** The answers whose results or variables the tasks use. */
  builds_on?: IAnswerLink[];
  replaces?: string;
  agent?: string;
}

export interface ITask extends ITaskState {
  name: string;
  /** From the folder of the question. Null when its cells are below it. */
  notebook: string | null;
  /** Only the open ones. */
  disputes: IDispute[];
  /** Set when its code failed or gave another result since the finding. */
  changed?: ITaskNews['changed'];
  /** The tasks whose message it used, and whose finding the person corrected since. */
  corrected?: string[];
  /** Not set for a finding that is newer than the comparison. */
  level?: Level;
}

/** Without a comparison of the findings, each one that an agent marked needs a look. */
export function levelOf(task: ITask): Level | undefined {
  const { state, look, decision, disputes, changed, corrected } = task;
  const isMarked = look === true && decision === undefined;
  const hasNews =
    disputes.length > 0 || changed !== undefined || corrected !== undefined;
  if (state !== 'done' || !(isMarked || hasNews)) {
    return undefined;
  }
  if (isMarked && task.level === 'critical') {
    return 'critical';
  }
  return isMarked && !hasNews && task.level === 'note' ? 'note' : 'look';
}

export function needsLook(task: ITask): boolean {
  const level = levelOf(task);
  return level === 'critical' || level === 'look';
}

/** Whether an agent marked the finding, and none has compared it with the others yet. */
export function isUnrated(task: ITask): boolean {
  return levelOf(task) === 'look' && task.look === true && !task.level;
}

/** With more tasks, the findings are folded. */
const MAX_OPEN_FINDINGS = 10;

/** With more tasks, the message to the agent has only their number. */
const MAX_NAMED_TASKS = 10;

const WAITING: ITaskState = { state: 'waiting' };

/** A file name for a task: `Côte d'Ivoire` gives `côte-d-ivoire`. */
function fileName(name: string): string {
  const words = name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.join('-').slice(0, 60) || 'task';
}

/** Files that would have the same name get a number. */
function fileNames(tasks: string[]): string[] {
  const used = new Map<string, number>();
  return tasks.map(task => {
    const name = fileName(task);
    const count = (used.get(name) ?? 0) + 1;
    used.set(name, count);
    return `${count > 1 ? `${name}-${count}` : name}.ipynb`;
  });
}

export function splitOf(answer: IAnswer): ISplit | undefined {
  return answer.record.split;
}

export function readTasks(answer: IAnswer): ITask[] {
  const split = splitOf(answer);
  if (!split) {
    return [];
  }
  const files = fileNames(split.tasks);
  const { tasks: states = {}, levels } = questionRun(answer);
  const news = newsOfTasks(answer);
  const corrected = correctedFor(answer, states);
  return split.tasks.map((name, i) => ({
    ...(states[name] ?? WAITING),
    disputes: news[name]?.disputes ?? [],
    ...(news[name]?.changed ? { changed: news[name].changed } : {}),
    ...(corrected.has(name) ? { corrected: corrected.get(name) } : {}),
    ...(levels && (states[name]?.at ?? '') <= levels.at
      ? { level: levels.tasks[name] }
      : {}),
    name,
    notebook: split.where === 'cells' ? null : `${split.folder}/${files[i]}`
  }));
}

/** By the names of the tasks that used the message of a corrected one. */
function correctedFor(
  answer: IAnswer,
  tasks: { [name: string]: ITaskState }
): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const isAny = Object.values(tasks).some(
    ({ decision }) => decision === 'corrected'
  );
  for (const link of isAny ? linksOf(conversationOf(answer)) : []) {
    const { decision, revised = '' } = tasks[link.from] ?? {};
    const { at = '', decided = at } = tasks[link.to] ?? {};
    if (
      decision === 'corrected' &&
      revised > decided &&
      !link.disagrees &&
      !link.isEarlier
    ) {
      found.set(link.to, [...(found.get(link.to) ?? []), link.from]);
    }
  }
  return found;
}

function splitIn(
  { instructions, setup, tasks, where = 'notebooks' }: ISplitRequest,
  folder: string
): ISplit {
  return {
    instructions,
    folder,
    where,
    tasks: tasks.map(plainName).filter(task => task !== ''),
    ...(setup?.trim() ? { setup } : {})
  };
}

/** With `first` above 0, the other tasks wait for the person. */
export function writeSplit(
  notebook: ISharedNotebook,
  request: ISplitRequest,
  folder: string,
  first = 0
): IAnswer {
  const split = splitIn(request, folder);
  const { tasks } = split;
  if (new Set(tasks).size < tasks.length) {
    throw new Error(
      'Two tasks have the same name. Each task needs its own name.'
    );
  }
  if (tasks.length < 2) {
    throw new Error(
      'A question needs at least two tasks. Use answer_in_notebook for one.'
    );
  }
  const replaced = questionToReplace(notebook, request);
  const agent = (replaced && sentTo(replaced)?.agent) ?? request.agent;
  const cell = UUID.uuid4();
  const record: IQuestionRecord = {
    id: replaced?.id ?? newId(),
    ...(agent ? { agent } : {}),
    assumes: readAssumes(
      [],
      (request.assumes ?? []).map(each =>
        typeof each === 'string' ? { text: each } : each
      )
    ),
    ...(request.builds_on?.length ? { builds_on: request.builds_on } : {}),
    split
  };
  const question = replaced?.question ?? oneLine(request.question);
  const waitsForPerson = first > 0 && tasks.length > 2 * first;
  const cells: SharedCell.Cell[] = [
    {
      id: cell,
      cell_type: 'markdown',
      source: writeQuestion(question, record),
      metadata: questionMetadata({
        cell_id: cell,
        ...(waitsForPerson ? { task_limit: first } : {})
      })
    },
    {
      cell_type: 'markdown',
      source: writeFindingsMark(record.id)
    }
  ];
  notebook.transact(() => {
    let place = endOf(notebook);
    if (replaced) {
      const old = findingsCell(notebook, replaced.id);
      const cells = [
        ...taskAnswers(notebook, replaced.id).flatMap(cellsOf),
        ...(old ? [old] : [])
      ];
      // `notebook.cells` stays the same until the end of the transaction.
      cells
        .map(each => notebook.cells.indexOf(each))
        .sort((a, b) => b - a)
        .forEach(index => notebook.deleteCell(index));
      place = notebook.cells.indexOf(replaced.cell);
      notebook.deleteCell(place);
    }
    notebook.insertCells(place, cells);
  });
  return findAnswer(notebook, record.id)!;
}

/** The question of the person, or one that is split again, that a request replaces. */
export function questionToReplace(
  notebook: ISharedNotebook,
  { question, replaces }: ISplitRequest
): IAnswer | undefined {
  return (
    promptFor(notebook, replaces, question) ??
    splitToReplace(notebook, question, replaces)
  );
}

/** Without an ID, the question with the same words, unless it has findings. */
function splitToReplace(
  notebook: ISharedNotebook,
  question: string,
  id: string | undefined
): IAnswer | undefined {
  const words = oneLine(question).toLowerCase();
  const hasFindings = (answer: IAnswer): boolean =>
    readTasks(answer).some(task => task.finding ?? task.before);
  const answer = readAnswers(notebook).find(each =>
    id
      ? each.id === id && each.record.split
      : each.record.split &&
        each.question.toLowerCase() === words &&
        !hasFindings(each)
  );
  if (!answer) {
    if (id) {
      throw new Error(
        `No open question has the ID "${id}". Leave out replaces to write a new one.`
      );
    }
    return undefined;
  }
  if (hasFindings(answer)) {
    throw new Error(
      `The tasks of ${id} have findings. Leave out replaces to write another question.`
    );
  }
  const started = readTasks(answer).filter(task => task.state === 'working');
  if (started.length > 0) {
    throw new Error(
      `Agents have started ${started.length} of the tasks of "${answer.question}" (${answer.id}), so it cannot be split again. Let them finish, or ask the person to click "Stop all agents" below the question.`
    );
  }
  return answer;
}

/** Empty when each task has a notebook. */
export function taskAnswers(notebook: ISharedNotebook, id: string): IAnswer[] {
  return readAnswers(notebook).filter(
    ({ record }) => record.task?.question === id
  );
}

/** The comment of a task can leave out its agent. */
export function writerOf(
  notebook: ISharedNotebook,
  { record: { agent, task } }: IAnswer
): string | undefined {
  return (
    agent ?? (task && taskNamed(notebook, task.question, task.name)?.agent)
  );
}

/** Keeps the answers in the order of the tasks. */
export function indexForTask(
  notebook: ISharedNotebook,
  question: IAnswer,
  name: string
): number {
  const { tasks } = splitOf(question)!;
  const before = new Set(tasks.slice(0, tasks.indexOf(name)));
  const above = taskAnswers(notebook, question.id).filter(({ record }) =>
    before.has(record.task!.name)
  );
  const cells = above.flatMap(cellsOf);
  const last = Math.max(...cells.map(cell => notebook.cells.indexOf(cell)));
  return Math.max(question.index, last) + 1;
}

/** The question of a task whose cells are in this notebook. */
export function requireTaskQuestion(
  notebook: ISharedNotebook,
  id: string
): IAnswer {
  const place = parseTaskId(id);
  const question = place && findAnswer(notebook, place.question);
  const split = question && splitOf(question);
  if (!place || !split?.tasks.includes(place.name)) {
    throw new Error(
      `No task has the ID "${id}". Take the task_id that next_task gives.`
    );
  }
  if (split.where !== 'cells') {
    throw new Error(
      `The task "${place.name}" has its own notebook. Give its path in notebook, and leave out task.`
    );
  }
  return question!;
}

/** What the person did with a finding, for "The person ... the finding". */
export const DECIDED = { corrected: 'corrected', agreed: 'agreed with' };

export function stoppedMessage({ question }: IAnswer): string {
  return `The person stopped the work on "${question}". End your turn now.`;
}

export function stoppedTaskMessage({ name }: ITask): string {
  return `The person stopped the task "${name}". End your turn now.`;
}

export function takenMessage({ name }: ITask): string {
  return `The person lets another agent do the task "${name}". End your turn now.`;
}

function takenBackMessage({ name }: ITask): string {
  return `The person took back the request for "${name}", so its earlier finding stays. End your turn now.`;
}

/** What the agent of a task gets when it has to end its turn. */
export function endOfTurn(answer: IAnswer, task: ITask): string | undefined {
  const { state, taken_away } = task;
  if (state === 'stopped') {
    return stoppedTaskMessage(task);
  }
  if (state === 'waiting' && workLimitsOf(answer).halted) {
    return stoppedMessage(answer);
  }
  if (!taken_away) {
    return undefined;
  }
  return state === 'done' ? takenBackMessage(task) : takenMessage(task);
}

export function notTaken(answer: IAnswer, task: ITask): string {
  const { name, before } = task;
  const why = before
    ? `The person asked for the task "${name}" again.`
    : `Nobody has taken the task "${name}".`;
  return (
    endOfTurn(answer, task) ??
    `${why} Call next_task('${answer.id}', task='${name}') first, and then do the work.`
  );
}

/** For an agent that asks for a task by its name, because it can be the one that had it. */
export function takenByName({ id }: IAnswer, { name }: ITask): string {
  return `The person lets another agent do the task "${name}". If you worked on it, end your turn now. Otherwise, call next_task('${id}') without a task.`;
}

export function setupFor(
  question: IAnswer,
  { name }: ITaskKey
): string | undefined {
  const setup = splitOf(question)?.setup;
  return setup && setupOf(setup, name);
}

export interface IWorkLimits {
  /** How many tasks agents can take. By default, all of them. */
  limit?: number;
  halted?: true;
  note?: string;
}

export function workLimitsOf(answer: IAnswer): IWorkLimits {
  const { task_limit, tasks_stopped, note } = questionRun(answer);
  return { limit: task_limit, halted: tasks_stopped, note };
}

/** Whether its agent stopped with all others. The task then waits until the person starts them again. */
export function isHalted(
  { state, taken_away }: ITask,
  halted?: boolean
): boolean {
  return halted === true && state === 'waiting' && taken_away === true;
}

/** The question if the person stopped it, and the ID and the notebook of each task that the person stopped. */
export function stoppedWork(answer: IAnswer, path: string): string[] {
  const tasks = readTasks(answer).filter(({ state }) => state === 'stopped');
  return [
    ...(workLimitsOf(answer).halted ? [answer.id] : []),
    ...tasks.flatMap(({ name, notebook }) => [
      taskId({ question: answer.id, name }),
      ...(notebook ? [pathBeside(path, notebook)] : [])
    ])
  ];
}

/** Whether the tasks that the person did not ask for have to wait. */
export function isHeld(answer: IAnswer): boolean {
  const { limit } = workLimitsOf(answer);
  const tasks = readTasks(answer);
  const taken = tasks.filter(
    ({ state, wanted }) => state !== 'waiting' || wanted
  ).length;
  return limit !== undefined && taken >= limit && taken < tasks.length;
}

/** The names of the tasks that wait for an agent. */
export function waitingTasks(answer: IAnswer): string[] {
  return readTasks(answer)
    .filter(({ state }) => state === 'waiting')
    .map(({ name }) => name);
}

/** Whether an agent had the task before, or the person asked for one. */
export function waitsAgain({ state, before, earlier, wanted }: ITask): boolean {
  const isFirst = before === undefined && earlier === undefined && !wanted;
  return state === 'waiting' && !isFirst;
}

/** Those for which the person asked for an agent. */
export function wantedTasks(answer: IAnswer): string[] {
  const { tasks = {} } = questionRun(answer);
  return waitingTasks(answer).filter(name => tasks[name]?.wanted);
}

export function writeWorkLimits(
  notebook: ISharedNotebook,
  id: string,
  pace: IWorkLimits
): void {
  const answer = findAnswer(notebook, id);
  if (answer) {
    const { task_limit: _, tasks_stopped: __, ...run } = questionRun(answer);
    const note = pace.note?.trim() || run.note;
    notebook.transact(() => {
      setRun(answer, {
        ...run,
        ...(pace.limit === undefined ? {} : { task_limit: pace.limit }),
        ...(pace.halted ? { tasks_stopped: true } : {}),
        ...(note ? { note } : {})
      });
    }, false);
  }
}

/** Undefined when the person removed the cell. */
export function findingsCell(
  notebook: ISharedNotebook,
  id: string
): ISharedMarkdownCell | undefined {
  return notebook.cells.find(
    (cell): cell is ISharedMarkdownCell => findingsOf(cell) === id
  );
}

export function findingsOf(cell: ISharedCell): string | undefined {
  return cell.cell_type === 'markdown'
    ? readFindingsMark(cell.getSource())
    : undefined;
}

/** Undo skips this, because no person wrote it. */
export function writeTask(
  notebook: ISharedNotebook,
  id: string,
  name: string,
  state: ITaskState
): void {
  changeRun(notebook, id, run => ({
    ...run,
    tasks: { ...run.tasks, [name]: state }
  }));
}

function changeRun(
  notebook: ISharedNotebook,
  id: string,
  change: (run: IQuestionRun) => IQuestionRun
): void {
  const answer = findAnswer(notebook, id);
  if (!answer) {
    return;
  }
  notebook.transact(() => {
    setRun(answer, change(questionRun(answer)));
    writeFindings(notebook, id);
  }, false);
}

function writeFindings(notebook: ISharedNotebook, id: string): void {
  const answer = findAnswer(notebook, id);
  const cell = findingsCell(notebook, id);
  const text = answer && findingsText(answer);
  if (cell && text && cell.getSource() !== text) {
    cell.setSource(text);
  }
}

export function refreshFindings(notebook: ISharedNotebook, id: string): void {
  notebook.transact(() => writeFindings(notebook, id), false);
}

/** Returns false for a task without a finding. */
export function disputeFinding(
  notebook: ISharedNotebook,
  { question, name }: ITaskKey,
  { by, text }: Pick<IDispute, 'by' | 'text'>
): boolean {
  const task = taskNamed(notebook, question, name);
  if (task?.state !== 'done') {
    return false;
  }
  const words = oneLine(text);
  if (task.disputes.some(each => each.text === words)) {
    throw new Error('Someone disputed this finding in the same words.');
  }
  const dispute = {
    task: name,
    by: plainName(by),
    text: words,
    ...(task.at ? { finding_at: task.at } : {})
  };
  changeRun(notebook, question, run => ({
    ...run,
    disputes: { ...run.disputes, [newId()]: dispute }
  }));
  return true;
}

/**
 * The findings that an agent can compare with their output. The words of the
 * person are their own, and a disputed finding needs a look already.
 */
export function toDoubleCheck(tasks: ITask[]): ITask[] {
  return tasks.filter(
    ({ state, decision, disputes }) =>
      state === 'done' && decision !== 'corrected' && disputes.length === 0
  );
}

function changeDoubleCheck(
  notebook: ISharedNotebook,
  id: string,
  change: (known: IDoubleCheck | undefined) => IDoubleCheck | undefined
): void {
  changeRun(notebook, id, ({ double_check, ...run }) => {
    const next = change(double_check);
    return { ...run, ...(next ? { double_check: next } : {}) };
  });
}

/** Before an agent double-checks the findings of a question again. */
export function forgetDoubleCheck(notebook: ISharedNotebook, id: string): void {
  changeDoubleCheck(notebook, id, () => undefined);
}

export function noteFindingsRead(
  notebook: ISharedNotebook,
  id: string,
  tasks: ITask[]
): void {
  const read = Object.fromEntries(tasks.map(({ name, at = '' }) => [name, at]));
  changeDoubleCheck(notebook, id, known => ({
    disputed: known?.disputed ?? [],
    read: { ...known?.read, ...read }
  }));
}

/** Does not count a dispute after the end of the double-check. */
export function noteDisputed(
  notebook: ISharedNotebook,
  { question, name }: ITaskKey
): void {
  changeDoubleCheck(notebook, question, known =>
    known && !known.by
      ? { ...known, disputed: [...new Set([...known.disputed, name])] }
      : known
  );
}

/** Without a name, the agent did not finish. */
export function endDoubleCheck(
  notebook: ISharedNotebook,
  id: string,
  by: string | undefined
): void {
  changeDoubleCheck(notebook, id, known =>
    known && by ? { ...known, by } : undefined
  );
}

export interface IDoubleChecked {
  /** Not set until the agent has finished. */
  by?: string;
  /** How many findings the agent has read. */
  findings: number;
  /** The names of the tasks. */
  disputed: string[];
}

/** Leaves out the findings that are new since. */
export function doubleCheckOf(answer: IAnswer): IDoubleChecked | null {
  const { double_check: known } = questionRun(answer);
  if (!known) {
    return null;
  }
  const read = readTasks(answer)
    .filter(
      ({ name, state, at = '' }) => state === 'done' && known.read[name] === at
    )
    .map(({ name }) => name);
  return read.length === 0
    ? null
    : {
        by: known.by,
        findings: read.length,
        disputed: read.filter(name => known.disputed.includes(name))
      };
}

/** The oldest one first. */
export function messagesOf(answer: IAnswer): IMessage[] {
  return sortedMessages(questionRun(answer));
}

function sortedMessages({ messages = {} }: IQuestionRun): IMessage[] {
  return Object.values(messages)
    .filter(({ at }) => !Number.isNaN(Date.parse(at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Later than all messages and comparisons, because the clock of another writer can be ahead. */
function timeOfNext(run: IQuestionRun): string {
  const compared = (run.differences ?? []).map(({ at = '' }) => at);
  const before = [...sortedMessages(run).map(({ at }) => at), ...compared]
    .map(at => Date.parse(at) + 1)
    .filter(time => !Number.isNaN(time));
  return new Date(Math.max(Date.now(), ...before)).toISOString();
}

/** Without a task, the message is from the person. Returns its time. */
export function writeMessage(
  notebook: ISharedNotebook,
  id: string,
  { text, ...about }: Omit<IMessage, 'at'>
): string {
  let at = '';
  changeRun(notebook, id, run => {
    at = timeOfNext(run);
    const message = { ...about, text: oneLine(text), at };
    return { ...run, messages: { ...run.messages, [newId()]: message } };
  });
  return at;
}

/** Returns each message once, and notes when the agent read it. */
export function takeMessages(
  notebook: ISharedNotebook,
  id: string,
  name: string
): IMessage[] {
  const answer = findAnswer(notebook, id)!;
  const state = questionRun(answer).tasks?.[name] ?? WAITING;
  const { read_until = '', read_at = [] } = state;
  const unread = messagesOf(answer).filter(
    ({ at, task, to, taken_back }) =>
      !taken_back &&
      at > read_until &&
      task !== name &&
      (to?.includes(name) ?? true)
  );
  if (unread.length > 0) {
    const last = unread[unread.length - 1].at;
    // The clock of the page that wrote the message can be ahead.
    const now = [new Date().toISOString(), last].sort()[1];
    writeTask(notebook, id, name, {
      ...state,
      read_until: last,
      read_at: [...read_at, now]
    });
  }
  return unread;
}

/** Leaves out each name that is not of a task whose message the agent has read. */
export function namesRead(
  answer: IAnswer,
  name: string,
  { follows = [], disagrees_with = [] }: INamedTasks
): INamedTasks {
  const { read_until = '' } = questionRun(answer).tasks?.[name] ?? WAITING;
  const senders = messagesOf(answer)
    .filter(({ at }) => at <= read_until)
    .map(({ task }) => task)
    .filter(task => task !== name);
  const { tasks } = splitOf(answer)!;
  /** An agent can give the ID of the task, or its name in another case. */
  const taskOf = (given: string): string | undefined => {
    const place = parseTaskId(given);
    const wanted = place?.question === answer.id ? place.name : given;
    const lower = wanted.toLowerCase();
    return (
      tasks.find(each => each === wanted) ??
      tasks.find(each => each.toLowerCase() === lower)
    );
  };
  const read = (names: string[]): string[] => {
    const named = names.map(taskOf);
    return tasks.filter(task => senders.includes(task) && named.includes(task));
  };
  const against = read(disagrees_with);
  const followed = read(follows).filter(task => !against.includes(task));
  return {
    ...(followed.length > 0 ? { follows: followed } : {}),
    ...(against.length > 0 ? { disagrees_with: against } : {})
  };
}

export function conversationOf(answer: IAnswer): IConversation {
  const run = questionRun(answer);
  const { both_right = {}, tasks = {} } = run;
  const names = splitOf(answer)?.tasks ?? [];
  return {
    tasks: names.map(name => ({ ...(tasks[name] ?? WAITING), name })),
    messages: sortedMessages(run),
    options: optionsIn(run, isCompared),
    bothRight: Object.values(both_right)
  };
}

/** Whether the last finding of a task was there when an agent compared the findings. */
function isCompared(state: ITaskState, compared: string): boolean {
  const { at = '' } = (state.state === 'done' ? state : state.last) ?? WAITING;
  return at <= compared;
}

/** Keeps that two tasks chose differently for good reasons. */
export function writeBothRight(
  notebook: ISharedNotebook,
  id: string,
  tasks: [string, string]
): void {
  changeRun(notebook, id, run => {
    const pair = { tasks, at: new Date().toISOString() };
    return { ...run, both_right: { ...run.both_right, [newId()]: pair } };
  });
}

export function undoBothRight(
  notebook: ISharedNotebook,
  id: string,
  pair: [string, string]
): void {
  changeRun(notebook, id, run => ({
    ...run,
    both_right: Object.fromEntries(
      Object.entries(run.both_right ?? {}).filter(
        ([, { tasks }]) => !pair.every(name => tasks.includes(name))
      )
    )
  }));
}

/** Leaves out each task that the person asked for again since an agent compared the findings. */
export function optionsOf(answer: IAnswer): ITasksOption[] {
  return optionsIn(
    questionRun(answer),
    ({ asked_at = '' }, compared) => asked_at <= compared
  );
}

function optionsIn(
  { differences = [], tasks = {} }: IQuestionRun,
  /** Whether a task still has the option that it had at the time of the comparison. */
  isCurrent: (state: ITaskState, compared: string) => boolean
): ITasksOption[] {
  const known = differences
    .map(({ at = '', ...option }) => ({
      ...option,
      at,
      tasks: option.tasks.filter(name => isCurrent(tasks[name] ?? WAITING, at))
    }))
    .filter(option => option.tasks.length > 0);
  return choicesOf(known)
    .filter(each => each.options.length > 1)
    .flatMap(each => each.options);
}

/** A choice that the agents made differently. */
export interface ITasksChoice {
  choice?: string;
  options: ITasksOption[];
}

export function choicesOf(options: ITasksOption[]): ITasksChoice[] {
  const choices = [...new Set(options.map(option => option.choice))];
  return choices.map(choice => ({
    ...(choice === undefined ? {} : { choice }),
    options: options.filter(option => option.choice === choice)
  }));
}

/** Replaces the options of the same choice. */
export function writeOptions(
  notebook: ISharedNotebook,
  id: string,
  { choice, options }: ITasksChoice
): void {
  changeRun(notebook, id, run => {
    const at = timeOfComparison(run);
    return {
      ...run,
      differences: [
        ...(run.differences ?? []).filter(option => option.choice !== choice),
        ...options.map(option => ({
          ...option,
          ...(choice === undefined ? {} : { choice }),
          at
        }))
      ]
    };
  });
}

/** Not before a finding, because the clock of another page can be ahead. */
function timeOfComparison({ tasks = {} }: IQuestionRun): string {
  const before = Object.values(tasks).flatMap(({ asked_at = '', at = '' }) => [
    asked_at,
    at
  ]);
  return [...before, new Date().toISOString()].sort().pop()!;
}

export function writeLevels(
  notebook: ISharedNotebook,
  id: string,
  tasks: { [task: string]: Level },
  why: string
): void {
  changeRun(notebook, id, run => ({
    ...run,
    levels: { tasks, why: oneLine(why), at: timeOfComparison(run) }
  }));
}

/** Not set when a finding is newer than the comparison. */
export function levelsWhy(answer: IAnswer): string | undefined {
  return readTasks(answer).some(isUnrated)
    ? undefined
    : questionRun(answer).levels?.why;
}

/** Each task keeps its last finding for the agent that takes it. */
export function reopenTasks(
  notebook: ISharedNotebook,
  id: string,
  names: string[],
  message: string,
  keepLimit = false,
  /** The tasks that get the message. By default, all of them. */
  to?: string[]
): void {
  const asked_at = writeMessage(notebook, id, {
    text: message,
    ...(to ? { to } : {})
  });
  changeRun(notebook, id, run => {
    const tasks = { ...run.tasks };
    names.forEach(name => {
      tasks[name] = { ...reopenedState(tasks[name]), asked_at, wanted: true };
    });
    const { task_limit, tasks_stopped, ...rest } = run;
    return {
      ...rest,
      ...(keepLimit ? { task_limit, tasks_stopped } : {}),
      tasks
    };
  });
}

/** Tasks that agents do again for the person, until each has its new finding. */
export interface ITasksRequest {
  message: IMessage;
  tasks: string[];
}

export function requestsOf(answer: IAnswer): ITasksRequest[] {
  const open = readTasks(answer).filter(isReopened);
  return messagesOf(answer)
    .map(message => ({
      message,
      tasks: open
        .filter(({ asked_at }) => !message.task && asked_at === message.at)
        .map(({ name }) => name)
    }))
    .filter(({ tasks }) => tasks.length > 0);
}

/** The tasks have their earlier findings again, and no other agent gets the message. */
export function undoRequest(
  notebook: ISharedNotebook,
  id: string,
  { message, tasks }: ITasksRequest
): void {
  tasks.forEach(name => undoDecision(notebook, id, name));
  const answer = findAnswer(notebook, id)!;
  const others = readTasks(answer).some(
    ({ name, asked_at }) => asked_at === message.at && !tasks.includes(name)
  );
  const isRead = readerFinder(conversationOf(answer))(message).length > 0;
  changeRun(notebook, id, run => {
    const messages = { ...run.messages };
    for (const [key, each] of Object.entries(messages)) {
      if (each.task === undefined && each.at === message.at) {
        delete messages[key];
        if (others) {
          // An agent did another task again with this message, or will do it.
          const to = each.to?.filter(name => !tasks.includes(name));
          messages[key] = { ...each, ...(to ? { to } : {}) };
        } else if (isRead) {
          messages[key] = { ...each, taken_back: true };
        }
      }
    }
    return { ...run, messages };
  });
}

/** For one task that is done again, or that the person decided on. */
export function undoTask(
  notebook: ISharedNotebook,
  id: string,
  name: string
): void {
  const request = requestsOf(findAnswer(notebook, id)!).find(({ tasks }) =>
    tasks.includes(name)
  );
  if (request) {
    undoRequest(notebook, id, { ...request, tasks: [name] });
  } else {
    undoDecision(notebook, id, name);
  }
}

function reopenedState(state: ITaskState | undefined): ITaskState {
  const last =
    state?.state === 'done' ? { ...state, earlier: undefined } : state?.last;
  const { asked_at } = state ?? WAITING;
  return {
    state: 'waiting',
    ...pastWork(state),
    ...(last?.finding ? { before: last.finding, last } : {}),
    ...(asked_at ? { asked_at } : {}),
    ...(isTaken(state) ? { taken_away: true } : {})
  };
}

/** Whether an agent has the task, and its code can still run. */
function hasAgent({ state }: Pick<ITaskState, 'state'>): boolean {
  return state === 'working' || state === 'stuck';
}

/** Whether an agent that has not given its finding can still be alive. */
function isTaken(state: ITaskState = WAITING): boolean {
  const { taken_away } = state;
  return hasAgent(state) || state.state === 'stopped' || taken_away === true;
}

/** What stays of the time of an agent once another one has its task. */
export function pastWork(
  state: ITaskState | undefined
): Pick<ITaskState, 'earlier'> {
  const { earlier, started, at, stopped, read_at } = state ?? WAITING;
  if (!started) {
    return earlier ? { earlier } : {};
  }
  const ended = at ?? stopped ?? new Date().toISOString();
  return { earlier: [...(earlier ?? []), { started, ended, read_at }] };
}

/** The task keeps its cells, and no agent gets it before the person resumes it. */
export function stopTask(
  notebook: ISharedNotebook,
  id: string,
  name: string
): void {
  const state = stateOf(notebook, id, name);
  if (state?.state === 'working') {
    const stopped = new Date().toISOString();
    writeTask(notebook, id, name, { ...state, state: 'stopped', stopped });
  }
}

/** Its agent cannot go on. A task that is stuck already gets the new reason. */
export function markStuck(
  notebook: ISharedNotebook,
  id: string,
  name: string,
  why: string
): void {
  const state = stateOf(notebook, id, name);
  if (state?.state === 'working' || state?.state === 'stuck') {
    writeTask(notebook, id, name, {
      ...state,
      state: 'stuck',
      why: oneLine(why),
      stopped: new Date().toISOString()
    });
  }
}

/** After a call of its agent worked. */
export function unmarkStuck(
  notebook: ISharedNotebook,
  id: string,
  name: string
): void {
  const known = stateOf(notebook, id, name) ?? WAITING;
  const { why: _, stopped: __, ...state } = known;
  if (known.state === 'stuck') {
    writeTask(notebook, id, name, { ...state, state: 'working' });
  }
}

/** After the agent got the message, which ends its turn. */
export function noteTold(
  notebook: ISharedNotebook,
  id: string,
  name: string
): void {
  const state = stateOf(notebook, id, name);
  if (state?.state === 'stopped' && !state.told) {
    writeTask(notebook, id, name, { ...state, told: true });
  }
}

/** Also for a task that no agent took. Returns whether another agent has to take the task. */
export function resumeTask(
  notebook: ISharedNotebook,
  id: string,
  name: string
): boolean {
  const known = stateOf(notebook, id, name);
  if (known?.state === 'waiting') {
    writeTask(notebook, id, name, { ...known, wanted: true });
    return true;
  }
  if (known?.state !== 'stopped') {
    return false;
  }
  const { told = false, stopped: _, ...state } = known;
  writeTask(
    notebook,
    id,
    name,
    told
      ? { ...reopenedState(known), resumed: true, wanted: true }
      : { ...state, state: 'working' }
  );
  return told;
}

/** Let another agent take a task, which keeps its last finding. */
export function releaseTask(
  notebook: ISharedNotebook,
  id: string,
  name: string
): void {
  const state = reopenedState(stateOf(notebook, id, name));
  writeTask(notebook, id, name, { ...state, wanted: true });
}

/** No agent does these tasks until the person asks for one again. */
export function leaveTasks(
  notebook: ISharedNotebook,
  id: string,
  names: string[]
): void {
  for (const name of names) {
    const { wanted, ...state } = stateOf(notebook, id, name) ?? WAITING;
    if (wanted && state.state === 'waiting') {
      writeTask(notebook, id, name, state);
    }
  }
}

/** Answers that build on the tasks are older after this. */
export function decideTask(
  notebook: ISharedNotebook,
  id: string,
  name: string,
  finding?: string
): void {
  const state = stateOf(notebook, id, name);
  if (!state) {
    return;
  }
  const { news, ...rest } = state;
  const { disputes = [] } = taskNamed(notebook, id, name) ?? {};
  const settled = [
    ...(state.settled ?? []),
    ...disputes.map(({ text }) => text)
  ];
  const own = findAnswer(notebook, taskId({ question: id, name }));
  const outputs = own?.code.flatMap(cell => cell.getOutputs());
  // The person decides about the current output of the code.
  const seen: Partial<ITaskState> = {
    ...(outputs ? { result: resultHash(outputs) } : {}),
    ...(news ? { news: { disputes: news.disputes } } : {}),
    ...(settled.length > 0 ? { settled } : {})
  };
  const now = new Date().toISOString();
  writeTask(notebook, id, name, {
    ...rest,
    ...seen,
    state: 'done',
    decided: now,
    ...(finding
      ? {
          decision: 'corrected',
          finding: oneLine(finding),
          revised: now,
          ...(state.finding ? { before: state.before ?? state.finding } : {})
        }
      : { decision: state.decision ?? 'agreed' })
  });
}

export function stateOf(
  notebook: ISharedNotebook,
  id: string,
  name: string
): ITaskState | undefined {
  const answer = findAnswer(notebook, id);
  return answer && questionRun(answer).tasks?.[name];
}

export function undoDecision(
  notebook: ISharedNotebook,
  id: string,
  name: string
): void {
  const known = stateOf(notebook, id, name);
  if (!known) {
    return;
  }
  const { decision, before, last, ...state } = known;
  delete state.settled;
  delete state.decided;
  if (last) {
    const { earlier = [] } = pastWork(state);
    const others = earlier.filter(({ started }) => started !== last.started);
    writeTask(notebook, id, name, {
      ...last,
      ...(isTaken(state) ? { taken_away: true } : {}),
      ...(others.length > 0 ? { earlier: others } : {})
    });
    return;
  }
  const isCorrected = decision === 'corrected' && before !== undefined;
  writeTask(notebook, id, name, {
    ...state,
    ...(isCorrected
      ? { finding: before, revised: new Date().toISOString() }
      : {})
  });
}

export function isReopened({ state, before }: ITask): boolean {
  return state !== 'done' && before !== undefined;
}

/** A random sample of the tasks that nobody has checked. */
export function sampleOf(
  tasks: ITask[],
  size: number,
  random: () => number = Math.random
): string[] {
  const names = uncheckedTasks(tasks).map(task => task.name);
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  return names.slice(0, size);
}

/** Of 182 agents that went on, none waited for more than 188 s with its next call. */
export const SILENT_AFTER = 5 * 60_000;

/** A page that was just opened has seen no call yet, and waits a minute for one. */
const FIRST_SIGN = performance.timeOrigin + 60_000 - SILENT_AFTER;

/** How often a page looks for agents that got silent, in milliseconds. */
export const LOOK_AGAIN = 30_000;

/** `lastSign` is when the agent last called a tool. */
export function isSilent(
  { state, started }: ITask,
  lastSign = FIRST_SIGN,
  now = Date.now()
): boolean {
  const last = Math.max(lastSign, started ? Date.parse(started) : 0);
  return state === 'working' && now - last > SILENT_AFTER;
}

/** An agent that runs code to compare the findings can take some minutes. */
const COMPARING_FOR = 10 * 60_000;

/** Whether an agent started, or gave its finding, not long ago. */
export function isRecent(
  { state, at, started }: ITask,
  now = Date.now()
): boolean {
  const last = state === 'working' ? started : at;
  return last !== undefined && now - Date.parse(last) <= COMPARING_FOR;
}

/** Whether an agent will probably still set the levels of the findings. */
export function willCompare(answer: IAnswer, isAsked: boolean): boolean {
  const tasks = readTasks(answer);
  return (
    !workLimitsOf(answer).halted &&
    !isHeld(answer) &&
    (isAsked || tasks.some(task => task.state === 'working' || isRecent(task)))
  );
}

/** A silent agent needs the person like one that is stuck. */
export function withSilent(
  tasks: ITask[],
  isQuiet: (task: ITask) => boolean
): ITask[] {
  return tasks.map(task =>
    isQuiet(task) ? { ...task, state: 'stuck' } : task
  );
}

export function uncheckedTasks(tasks: ITask[]): ITask[] {
  return tasks.filter(
    task => task.state === 'done' && !needsLook(task) && !task.decision
  );
}

/** How long agents took, without the time until the person decides. */
export function usualTime(tasks: ITask[]): number | null {
  const times = tasks
    .filter(task => task.state === 'done' && task.started && task.at)
    .map(task => Date.parse(task.at!) - Date.parse(task.started!))
    .sort((a, b) => a - b);
  return times.length > 0 ? times[Math.floor(times.length / 2)] : null;
}

function linkToTask({ name, notebook }: ITask): string {
  const path =
    notebook?.split('/').map(encodeURIComponent).join('/') ??
    headingAddress(name);
  return `[${escapeText(name)}](${path})`;
}

/** The findings as Markdown, for readers without this extension. */
export function findingsText(answer: IAnswer): string {
  const tasks = readTasks(answer);
  const done = tasks.filter(task => task.state === 'done');
  const stopped = tasks.filter(task => task.state === 'stopped');
  const stuck = tasks.filter(task => task.state === 'stuck');
  const byLevel = (level?: Level): ITask[] =>
    done.filter(task => levelOf(task) === level);
  const critical = byLevel('critical');
  const look = byLevel('look');
  const notes = byLevel('note');
  const rest = byLevel();
  const why = levelsWhy(answer);
  const areCells = splitOf(answer)?.where === 'cells';
  const paragraphs = [writeFindingsMark(answer.id)];
  if (areCells) {
    // Without a heading, the findings would belong to the last task.
    paragraphs.push('#### Findings');
  }
  const need = look.length === 1 ? 'needs' : 'need';
  const count = look.length > 0 ? `${look.length} ${need}` : 'none needs';
  const isCritical = critical.length > 0 ? `, ${critical.length} critical` : '';
  // The extension hides this paragraph, because it shows the same above the tiles.
  paragraphs.push(
    `**${done.length} of ${tasks.length} tasks are done${isCritical}, and ${count} a look.**` +
      (why ? ` ${escapeText(why)}` : '') +
      (areCells ? ' The code of each task ran with its own variables.' : '')
  );
  for (const { choice, options } of choicesOf(optionsOf(answer))) {
    paragraphs.push(
      choice === undefined
        ? '**The agents made different choices:**'
        : `**The agents made different choices for "${escapeText(choice)}":**`,
      options
        .map(
          option => `- ${escapeText(option.text)}: ${option.tasks.join(', ')}`
        )
        .join('\n')
    );
  }
  if (critical.length > 0) {
    paragraphs.push('**Critical:**', critical.map(findingLine).join('\n'));
  }
  if (look.length > 0) {
    paragraphs.push('**To look at:**', look.map(findingLine).join('\n'));
  }
  if (notes.length > 0) {
    paragraphs.push('**Notes:**', notes.map(findingLine).join('\n'));
  }
  if (stopped.length > 0) {
    const names = stopped.map(({ name }) => escapeText(name)).join(', ');
    paragraphs.push(`**Stopped by a person, so not done:** ${names}`);
  }
  if (stuck.length > 0) {
    // The extension hides this list, because the summary has the reasons.
    paragraphs.push('**Stuck, so not done:**', stuckLines(stuck).join('\n'));
  }
  const different = done.filter(task => task.assumed_differently);
  if (different.length > 0) {
    paragraphs.push('**Different assumptions:**');
    paragraphs.push(
      different
        .map(
          task =>
            `- ${linkToTask(task)}: ${escapeText(task.assumed_differently!)}`
        )
        .join('\n')
    );
  }
  const reopened = tasks.filter(isReopened);
  if (reopened.length > 0) {
    paragraphs.push('**To do again, with the earlier finding:**');
    paragraphs.push(reopened.map(findingLine).join('\n'));
  }
  if (rest.length > 0) {
    const title =
      rest.length < done.length
        ? `The other findings (${rest.length})`
        : `The findings (${rest.length})`;
    // The findings of a few tasks are the answer to the question.
    const isOpen = tasks.length <= MAX_OPEN_FINDINGS ? ' open' : '';
    paragraphs.push(
      `<details${isOpen}><summary>${title}</summary>`,
      rest.map(findingLine).join('\n'),
      '</details>'
    );
  }
  const messages = messagesOf(answer);
  if (messages.length > 0) {
    paragraphs.push(
      `<details><summary>What the agents told each other (${messages.length})</summary>`,
      messages.map(messageLine).join('\n'),
      '</details>'
    );
  }
  return paragraphs.join('\n\n');
}

/** One line for each reason. */
function stuckLines(stuck: ITask[]): string[] {
  const reasons = new Map<string, string[]>();
  for (const { name, why = '' } of stuck) {
    reasons.set(why, [...(reasons.get(why) ?? []), name]);
  }
  return [...reasons].map(
    ([why, names]) => `- ${escapeText(names.join(', '))}: ${escapeText(why)}`
  );
}

function messageLine({ task, text, taken_back }: IMessage): string {
  const mark = taken_back ? ' *(taken back)*' : '';
  return `- **${escapeText(task ?? 'You')}**: ${escapeText(text)}${mark}`;
}

function findingLine(task: ITask): string {
  const { disputes, changed, finding = task.before ?? '' } = task;
  const { decision = task.last?.decision, corrected = [] } = task;
  const notes = [
    ...(decision === 'corrected' ? ['corrected by a person'] : []),
    ...(changed ? [CHANGED[changed]] : []),
    ...corrected.map(name =>
      escapeText(
        `uses the message of ${name}, whose finding a person corrected`
      )
    ),
    ...disputes.map(({ by, text }) => escapeText(`disputed by ${by}: ${text}`))
  ];
  const shown = notes.length > 0 ? ` *(${notes.join('; ')})*` : '';
  return `- ${linkToTask(task)}: ${escapeText(finding)}${shown}`;
}

const CHANGED = {
  failed: 'its code now fails',
  ran: 'its code now gives a different result'
};

/** The path from the folder of the question. */
export function tablePath(answer: IAnswer): string {
  const { folder, where } = splitOf(answer)!;
  return where === 'cells' ? `${folder}.csv` : `${folder}/findings.csv`;
}

/** The code of a later answer can read this table. */
export function findingsTable(tasks: ITask[]): string {
  const rows = tasks
    .filter(task => task.state === 'done')
    .map(({ name, look, level, finding, assumed_differently, decision }) => [
      name,
      // R does not read True and False as logical values.
      look ? 'TRUE' : 'FALSE',
      level ?? '',
      finding ?? '',
      assumed_differently ?? '',
      decision ?? ''
    ]);
  return [
    [
      'task',
      'needs_look',
      'level',
      'finding',
      'assumed_differently',
      'decision'
    ],
    ...rows
  ]
    .map(row => row.map(csvField).join(',') + '\n')
    .join('');
}

function csvField(text: string): string {
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function taskNotebook(
  answer: IAnswer,
  task: ITask,
  parent: string,
  metadata: INotebookContent['metadata']
): INotebookContent {
  const { setup } = splitOf(answer)!;
  const up = '../'.repeat(task.notebook!.split('/').length - 1);
  const cells: ICell[] = [
    {
      cell_type: 'markdown',
      id: UUID.uuid4(),
      metadata: {},
      source: `# ${escapeText(task.name)}\n\nFor the question [${escapeText(answer.question)}](${up}${encodeURIComponent(parent)})`
    }
  ];
  if (setup) {
    cells.push({
      cell_type: 'code',
      id: UUID.uuid4(),
      metadata: {},
      execution_count: null,
      outputs: [],
      source: setupOf(setup, task.name)
    });
  }
  const { kernelspec, language_info } = metadata;
  return {
    cells,
    metadata: {
      ...(kernelspec ? { kernelspec } : {}),
      ...(language_info ? { language_info } : {})
    },
    nbformat: 4,
    nbformat_minor: 5
  };
}

/** Returns the names of the tasks that agents worked on. */
export function haltTasks(notebook: ISharedNotebook, id: string): string[] {
  const tasks = readTasks(findAnswer(notebook, id)!);
  const working = tasks.filter(hasAgent);
  changeRun(notebook, id, run => ({
    ...run,
    task_limit: tasks.filter(task => task.state === 'done').length,
    tasks_stopped: true,
    tasks: Object.fromEntries(
      Object.entries(run.tasks ?? {}).map(([name, state]) => [
        name,
        haltedState(state)
      ])
    )
  }));
  return working.map(task => task.name);
}

function haltedState({ wanted: _, ...state }: ITaskState): ITaskState {
  if (hasAgent(state)) {
    return reopenedState(state);
  }
  // The agent of a stopped task ends its turn with the others.
  return state.state === 'stopped' ? { ...state, told: true } : state;
}

/**
 * The message to the agent in the chat, for the tasks with these names or for
 * all that wait. `next_task` gives the tasks that the person asked for first.
 */
export function goOnMessage(answer: IAnswer, names?: string[]): string {
  const tasks = readTasks(answer);
  const waiting = tasks.filter(({ state }) => state === 'waiting');
  const asked = names
    ? tasks.filter(({ name }) => names.includes(name))
    : waiting;
  const count = asked.length;
  const list = asked.map(({ name }) => `"${name}"`).join(', ');
  const question = `"${answer.question}"`;
  const request =
    count === 1
      ? `Go on with the task ${list} of ${question}.`
      : count <= MAX_NAMED_TASKS
        ? `Go on with the tasks ${list} of ${question}.`
        : asked.every(task => task.before)
          ? `Do ${count} tasks of ${question} again.`
          : count < waiting.length
            ? `Go on with ${count} tasks of ${question}.`
            : `Go on with the other ${count} tasks of ${question}.`;
  const call = `\`next_task(question_id="${answer.id}")\``;
  return count === 1
    ? `${request} Start a subagent that calls ${call} and does what it says.`
    : `${request} Start subagents that each call ${call} and do what it says.`;
}

const SHELL_NAME =
  /^[ \t]*(?:[\w, \t]+=[ \t]*)?(?:!|%sx\b|%system\b).*(?:\$|\{[^}\n]*)\btask\b/m;

/** IPython puts the value of a variable into the text of such a line. */
export function refuseShellNames(setup = ''): void {
  if (SHELL_NAME.test(setup)) {
    throw new Error(
      'The setup gives the name of the task to a shell, which can run a part of the name as a command. Use subprocess.run(["wc", "-l", task]) instead of a line with "!".'
    );
  }
}

/**
 * A name can come from the data, so it never becomes code. The variable `task`
 * has it, and `{task}` stands for it inside a string.
 */
export function setupOf(setup: string, task: string): string {
  const inString = escapeCharacters(task, /[^\p{L}\p{N} _.,-]/gu);
  const code = setup.replace(/\{task\}/g, () => inString);
  const name = escapeCharacters(task, /["\\`${}\p{C}\p{Zl}\p{Zp}]/gu);
  return usesTask(setup) ? `task = "${name}"\n${code}` : code;
}

function usesTask(setup: string): boolean {
  return /\btask\b/.test(setup.replace(/\{task\}/g, ''));
}

/** Other languages set a variable in another way, such as Bash without spaces. */
export function refuseTaskVariable(setup = '', language: string): void {
  if (!['python', 'R'].includes(language) && usesTask(setup)) {
    throw new Error(
      `With a ${language} kernel, the setup has no variable task. Write {task} in it in place of the name of the task.`
    );
  }
}

/** Prefers a chart, because an agent can print numbers after it. */
export function lastOutputs(content: INotebookContent): IOutput[] {
  const answers = new Map<string, IOutput[]>();
  for (const cell of content.cells) {
    const record = cell.metadata[METADATA_KEY] as
      { answer_to?: string } | undefined;
    if (cell.cell_type === 'code' && record?.answer_to) {
      const outputs = (cell.outputs as IOutput[] | undefined) ?? [];
      const known = answers.get(record.answer_to) ?? [];
      answers.set(record.answer_to, [...known, ...outputs]);
    }
  }
  const all = [...answers.values()];
  return all.filter(hasImage).pop() ?? all.pop() ?? [];
}

export function disputesIn({ cells }: INotebookContent): IDispute[] {
  return cells
    .map(({ source }) => (Array.isArray(source) ? source.join('') : source))
    .flatMap(readDisputes)
    .filter(each => !each.resolved);
}

export function lastRunIn({ cells }: INotebookContent): string | undefined {
  return cells
    .flatMap(({ metadata, execution_count }) => {
      const { at, sent } = (metadata[RUN_KEY] ?? {}) as CodeRunRecord;
      // Code that was sent has ended once the cell has a count.
      return (sent ? execution_count && sent.at : at) || [];
    })
    .sort()
    .pop();
}

export function outputsHere(
  notebook: ISharedNotebook,
  place: ITaskKey
): { outputs: IOutput[]; ranAt?: string } {
  const answer = findAnswer(notebook, taskId(place));
  return {
    outputs: answer?.code.flatMap(cell => cell.getOutputs()) ?? [],
    ranAt: answer && lastRun(answer)
  };
}

export function taskNamed(
  notebook: ISharedNotebook,
  id: string,
  name: string
): ITask | undefined {
  const answer = findAnswer(notebook, id);
  return answer && readTasks(answer).find(task => task.name === name);
}

/** The name that the agent of a task uses, with a number after another agent had the task. */
export function ownName({ name, earlier = [] }: ITask): string {
  return earlier.length === 0 ? name : `${name}~${earlier.length + 1}`;
}

/** The task that an agent names, also with the number that a later agent adds. */
export function taskOfAgent(answer: IAnswer, named: string): ITask | undefined {
  const tasks = readTasks(answer);
  const withoutNumber = named.replace(/~\d+$/, '');
  return (
    tasks.find(({ name }) => name === named) ??
    tasks.find(({ name }) => name === withoutNumber)
  );
}

/** The task whose ID an agent gives. */
export function taskWithId(
  notebook: ISharedNotebook,
  id: string
): ITask | undefined {
  const place = parseTaskId(id);
  const answer = place && findAnswer(notebook, place.question);
  return answer ? taskOfAgent(answer, place.name) : undefined;
}

/** The task whose notebook has this path. */
export function taskAt(
  notebook: ISharedNotebook,
  path: string
): { answer: IAnswer; task: ITask } | undefined {
  for (const answer of readAnswers(notebook)) {
    const task = readTasks(answer).find(each => each.notebook === path);
    if (task) {
      return { answer, task };
    }
  }
  return undefined;
}
