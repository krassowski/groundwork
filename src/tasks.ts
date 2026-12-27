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
import type {
  CodeRunRecord,
  IAnswerLink,
  IAssumption,
  IDispute,
  IDoubleCheck,
  IMessage,
  ITaskNews,
  ITaskState,
  ITasksOption,
  ITaskKey,
  IQuestionRecord,
  IQuestionRun,
  ISplit,
  TasksWhere
} from './format';
import { hasImage } from './outputs';
import { promptFor, sentTo } from './prompt';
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
  assumes?: string[];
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
}

export function needsLook(task: ITask): boolean {
  const { state, look, decision, disputes, changed } = task;
  return (
    state === 'done' &&
    ((look === true && decision === undefined) ||
      disputes.length > 0 ||
      changed !== undefined)
  );
}

/** With more tasks, the findings are folded. */
const MAX_OPEN_FINDINGS = 10;

const MAX_NAMED_TASKS = 3;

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
  const states = questionRun(answer).tasks ?? {};
  const news = newsOfTasks(answer);
  return split.tasks.map((name, i) => ({
    ...(states[name] ?? WAITING),
    disputes: news[name]?.disputes ?? [],
    ...(news[name]?.changed ? { changed: news[name].changed } : {}),
    name,
    notebook: split.where === 'cells' ? null : `${split.folder}/${files[i]}`
  }));
}

