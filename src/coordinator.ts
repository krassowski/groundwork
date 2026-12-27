import type { ISharedNotebook } from '@jupyter/ydoc';
import { PathExt } from '@jupyterlab/coreutils';
import type { INotebookContent, IOutput } from '@jupyterlab/nbformat';
import type { NotebookPanel } from '@jupyterlab/notebook';
import type { Contents } from '@jupyterlab/services';
import type { Throttler } from '@lumino/polling';
import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import type { IAnswer } from './cells';
import { newsOf, readAnswers, resultHash } from './cells';
import { pathBeside } from './closedNotebooks';
import type { IActivity, ISplit, TasksWhere } from './format';
import { oneLine, taskId, parseTaskId, usedOption } from './format';
import { requireTrustedTasks, TrustedCode } from './hiddenCode';
import { errorOf, hasText, textOf } from './outputs';
import { PerNotebook } from './perNotebook';
import type { ITask, ITasksChoice, ISplitRequest } from './tasks';
import {
  assumedIn,
  DECIDED,
  disputesIn,
  findingsTable,
  isHeld,
  lastOutputs,
  lastRunIn,
  noteFindingsRead,
  notTaken,
  outputsHere,
  workLimitsOf,
  taskNotebook,
  questionToReplace,
  readTasks,
  refuseShellNames,
  setupOf,
  splitIn,
  splitOf,
  stateOf,
  stoppedMessage,
  tablePath,
  takeMessages,
  toDoubleCheck,
  writeMessage,
  writeTask,
  writeSplit,
  writeOptions
} from './tasks';
import { saveDocument } from './saving';
import { throttled } from './throttled';

export interface IAssignment {
  task: string;
  instructions: string;
  assumes: string[];
  /** Not set when the cells of the task are below the question. */
  notebook?: string;
  /** Only set when the cells of the task are below the question. */
  task_id?: string;
  setup?: string;
  earlier_finding?: string;
  messages: string[];
}

/** The agent has to wait until the person decides about the other tasks. */
export interface IHeld {
  held: true;
  halted?: true;
}

export interface ISplitResult {
  question_id: string;
  notebook: string;
  where: TasksWhere;
  /** Only set when each task has a notebook. */
  folder?: string;
  /** The path of the table, from the folder of the notebook. */
  findings: string;
  tasks: number;
  /** How many tasks agents do before the person decides about the others. */
  first_tasks?: number;
}

export interface IProgress {
  done: number;
  working: number;
  waiting: number;
}

export interface IFinding {
  task: string;
  finding: string;
  needs_look: boolean;
  assumed_differently?: string;
}

export interface IFindingsPage {
  findings: { task_id: string; finding: string; output: string }[];
  /** How many findings the agent has not read yet. */
  left: number;
  /** The last task of this page, when more are left. */
  after?: string;
}

/** Characters. Claude Code cuts the reply of a tool after 25,000 tokens. */
const MAX_PAGE = 36_000;

/** A notebook with the cells of more tasks is slow. */
const MAX_TASKS_AS_CELLS = 40;

export type TasksWhereSetting = 'agent' | TasksWhere;

/** What this page knows about the tasks of one notebook. */
class NotebookState {
  /** By the ID of the task. */
  activity = new Map<string, IActivity>();
  /** By the ID of the question, like `writes`. */
  savers = new Map<string, Throttler>();
  /** The last write of each table, which does not reject. */
  writes = new Map<string, Promise<void>>();
}

export class Coordinator {
  constructor(private _options: Coordinator.IOptions) {
    this._trusted = _options.trusted ?? new TrustedCode();
  }

  get activityChanged(): ISignal<this, void> {
    return this._activityChanged;
  }

  /** Only what this browser tab has seen. */
  activity(
    notebook: ISharedNotebook,
    question: string,
    name: string
  ): IActivity | undefined {
    const { activity } = this._states.of(notebook);
    return activity.get(taskId({ question, name }));
  }

  noteActivity(
    notebook: ISharedNotebook,
    question: string,
    name: string,
    what: IActivity['what']
  ): void {
    const { activity } = this._states.of(notebook);
    activity.set(taskId({ question, name }), { what, at: Date.now() });
    this._activityChanged.emit();
  }

  /** Throws an error when the person stopped or has not read the question. */
  requireGoingOn(panel: NotebookPanel, question: string, name: string): void {
    const answer = this._requireTrusted(panel, question);
    const isWaiting = requireTask(answer, name).state === 'waiting';
    if (isWaiting && workLimitsOf(answer).halted) {
      throw new Error(stoppedMessage(answer));
    }
  }

