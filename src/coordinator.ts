import type { ISharedNotebook } from '@jupyter/ydoc';
import { PathExt } from '@jupyterlab/coreutils';
import type { ICell, INotebookContent, IOutput } from '@jupyterlab/nbformat';
import type { NotebookPanel } from '@jupyterlab/notebook';
import type { Contents } from '@jupyterlab/services';
import type { Throttler } from '@lumino/polling';
import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import type { IAnswer } from './cells';
import { findAnswer, newsOf, readAnswers, resultHash } from './cells';
import { pathBeside } from './closedNotebooks';
import type {
  IActivity,
  INamedTasks,
  ISplit,
  ITaskState,
  Level,
  TasksWhere
} from './format';
import {
  METADATA_KEY,
  oneLine,
  taskId,
  parseTaskId,
  usedOption
} from './format';
import { errorOf, hasText, textOf } from './outputs';
import { PerNotebook } from './perNotebook';
import { reasonFrom, StuckError } from './stuck';
import type { ITask, ITasksChoice, ISplitRequest } from './tasks';
import {
  DECIDED,
  disputesIn,
  endOfTurn,
  findingsTable,
  isHeld,
  lastOutputs,
  lastRunIn,
  markStuck,
  namesRead,
  noteFindingsRead,
  noteTold,
  notTaken,
  outputsHere,
  ownName,
  pastWork,
  workLimitsOf,
  taskNotebook,
  taskOfAgent,
  questionToReplace,
  readTasks,
  refuseShellNames,
  refuseTaskVariable,
  isUnrated,
  setupOf,
  splitOf,
  stateOf,
  tablePath,
  takenByName,
  takenMessage,
  takeMessages,
  toDoubleCheck,
  unmarkStuck,
  writeLevels,
  writeMessage,
  writeTask,
  writeSplit,
  writeOptions
} from './tasks';
import { saveDocument } from './saving';
import { throttled } from './throttled';

export interface IAssignment {
  task: string;
  /** The name for the calls of the agent, such as `Chile~2`, when another one had the task before. */
  own_name?: string;
  instructions: string;
  assumes: string[];
  /** Not set when the cells of the task are below the question. */
  notebook?: string;
  /** Only set when the cells of the task are below the question. */
  task_id?: string;
  setup?: string;
  earlier_finding?: string;
  /** The notebook with the cells of an agent that the person stopped. */
  earlier_cells?: string;
  messages: string[];
  /** Not set when the person turned off messages between agents. */
  can_tell?: true;
}

/** No task waits, but the question is not complete. */
export interface IOnlyStuck {
  /** How many tasks are stuck. */
  stuck: number;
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
  /** Their agents cannot go on without the person. */
  stuck: number;
  /** Nobody works on these tasks until the person resumes them. */
  stopped: number;
  waiting: number;
  /** The findings that an agent has to compare. */
  unrated: number;
}

/** What an agent gives after it compared the findings, by the names of the tasks. */
export interface IRating {
  critical: string[];
  look: string[];
  note: string[];
  why: string;
}

export interface IFinished extends IProgress {
  name: string;
  notebook: string | null;
  messages: string[];
}

export interface IFinding extends INamedTasks {
  task: string;
  finding: string;
  /** The agent cannot do the task, and the finding is the reason. */
  stuck?: boolean;
  needs_look: boolean;
  assumed_differently?: string;
}

export interface INewMessage extends INamedTasks {
  task: string;
  text: string;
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
  /** For the tables of findings, by the ID of the question, like the other two. */
  savers = new Map<string, Throttler>();
  /** For the notebook with the question. */
  notebookSavers = new Map<string, Throttler>();
  /** The last write of each table, which does not reject. */
  writes = new Map<string, Promise<void>>();
}

export class Coordinator {
  constructor(private _options: Coordinator.IOptions) {}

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