export function splitIn(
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
export function assumedIn({ assumes = [] }: ISplitRequest): IAssumption[] {
  return assumes.map(text => ({
    options: [{ text: oneLine(text).replace(/\.$/, '') }]
  }));
}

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
    assumes: assumedIn(request),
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
        ...taskAnswers(notebook, replaced.id).flatMap(each => [
          each.cell,
          ...each.code
        ]),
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
      `Agents have started ${started.length} of the tasks of "${answer.question}" (${answer.id}), so it cannot be split again. Let them finish, or ask the person to click "Stop" below the question.`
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
  const cells = above.flatMap(({ cell, code }) => [cell, ...code]);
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

export function takenMessage({ name }: ITask): string {
  return `The person lets another agent do the task "${name}". End your turn now.`;
}

export function notTaken(answer: IAnswer, { name, before }: ITask): string {
  if (workLimitsOf(answer).halted) {
    return stoppedMessage(answer);
  }
  const why = before
    ? `The person asked for the task "${name}" again.`
    : `Nobody has taken the task "${name}".`;
  return `${why} Call next_task('${answer.id}', task='${name}') first, and then do the work.`;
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

export function isHeld(answer: IAnswer): boolean {
  const { limit } = workLimitsOf(answer);
  const tasks = readTasks(answer);
  const taken = tasks.filter(task => task.state !== 'waiting').length;
  return limit !== undefined && taken >= limit && taken < tasks.length;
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

/** Later than all messages, because the clock of another writer can be ahead. */
function timeOfNext(messages: IMessage[]): string {
  const last = messages[messages.length - 1];
  const earliest = last ? Date.parse(last.at) + 1 : 0;
  return new Date(Math.max(Date.now(), earliest)).toISOString();
}

/** Without a task, the message is from the person. */
export function writeMessage(
  notebook: ISharedNotebook,
  id: string,
  text: string,
  task?: string
): void {
  changeRun(notebook, id, run => {
    const message: IMessage = {
      ...(task ? { task } : {}),
      text: oneLine(text),
      at: timeOfNext(sortedMessages(run))
    };
    return { ...run, messages: { ...run.messages, [newId()]: message } };
  });
}

/** Returns each message once. */
export function takeMessages(
  notebook: ISharedNotebook,
  id: string,
  name: string
): IMessage[] {
  const answer = findAnswer(notebook, id)!;
  const messages = messagesOf(answer);
  const state = questionRun(answer).tasks?.[name] ?? WAITING;
  const { read_until = '' } = state;
  const unread = messages.filter(({ at }) => at > read_until);
  if (unread.length > 0) {
    const last = unread[unread.length - 1].at;
    writeTask(notebook, id, name, { ...state, read_until: last });
  }
  return unread.filter(each => each.task !== name);
}

export function optionsOf(answer: IAnswer): ITasksOption[] {
  return questionRun(answer).differences ?? [];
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
  changeRun(notebook, id, run => ({
    ...run,
    differences: [
      ...(run.differences ?? []).filter(option => option.choice !== choice),
      ...options.map(option =>
        choice === undefined ? option : { ...option, choice }
      )
    ]
  }));
}

/** Each task keeps its last finding for the agent that takes it. */
export function reopenTasks(
  notebook: ISharedNotebook,
  id: string,
  names: string[],
  message: string,
  keepLimit = false
): void {
  writeMessage(notebook, id, message);
  changeRun(notebook, id, run => {
    const tasks = { ...run.tasks };
    names.forEach(name => {
      tasks[name] = reopenedState(tasks[name]);
    });
    const { task_limit, tasks_stopped, differences, ...rest } = run;
    // It is not known yet what the agents will do in these tasks.
    const known = (differences ?? [])
      .map(option => ({
        ...option,
        tasks: option.tasks.filter(name => !names.includes(name))
      }))
      .filter(option => option.tasks.length > 0);
    const left = choicesOf(known)
      .filter(each => each.options.length > 1)
      .flatMap(each => each.options);
    return {
      ...rest,
      ...(left.length > 0 ? { differences: left } : {}),
      ...(keepLimit ? { task_limit, tasks_stopped } : {}),
      tasks
    };
  });
}

function reopenedState(state: ITaskState | undefined): ITaskState {
  const last = state?.state === 'done' ? state : state?.last;
  return {
    state: 'waiting',
    ...(last?.finding ? { before: last.finding, last } : {})
  };
}

/** Let another agent take a task, which keeps its last finding. */
export function releaseTask(
  notebook: ISharedNotebook,
  id: string,
  name: string
): void {
  writeTask(notebook, id, name, reopenedState(stateOf(notebook, id, name)));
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
  writeTask(notebook, id, name, {
    ...rest,
    ...seen,
    state: 'done',
    ...(finding
      ? {
          decision: 'corrected',
          finding: oneLine(finding),
          revised: new Date().toISOString(),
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
  const { decision, before, last, settled: _, ...state } = known;
  if (last) {
    // The agent must not overwrite the restored finding.
    const isTaken = state.state === 'working' && !last.decision;
    const decided = isTaken ? { decision: 'agreed' as const } : {};
    writeTask(notebook, id, name, { ...last, ...decided });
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

/** An agent that did nothing for this long has probably stopped. */
const SILENT_AFTER = 10 * 60_000;

/** `lastSign` is when the agent last called a tool. */
export function isSilent(
  { state, started }: ITask,
  lastSign = 0,
  now = Date.now()
): boolean {
  const last = Math.max(lastSign, started ? Date.parse(started) : 0);
  return state === 'working' && last > 0 && now - last > SILENT_AFTER;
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
  const look = done.filter(needsLook);
  const rest = done.filter(task => !needsLook(task));
  const areCells = splitOf(answer)?.where === 'cells';
  const paragraphs = [writeFindingsMark(answer.id)];
  if (areCells) {
    // Without a heading, the findings would belong to the last task.
    paragraphs.push('#### Findings');
  }
  const need = look.length === 1 ? 'needs' : 'need';
  const count = look.length > 0 ? `${look.length} ${need}` : 'none needs';
  // The extension hides this paragraph, because the tiles show the counts.
  paragraphs.push(
    `**${done.length} of ${tasks.length} tasks are done, and ${count} a look.**` +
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
  if (look.length > 0) {
    paragraphs.push('**To look at:**', look.map(findingLine).join('\n'));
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
      look.length > 0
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

function messageLine({ task, text }: IMessage): string {
  return `- **${escapeText(task ?? 'You')}**: ${escapeText(text)}`;
}

function findingLine(task: ITask): string {
  const { disputes, changed, finding = task.before ?? '' } = task;
  const { decision = task.last?.decision } = task;
  const notes = [
    ...(decision === 'corrected' ? ['corrected by a person'] : []),
    ...(changed ? [CHANGED[changed]] : []),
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
    .map(({ name, look, finding, assumed_differently, decision }) => [
      name,
      // R does not read True and False as logical values.
      look ? 'TRUE' : 'FALSE',
      finding ?? '',
      assumed_differently ?? '',
      decision ?? ''
    ]);
  return [
    ['task', 'needs_look', 'finding', 'assumed_differently', 'decision'],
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
  const working = tasks.filter(task => task.state === 'working');
  changeRun(notebook, id, run => ({
    ...run,
    task_limit: tasks.filter(task => task.state === 'done').length,
    tasks_stopped: true,
    tasks: {
      ...run.tasks,
      ...Object.fromEntries(
        working.map(({ name }) => [name, reopenedState(run.tasks?.[name])])
      )
    }
  }));
  return working.map(task => task.name);
}

/** The message to the agent in the chat. */
export function goOnMessage(answer: IAnswer): string {
  const waiting = readTasks(answer).filter(task => task.state === 'waiting');
  const count = waiting.length;
  const names = waiting.map(task => `"${task.name}"`).join(', ');
  const question = `"${answer.question}"`;
  const request =
    count === 1
      ? `Go on with the task ${names} of ${question}.`
      : count <= MAX_NAMED_TASKS
        ? `Go on with the tasks ${names} of ${question}.`
        : waiting.every(task => task.before)
          ? `Do ${count} tasks of ${question} again.`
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
  return /\btask\b/.test(code) ? `task = "${name}"\n${code}` : code;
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