  private _requireTrusted(panel: NotebookPanel, id: string): IAnswer {
    const answer = requireSplit(panel, id);
    requireTrustedTasks(this._trusted, panel, answer);
    return answer;
  }

  async split(
    panel: NotebookPanel,
    request: ISplitRequest
  ): Promise<ISplitResult> {
    refuseShellNames(request.setup);
    const here = panel.context.localPath;
    const where = await this._where(panel, request);
    const { sharedModel } = panel.content.model!;
    const replaced = questionToReplace(sharedModel, request)?.record.split;
    const folder = await this._place(here, request.folder, where, replaced);
    const first = this._options.firstTasks?.() ?? 0;
    const written = { ...request, where };
    const answer = writeSplit(sharedModel, written, folder, first);
    this._trusted.noteWritten(panel, {
      id: answer.id,
      assumes: assumedIn(written),
      split: splitIn(written, folder)
    });
    await saveDocument(panel.context);
    const { limit } = workLimitsOf(answer);
    return {
      question_id: answer.id,
      notebook: here,
      where,
      ...(where === 'notebooks' ? { folder } : {}),
      findings: tablePath(answer),
      tasks: readTasks(answer).length,
      ...(limit === undefined ? {} : { first_tasks: limit })
    };
  }

  /** Without a name, the next task that waits. */
  async next(
    panel: NotebookPanel,
    id: string,
    name?: string,
    agent?: string
  ): Promise<IAssignment | IHeld | null> {
    const { sharedModel } = panel.content.model!;
    const answer = this._requireTrusted(panel, id);
    const tasks = readTasks(answer);
    const task = name
      ? requireTask(answer, name)
      : tasks.find(each => each.state === 'waiting');
    if (!task) {
      return null;
    }
    if (task.state === 'done') {
      const by = task.decision
        ? `the person ${DECIDED[task.decision]} it`
        : 'it is done';
      throw new Error(
        `The task "${task.name}" has a finding, and ${by}: "${task.finding}". Only the person can ask for it again.`
      );
    }
    if (task.state === 'waiting' && isHeld(answer)) {
      const { halted } = workLimitsOf(answer);
      return { held: true, ...(halted ? { halted } : {}) };
    }
    const { before, last } = task;
    const known = stateOf(sharedModel, id, task.name);
    writeTask(sharedModel, id, task.name, {
      state: 'working',
      started: new Date().toISOString(),
      ...(agent ? { agent } : {}),
      ...(before ? { before } : {}),
      ...(last ? { last } : {})
    });
    this.noteActivity(sharedModel, id, task.name, 'started');
    this.saveTable(panel, id);
    const { instructions, setup } = splitOf(answer)!;
    let place: Pick<IAssignment, 'notebook' | 'task_id'>;
    try {
      place = task.notebook
        ? { notebook: await this._taskNotebook(panel, answer, task) }
        : { task_id: taskId({ question: id, name: task.name }) };
    } catch (reason) {
      writeTask(sharedModel, id, task.name, known ?? { state: 'waiting' });
      throw reason;
    }
    const { note } = workLimitsOf(answer);
    return {
      task: task.name,
      instructions:
        instructions.replace(/\{task\}/g, () => task.name) +
        (note ? `\n\nThe person adds: ${note}` : ''),
      assumes: answer.record.assumes.map(
        each => each.options[usedOption(each)].text
      ),
      ...place,
      ...(setup ? { setup: setupOf(setup, task.name) } : {}),
      ...(before ? { earlier_finding: before } : {}),
      messages: this.messages(panel, id, task.name)
    };
  }

  /** Creates the notebook when it does not exist. */
  private async _taskNotebook(
    panel: NotebookPanel,
    answer: IAnswer,
    task: ITask
  ): Promise<string> {
    const here = panel.context.localPath;
    const path = pathBeside(here, task.notebook!);
    if (!(await this._exists(path))) {
      const metadata = panel.content.model!.sharedModel.getMetadata();
      const parent = PathExt.basename(here);
      const content = taskNotebook(answer, task, parent, metadata);
      await this._options.contents.save(path, {
        type: 'notebook',
        format: 'json',
        content
      });
      this._trusted.noteFile(content);
    }
    return path;
  }