  /**
   * Runs what an agent asks for. The notebook shows when only the person can let
   * the agent of a task go on, until one of its calls works.
   */
  async follow<T>(
    /** The notebook and the ID of the question. Undefined without a task. */
    place: { panel: NotebookPanel; id: string; task: string } | undefined,
    work: () => Promise<T>
  ): Promise<T> {
    if (!place) {
      return work();
    }
    const { panel, id, task: name } = place;
    const { sharedModel } = panel.content.model!;
    const before = stateOf(sharedModel, id, name);
    /** Undefined when another agent has the task by now. */
    const own = (): ITaskState | undefined => {
      const now = panel.isDisposed ? undefined : stateOf(sharedModel, id, name);
      return now?.started === before?.started ? now : undefined;
    };
    try {
      const result = await work();
      if (own()?.state === 'stuck') {
        unmarkStuck(sharedModel, id, name);
        this.saveTable(panel, id);
      }
      return result;
    } catch (reason) {
      if (reason instanceof StuckError && own()) {
        this._markStuck(panel, id, name, reason.message);
      }
      throw reason;
    }
  }

  private _markStuck(
    panel: NotebookPanel,
    id: string,
    name: string,
    message: string
  ): void {
    const { notebook } = requireTask(requireSplit(panel, id), name);
    const path = notebook && pathBeside(panel.context.localPath, notebook);
    const { sharedModel } = panel.content.model!;
    markStuck(sharedModel, id, name, reasonFrom(message, path));
    this.saveTable(panel, id);
  }

  /** Throws an error when the agent has to end its turn. */
  requireGoingOn(panel: NotebookPanel, question: string, name: string): void {
    const answer = requireSplit(panel, question);
    const reason = endOfTurn(answer, requireTask(answer, name));
    if (reason) {
      throw new Error(reason);
    }
  }

  /** After the agent of a task that the person stopped got the message. */
  noteTold(panel: NotebookPanel, question: string, name: string): void {
    noteTold(panel.content.model!.sharedModel, question, name);
    this.saveTable(panel, question);
  }

  /** The error is what the agent gets, so it knows after this that it is stopped. */
  private _endTurn(panel: NotebookPanel, answer: IAnswer, task: ITask): void {
    const reason = endOfTurn(answer, task);
    if (task.state === 'stopped') {
      this.noteTold(panel, answer.id, task.name);
    }
    if (reason) {
      throw new Error(reason);
    }
  }