  /** The findings for an agent that double-checks them, from the first one or after a task. */
  async findings(
    panel: NotebookPanel,
    id: string,
    after?: string
  ): Promise<IFindingsPage> {
    const { sharedModel } = panel.content.model!;
    const answer = requireSplit(panel, id);
    const tasks = readTasks(answer);
    const last = after && requireTask(answer, after).name;
    const start = last ? tasks.findIndex(({ name }) => name === last) + 1 : 0;
    const next = toDoubleCheck(tasks.slice(start));
    const read: ITask[] = [];
    const findings: IFindingsPage['findings'] = [];
    let size = 0;
    let taken = 0;
    for (const task of next) {
      const place = { question: id, name: task.name };
      const outputs = task.notebook
        ? await this.outputs(panel, task).catch(reason => {
            console.error(`${task.notebook} was not read.`, reason);
            return [];
          })
        : outputsHere(sharedModel, place).outputs;
      const page = {
        task_id: taskId(place),
        finding: task.finding!,
        output: textOf(outputs)
      };
      size += page.finding.length + page.output.length;
      if (findings.length > 0 && size > MAX_PAGE) {
        break;
      }
      taken += 1;
      if (hasText(outputs)) {
        findings.push(page);
        read.push(task);
      }
    }
    if (read.length > 0) {
      noteFindingsRead(sharedModel, id, read);
    }
    const left = next.length - taken;
    return {
      findings,
      left,
      ...(left > 0 ? { after: next[taken - 1].name } : {})
    };
  }

  /** Refuses a finding that the cells of the task do not show. */
  async finish(
    panel: NotebookPanel,
    id: string,
    { task: named, finding, needs_look, assumed_differently }: IFinding
  ): Promise<IProgress & { notebook: string | null; messages: string[] }> {
    const answer = this._requireTrusted(panel, id);
    const task = requireTask(answer, named);
    const { name } = task;
    if (task.decision) {
      throw new Error(
        `The person ${DECIDED[task.decision]} the finding of "${name}": "${task.finding}". If it is wrong, write to the others with tell_others.`
      );
    }
    if (task.state === 'waiting') {
      throw new Error(notTaken(answer, task));
    }
    const notebook = task.notebook
      ? pathBeside(panel.context.localPath, task.notebook)
      : null;
    const { outputs, ranAt } = await this._work(panel, id, name, notebook);
    const how = notebook
      ? `answer_in_notebook in ${notebook}`
      : `answer_in_notebook(task="${taskId({ question: id, name })}")`;
    if (task.started && ranAt && ranAt < task.started) {
      throw new Error(
        `No code has run since you took the task "${name}". Write your work with ${how} first.`
      );
    }
    if (outputs.length === 0) {
      throw new Error(
        `The task "${name}" has no answer with an output yet. Write one with ${how} first.`
      );
    }
    const error = errorOf(outputs);
    if (error && !needs_look) {
      throw new Error(
        `The code of the task "${name}" failed: ${error.split('\n').pop()} Correct it with ${how}. If you cannot, call finish_task again with needs_look=true.`
      );
    }
    const { sharedModel } = panel.content.model!;
    writeTask(sharedModel, id, task.name, {
      state: 'done',
      result: resultHash(outputs),
      ...(notebook && ranAt ? { ran: ranAt } : {}),
      finding: oneLine(finding),
      look: needs_look,
      agent: task.agent,
      started: task.started,
      at: new Date().toISOString(),
      read_until: task.read_until,
      ...(assumed_differently?.trim()
        ? { assumed_differently: oneLine(assumed_differently) }
        : {})
    });
    this.noteActivity(sharedModel, id, name, 'finished');
    const tasks = readTasks(requireSplit(panel, id));
    const count = (state: ITask['state']): number =>
      tasks.filter(each => each.state === state).length;
    const progress = {
      notebook,
      messages: this.messages(panel, id, name),
      done: count('done'),
      working: count('working'),
      waiting: count('waiting')
    };
    if (progress.done === tasks.length) {
      // The code of the next answer can read the table.
      await this._writeTable(panel, id);
    } else {
      this.saveTable(panel, id);
    }
    return progress;
  }

  /** Record what changed in the notebook of a task since its finding. */
  async checkTaskNotebook(
    panel: NotebookPanel,
    id: string,
    name: string
  ): Promise<void> {
    const { sharedModel } = panel.content.model!;
    const task = requireTask(requireSplit(panel, id), name);
    if (!task.notebook || task.state !== 'done') {
      return;
    }
    const path = pathBeside(panel.context.localPath, task.notebook);
    const content = await this._options.read(path);
    const state = stateOf(sharedModel, id, name);
    if (panel.isDisposed || state?.state !== 'done') {
      return;
    }
    const ran = lastRunIn(content);
    const news = newsOf(state, {
      outputs: lastOutputs(content),
      ran,
      disputes: disputesIn(content)
    });
    const known = state.news ?? { disputes: [] };
    const isKnown = JSON.stringify(news) === JSON.stringify(known);
    if (!isKnown || ran !== state.ran) {
      writeTask(sharedModel, id, name, { ...state, news, ran });
    }
  }

  /** Waits until the code of the task has ended. */
  private async _work(
    panel: NotebookPanel,
    question: string,
    name: string,
    notebook: string | null
  ): Promise<{ outputs: IOutput[]; ranAt?: string }> {
    if (notebook) {
      const content = await this._options.read(notebook);
      return { outputs: lastOutputs(content), ranAt: lastRunIn(content) };
    }
    const place = { question, name };
    await this._options.finished?.(panel, taskId(place));
    return outputsHere(panel.content.model!.sharedModel, place);
  }

  /** Returns the messages that the agent has not read yet. */
  tell(
    panel: NotebookPanel,
    id: string,
    { task, text }: { task: string; text: string }
  ): string[] {
    if (this._options.canTell?.() === false) {
      throw new Error(
        'The person turned off messages between agents. Do your task without them.'
      );
    }
    const { name } = requireTask(this._requireTrusted(panel, id), task);
    const { sharedModel } = panel.content.model!;
    writeMessage(sharedModel, id, text, name);
    this.noteActivity(sharedModel, id, name, 'told');
    this.saveTable(panel, id);
    return this.messages(panel, id, name);
  }

  messages(panel: NotebookPanel, id: string, task: string): string[] {
    const { sharedModel } = panel.content.model!;
    return takeMessages(sharedModel, id, task).map(
      each => `${each.task ?? 'The person'}: ${each.text}`
    );
  }

  /** Each task can be in only one of the options. */
  showDifferences(
    panel: NotebookPanel,
    id: string,
    { choice, options }: ITasksChoice
  ): void {
    const answer = requireSplit(panel, id);
    const read = options.map(({ text, tasks }) => ({
      text: oneLine(text),
      tasks: tasks.map(each => requireTask(answer, each).name)
    }));
    const named = read.flatMap(option => option.tasks);
    if (new Set(named).size < named.length) {
      throw new Error('A task is in two options. Put each task in only one.');
    }
    const left = readTasks(answer)
      .filter(({ state, name }) => state === 'done' && !named.includes(name))
      .map(task => task.name);
    if (left.length > 0) {
      throw new Error(
        `These tasks are in no option: ${left.join(', ')}. Put each in the option that its agent chose, or add an option for it.`
      );
    }
    const { sharedModel } = panel.content.model!;
    writeOptions(sharedModel, id, {
      ...(choice?.trim() ? { choice: oneLine(choice) } : {}),
      options: read
    });
    this.saveTable(panel, id);
  }

  /** Empty for a task whose cells are below the question. */
  async outputs(panel: NotebookPanel, task: ITask): Promise<IOutput[]> {
    if (!task.notebook) {
      return [];
    }
    const path = pathBeside(panel.context.localPath, task.notebook);
    return lastOutputs(await this._options.read(path));
  }

  /** Save the findings and the question, at most every 2 seconds. */
  saveTable(panel: NotebookPanel, id: string): void {
    const { savers } = this._states.of(panel.content.model!.sharedModel);
    let saver = savers.get(id);
    if (!saver) {
      saver = throttled(() => this._writeTable(panel, id), 2000);
      savers.set(id, saver);
    }
    void saver.invoke();
  }

  private _writeTable(panel: NotebookPanel, id: string): Promise<void> {
    const write = async (): Promise<void> => {
      if (panel.isDisposed) {
        return;
      }
      const answer = requireSplit(panel, id);
      const path = pathBeside(panel.context.localPath, tablePath(answer));
      await this._requireTable(path);
      await this._options.contents.save(path, {
        type: 'file',
        format: 'text',
        content: findingsTable(readTasks(answer))
      });
    };
    const { writes } = this._states.of(panel.content.model!.sharedModel);
    const written = (writes.get(id) ?? Promise.resolve())
      .then(write)
      .catch(reason => {
        console.error('The findings were not saved.', reason);
      });
    writes.set(id, written);
    void written
      .then(() => saveDocument(panel.context))
      .catch(reason => {
        console.error('The question was not saved.', reason);
      });
    return written;
  }

  /** The notebook gives the name of the file, which can be data of the person. */
  private async _requireTable(path: string): Promise<void> {
    if (!(await this._exists(path))) {
      return;
    }
    const { content } = await this._options.contents.get(path, {
      type: 'file',
      format: 'text',
      content: true
    });
    const [header] = findingsTable([]).split('\n');
    if (!(content as string).startsWith(header)) {
      throw new Error(`${path} is not a table of findings.`);
    }
  }