  async split(
    panel: NotebookPanel,
    request: ISplitRequest
  ): Promise<ISplitResult> {
    const language = (await this._options.language?.(panel)) ?? 'python';
    refuseShellNames(request.setup);
    refuseTaskVariable(request.setup, language);
    const here = panel.context.localPath;
    const where = this._where(request, language);
    const { sharedModel } = panel.content.model!;
    const replaced = questionToReplace(sharedModel, request)?.record.split;
    const folder = await this._place(here, request.folder, where, replaced);
    const first = this._options.firstTasks?.() ?? 0;
    const written = { ...request, where };
    const answer = writeSplit(sharedModel, written, folder, first);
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

  /** Without a name, the next task that waits. What the person asked for goes first. */
  async next(
    panel: NotebookPanel,
    id: string,
    name?: string,
    agent?: string
  ): Promise<IAssignment | IHeld | IOnlyStuck | null> {
    const { sharedModel } = panel.content.model!;
    const answer = requireSplit(panel, id);
    const tasks = readTasks(answer);
    const waiting = tasks.filter(each => each.state === 'waiting');
    const task = name
      ? requireTask(answer, name)
      : (waiting.find(({ wanted }) => wanted) ?? waiting[0]);
    if (!task) {
      const stuck = tasks.filter(each => each.state === 'stuck').length;
      return stuck > 0 ? { stuck } : null;
    }
    if (task.state === 'waiting' && !task.wanted && isHeld(answer)) {
      const { halted } = workLimitsOf(answer);
      return { held: true, ...(halted ? { halted } : {}) };
    }
    if (task.state === 'waiting' && task.taken_away && name) {
      throw new Error(takenByName(answer, task));
    }
    if (task.state !== 'waiting') {
      this._endTurn(panel, answer, task);
    }
    if (task.state === 'done') {
      const by = task.decision
        ? `the person ${DECIDED[task.decision]} it`
        : 'it is done';
      throw new Error(
        `The task "${task.name}" has a finding, and ${by}: "${task.finding}". Only the person can ask for it again.`
      );
    }
    const known = stateOf(sharedModel, id, task.name);
    const { asked_at, before, last, resumed } = task;
    const past = pastWork(known);
    writeTask(sharedModel, id, task.name, {
      state: 'working',
      started: new Date().toISOString(),
      ...past,
      ...(agent ? { agent } : {}),
      ...(before ? { before } : {}),
      ...(last ? { last } : {}),
      ...(asked_at ? { asked_at } : {})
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
    const hasCells = resumed && (await this._hasCells(panel, id, task));
    return {
      task: task.name,
      ...(this._options.canTell?.() === false ? {} : { can_tell: true }),
      ...(past.earlier ? { own_name: ownName({ ...task, ...past }) } : {}),
      instructions:
        instructions.replace(/\{task\}/g, () => task.name) +
        (note ? `\n\nThe person adds: ${note}` : ''),
      assumes: answer.record.assumes.map(
        each => each.options[usedOption(each)].text
      ),
      ...place,
      ...(setup ? { setup: setupOf(setup, task.name) } : {}),
      ...(before ? { earlier_finding: before } : {}),
      ...(hasCells
        ? { earlier_cells: place.notebook ?? panel.context.localPath }
        : {}),
      messages: this.messages(panel, id, task.name)
    };
  }

  private async _hasCells(
    panel: NotebookPanel,
    question: string,
    { name, notebook }: ITask
  ): Promise<boolean> {
    if (!notebook) {
      const { sharedModel } = panel.content.model!;
      return findAnswer(sharedModel, taskId({ question, name })) !== undefined;
    }
    const path = pathBeside(panel.context.localPath, notebook);
    const { cells } = await this._options.read(path);
    return cells.some(isAnswerCell);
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

  /** The task, if its agent can give a finding now. */
  private _requireOpen(
    panel: NotebookPanel,
    id: string,
    named: string
  ): { answer: IAnswer; task: ITask } {
    const answer = requireSplit(panel, id);
    const task = requireTask(answer, named);
    this._endTurn(panel, answer, task);
    const { name, decision, finding, state } = task;
    if (decision) {
      throw new Error(
        `The person ${DECIDED[decision]} the finding of "${name}": "${finding}". If it is wrong, write to the others with tell_others.`
      );
    }
    if (state === 'waiting') {
      throw new Error(notTaken(answer, task));
    }
    return { answer, task };
  }

  /** Refuses a finding that the cells of the task do not show. */
  async finish(
    panel: NotebookPanel,
    id: string,
    given: IFinding
  ): Promise<IFinished> {
    const { finding, needs_look, assumed_differently } = given;
    const own = requireOwnTask(requireSplit(panel, id), given.task);
    const { task: before } = this._requireOpen(panel, id, own.name);
    const { name } = before;
    const notebook = before.notebook
      ? pathBeside(panel.context.localPath, before.notebook)
      : null;
    if (given.stuck) {
      this._markStuck(panel, id, name, finding);
      return this._finished(panel, id, name, notebook);
    }
    const { outputs, ranAt } = await this._work(panel, id, name, notebook);
    // The person can decide about the task while its code ends.
    const { answer, task } = this._requireOpen(panel, id, name);
    if (task.started !== before.started) {
      throw new Error(takenMessage(task));
    }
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
    writeTask(sharedModel, id, name, {
      state: 'done',
      result: resultHash(outputs),
      ...(notebook && ranAt ? { ran: ranAt } : {}),
      finding: oneLine(finding),
      look: needs_look,
      agent: task.agent,
      started: task.started,
      at: new Date().toISOString(),
      read_until: task.read_until,
      read_at: task.read_at,
      earlier: task.earlier,
      asked_at: task.asked_at,
      ...namesRead(answer, name, given),
      ...(assumed_differently?.trim()
        ? { assumed_differently: oneLine(assumed_differently) }
        : {})
    });
    return this._finished(panel, id, name, notebook);
  }

  private async _finished(
    panel: NotebookPanel,
    id: string,
    name: string,
    notebook: string | null
  ): Promise<IFinished> {
    const { sharedModel } = panel.content.model!;
    this.noteActivity(sharedModel, id, name, 'finished');
    const tasks = readTasks(requireSplit(panel, id));
    const count = (state: ITask['state']): number =>
      tasks.filter(each => each.state === state).length;
    const progress = {
      name,
      notebook,
      messages: this.messages(panel, id, name),
      done: count('done'),
      working: count('working'),
      stuck: count('stuck'),
      stopped: count('stopped'),
      waiting: count('waiting'),
      unrated: tasks.filter(isUnrated).length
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
    { task, text, ...named }: INewMessage
  ): string[] {
    if (this._options.canTell?.() === false) {
      throw new Error(
        'The person turned off messages between agents. Do your task without them.'
      );
    }
    const answer = requireSplit(panel, id);
    const own = requireOwnTask(answer, task);
    const { name } = own;
    this._endTurn(panel, answer, own);
    const { sharedModel } = panel.content.model!;
    writeMessage(sharedModel, id, {
      task: name,
      ...namesRead(answer, name, named),
      text
    });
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

  rate(panel: NotebookPanel, id: string, { why, ...named }: IRating): void {
    const answer = requireSplit(panel, id);
    const levels: { [task: string]: Level } = {};
    for (const level of ['critical', 'look', 'note'] as const) {
      for (const each of named[level]) {
        const { name, look } = requireTask(answer, each);
        if (!look) {
          throw new Error(
            `The finding of "${name}" was given with needs_look=false. Leave it out.`
          );
        }
        if (levels[name]) {
          throw new Error(`The task "${name}" has two levels. Give it one.`);
        }
        levels[name] = level;
      }
    }
    const left = readTasks(answer)
      .filter(({ look, name, state }) => state === 'done' && look)
      .map(({ name }) => name)
      .filter(name => !levels[name]);
    if (left.length > 0) {
      throw new Error(
        `These tasks have no level: ${left.join(', ')}. Put each into critical, look or note.`
      );
    }
    writeLevels(panel.content.model!.sharedModel, id, levels, why);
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

  /**
   * Save the notebook with a question. While agents work on its tasks, this
   * happens every 30 seconds, because JupyterLab asks about a changed file when
   * the person saves at the same moment.
   */
  saveQuestion(panel: NotebookPanel, id: string): void {
    if (panel.isDisposed) {
      return;
    }
    const save = (): Promise<void> =>
      saveDocument(panel.context).catch(reason => {
        console.error('The question was not saved.', reason);
      });
    const { sharedModel } = panel.content.model!;
    const answer = findAnswer(sharedModel, id);
    if (!answer || !hasAgentAtWork(answer)) {
      void save();
      return;
    }
    const { notebookSavers } = this._states.of(sharedModel);
    let saver = notebookSavers.get(id);
    if (!saver) {
      saver = throttled(save, 30_000);
      notebookSavers.set(id, saver);
    }
    void saver.invoke();
  }

  /** Save the findings, at most every 2 seconds, and the notebook. */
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
    void written.then(() => this.saveQuestion(panel, id));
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
  private _where(
    { where = 'notebooks', tasks }: ISplitRequest,
    language: string
  ): TasksWhere {
    const wanted = this._options.where?.() ?? 'agent';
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
}

export namespace Coordinator {
  export interface IOptions {
    contents: Contents.IManager;
    read: (path: string) => Promise<INotebookContent>;
    /** Settles once the code of an answer has ended. */
    finished?: (panel: NotebookPanel, id: string) => Promise<unknown>;
    firstTasks?: () => number;
    canTell?: () => boolean;
    where?: () => TasksWhereSetting;
    /** Null without a kernel. */
    language?: (panel: NotebookPanel) => Promise<string | null>;
  }
}

function isAnswerCell({ metadata }: ICell): boolean {
  const record = metadata[METADATA_KEY] as { answer_to?: string } | undefined;
  return record?.answer_to !== undefined;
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

function hasAgentAtWork(answer: IAnswer): boolean {
  return readTasks(answer).some(({ state }) => state === 'working');
}

/** Refuses the call of an agent that had the task before the current one. */
function requireOwnTask(answer: IAnswer, named: string): ITask {
  const task = requireTask(answer, named);
  const own = ownName(task);
  const hasAgent = task.state !== 'waiting' && !task.taken_away;
  if (hasAgent && nameIn(answer, named) !== own) {
    throw new Error(
      `The task "${task.name}" went from one agent to another. If next_task told you to name it "${own}", call again with that name. Otherwise, leave it to the other agent.`
    );
  }
  return task;
}

/** An agent can give the ID of the task in place of its name. */
function nameIn(answer: IAnswer, named: string): string {
  const place = parseTaskId(named);
  return place?.question === answer.id ? place.name : named;
}

function requireTask(answer: IAnswer, named: string): ITask {
  const name = nameIn(answer, named);
  const task = taskOfAgent(answer, name);
  if (!task) {
    throw new Error(
      `The question has no task "${name}". Call next_task to get one.`
    );
  }
  return task;
}