  /** Throws an error that tells the agent what it can choose. */
  private async _where(
    panel: NotebookPanel,
    { where = 'notebooks', tasks }: ISplitRequest
  ): Promise<TasksWhere> {
    const wanted = this._options.where?.() ?? 'agent';
    const language = (await this._options.language?.(panel)) ?? 'python';
    const canBeCells = language === 'python';
    if (where === 'cells' && wanted === 'notebooks') {
      throw new Error(
        'The person wants a notebook for each task. Call again with where="notebooks", and with a setup that runs in the new folder.'
      );
    }
    if (where === 'cells' && !canBeCells) {
      throw new Error(
        `Tasks can be cells only with a Python kernel, and this notebook has ${language}. Call again with where="notebooks", and with a setup that runs in the new folder.`
      );
    }
    if (
      where === 'cells' &&
      wanted === 'agent' &&
      tasks.length > MAX_TASKS_AS_CELLS
    ) {
      throw new Error(
        `The cells of ${tasks.length} tasks are too many for one notebook. Call again with where="notebooks", and with a setup that runs in the new folder.`
      );
    }
    if (where === 'notebooks' && wanted === 'cells' && canBeCells) {
      throw new Error(
        'The person wants the tasks as cells of this notebook. Call again with where="cells". The setup then runs in the folder of the notebook, with its variables.'
      );
    }
    return where;
  }

  /** The name of a new folder or table, or of the empty one of the replaced question. */
  private async _place(
    notebook: string,
    name: string,
    where: TasksWhere,
    replaced?: ISplit
  ): Promise<string> {
    const words = name.match(/[\p{L}\p{N}_-]+/gu)?.join('-') || 'tasks';
    if (
      replaced?.folder === words &&
      replaced.where === where &&
      (where === 'cells' || (await this._isEmpty(pathBeside(notebook, words))))
    ) {
      return words;
    }
    for (let number = 1; ; number++) {
      const place = number > 1 ? `${words}-${number}` : words;
      const file = where === 'cells' ? `${place}.csv` : place;
      const path = pathBeside(notebook, file);
      if (!(await this._exists(path))) {
        await this._options.contents.save(
          path,
          where === 'cells'
            ? { type: 'file', format: 'text', content: findingsTable([]) }
            : { type: 'directory' }
        );
        return place;
      }
    }
  }

  private async _isEmpty(folder: string): Promise<boolean> {
    if (!(await this._exists(folder))) {
      return false;
    }
    const { content } = await this._options.contents.get(folder);
    return content.length === 0;
  }

  private async _exists(path: string): Promise<boolean> {
    try {
      await this._options.contents.get(path, { content: false });
      return true;
    } catch (reason) {
      if ((reason as { response?: Response }).response?.status === 404) {
        return false;
      }
      throw reason;
    }
  }

  private _activityChanged = new Signal<this, void>(this);
  private _states = new PerNotebook(() => new NotebookState());
  private _trusted: TrustedCode;
}

export namespace Coordinator {
  export interface IOptions {
    contents: Contents.IManager;
    read: (path: string) => Promise<INotebookContent>;
    /** Settles once the code of an answer has ended. */
    finished?: (panel: NotebookPanel, id: string) => Promise<unknown>;
    trusted?: TrustedCode;
    firstTasks?: () => number;
    canTell?: () => boolean;
    where?: () => TasksWhereSetting;
    /** Null without a kernel. */
    language?: (panel: NotebookPanel) => Promise<string | null>;
  }
}

/** Throws an error that names the split questions. */
function requireSplit(panel: NotebookPanel, id: string): IAnswer {
  const answers = readAnswers(panel.content.model!.sharedModel).filter(splitOf);
  const answer = answers.find(each => each.id === id);
  if (!answer) {
    const known = answers.map(each => `${each.id} (${each.question})`);
    throw new Error(
      `No split question has the ID "${id}" in ${panel.context.localPath}. ` +
        (known.length ? `It has: ${known.join(', ')}` : 'It has none.')
    );
  }
  return answer;
}

/** Also takes the ID of the task. */
function requireTask(answer: IAnswer, named: string): ITask {
  const place = parseTaskId(named);
  const name = place?.question === answer.id ? place.name : named;
  const task = readTasks(answer).find(each => each.name === name);
  if (!task) {
    throw new Error(
      `The question has no task "${name}". Call next_task to get one.`
    );
  }
  return task;
}
