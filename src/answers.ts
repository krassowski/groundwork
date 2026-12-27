import type {
  ISharedCell,
  ISharedCodeCell,
  ISharedNotebook
} from '@jupyter/ydoc';
import type { ISessionContext } from '@jupyterlab/apputils';
import type { Cell, CodeCell } from '@jupyterlab/cells';
import { PathExt } from '@jupyterlab/coreutils';
import type { IOutput } from '@jupyterlab/nbformat';
import type {
  INotebookCellExecutor,
  NotebookPanel
} from '@jupyterlab/notebook';
import type { Contents, Kernel } from '@jupyterlab/services';
import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import type { IAnswer, IClash } from './cells';
import {
  cellsBefore,
  clashesOf,
  codeAbove,
  codeRun,
  findAnswer,
  forgetSent,
  isAnswerCode,
  isEdited,
  missingFromAbove,
  newId,
  noteOnServer,
  noteSent,
  outdated,
  overwrittenSources,
  questionRun,
  ranAbove,
  readAnswers,
  resultHash,
  runsOnServer,
  sourceState,
  takeOption,
  normalizeAnswers,
  writeAnswer,
  writeCodeRun,
  writeEvidence,
  writeStopped,
  writeUndecided
} from './cells';
import { factOf } from './facts';
import {
  HiddenCodeError,
  requireTrustedTasks,
  TrustedCode
} from './hiddenCode';
import { PerNotebook } from './perNotebook';
import { renderQuestion, cellTypedIn } from './follow';
import {
  ClosedNotebookAnswers,
  pathBeside,
  linkToClosedAnswer
} from './closedNotebooks';
import type {
  IAnswerLink,
  IAssumption,
  IDispute,
  IEvidence,
  IMessage,
  ITaskKey,
  ITasksOption
} from './format';
import {
  answerKey,
  checkOf,
  hasCode,
  hashOf,
  isId,
  taskId,
  parseTaskId,
  parseAnswerKey,
  plainName,
  usedOption
} from './format';
import { keepOldOutputs } from './oldOutputs';
import type { IIsolatedResult, StopReason } from './kernel';
import {
  isNew,
  kernelOf,
  languageOf,
  runIsolated,
  sendIsolated,
  retryIfDropped
} from './kernel';
import { definesVariable, missingVariable } from './variables';
import { headingsRead, showCells } from './shownCells';
import { hideOtherTasks } from './taskCells';
import type { IPrintedSentence } from './outputs';
import {
  errorOf,
  hasImage,
  imagesOf,
  sentenceOf,
  textOf,
  wasInterrupted
} from './outputs';
import {
  DECIDED,
  messagesOf,
  requireTaskQuestion,
  notTaken,
  taskNamed,
  indexForTask,
  readTasks,
  refreshFindings,
  setupFor,
  optionsOf
} from './tasks';
import { isPrompt, promptFor, sentTo } from './prompt';
import type { IAnswerRequest } from './request';
import { linkOf, requireAnswer, readAssumes } from './request';
import { runToEnd } from './runToEnd';
import { saveDocument } from './saving';
import { StoppableWork } from './stoppable';
import { TaskKernel, TaskKernels } from './subshell';
import { suggestionOf } from './suggest';
import { readDisputes } from './text';

interface IEvidenceResult {
  outputs?: IOutput[];
  evidence?: string;
  fact?: string;
  against?: boolean;
  /** Whether the evidence ran after the code of the answer. */
  late?: boolean;
  error?: string;
}

export interface ICodeResult {
  message?: string;
  output: string;
  error?: string;
  images?: string[];
}

export interface IAnswerResult {
  answer_id: string;
  notebook: string;
  status: 'running' | 'done' | 'error' | 'interrupted' | 'not run';
  message?: string;
  /** Whether the code failed because the cells above have not run. */
  needs_cells_above?: boolean;
  cells: ICodeResult[];
  assumes: {
    text: string;
    evidence?: string;
    contradicted?: boolean;
    error?: string;
  }[];
}

export interface IAnswerSummary {
  answer_id: string;
  question: string;
  running: boolean;
  outdated?: string;
  code_changed_by_person?: boolean;
  assumes: string[];
  builds_on: string[];
  disputes?: IDispute[];
  tasks?: {
    task: string;
    state: string;
    finding?: string;
    /** The finding before the person corrected it or asked for it again. */
    before?: string;
    decision?: string;
    needs_look?: boolean;
    assumed_differently?: string;
    outdated?: string;
    /** Only the open ones. */
    disputes?: IDispute[];
    /** Not set when the cells of the task are below the question. */
    notebook?: string;
    task_id?: string;
  }[];
  messages?: Omit<IMessage, 'at'>[];
  options?: ITasksOption[];
  cells: { code: string; output: string; error?: string }[];
}

export interface ISuggestionSummary {
  cell_id: string;
  by?: string;
  why?: string;
  code?: string;
  state: string;
}

const STOP_REASONS: Record<StopReason, string> = {
  'no kernel':
    'The notebook has no kernel. The person has to choose one in JupyterLab.',
  'dialog open':
    'The code waits because JupyterLab shows a dialog, such as the one to choose a kernel. The person has to answer it.',
  'waits for text':
    'The kernel waits for text that the person has to type in the notebook.',
  'cell above failed':
    'A cell above the answer failed, so the code of the answer did not run.',
  'kernel stopped':
    'The kernel stopped before the code of the answer ended, so its variables are lost.',
  'hidden code':
    'The code of a cell that has to run is hidden, and it can come from another person.',
  interrupted: 'The person interrupted the code. Ask before you run it again.'
};

const CHOOSING =
  'The person chooses what to assume before the code runs. End your turn now, and read the answer later with read_answers.';
const EVIDENCE_FIRST =
  'The person chooses what to assume before the code runs, so the evidence cannot use what your cells import or define. Correct the evidence, and call again with replaces.';
const CHECK_FAILED =
  'The evidence or the holds of an assumption failed, so the person sees that it could not be checked. Correct it, and replace the answer.';
const RUN_WITHOUT_ABOVE =
  'If your code does not need the cells above, replace the answer and set run_above=false.';
const NOTEBOOK_CLOSED = 'The person closed the notebook while the code ran.';
const ANSWER_REMOVED = 'The person removed the answer from the notebook.';

const CHANGED_TASK = {
  failed: 'The code failed after this finding.',
  ran: 'The code gave a different result after this finding.'
};

const NEEDS_ANSWER = 'It needs a variable of the answer.';

const MAX_EVIDENCE_CHARACTERS = 300_000;

/** How often to look whether the server has ended a cell, in milliseconds. */
const CHECK_INTERVAL = 500;

/** Stands for the ID of code that an agent tries outside of a task. */
const TRIED = 'tried code';

export type WhenAssuming = 'go on' | 'ask first' | 'keep closed';

interface IRunOptions {
  /** By default, the cells above run first only in a new kernel. */
  runAbove?: boolean;
  /** Set when the person chooses the assumptions before the code runs. */
  evidenceOnly?: boolean;
  /** Set for a click, after which the person can read hidden code. */
  byPerson?: boolean;
}

/** Returns null when the evidence cannot run. */
type EvidenceRunner = (
  code: string,
  check?: string
) => Promise<IIsolatedResult> | null;

/** Resolves to false when the code raised an error. */
type RunCell = (cell: Cell) => Promise<boolean>;

interface IRunCellsOptions {
  runCell?: RunCell;
  /** Whether another answer needs what the cells set. */
  isSource?: boolean;
  signal?: AbortSignal;
}

type IRunAboveOptions = Pick<IRunOptions, 'byPerson'> & {
  signal?: AbortSignal;
};

interface IAbove {
  failed: ISharedCodeCell | null;
  skipped: boolean;
}

interface ISeenRun {
  count: number | null;
  at?: string;
}

/** An agent may change what the person decided only when the person asks for it. */
class NotAskedError extends Error {}

/** What this page knows about the answers of one notebook, by their IDs. */
class NotebookState {
  /** What the agent has to know after the code has run. */
  notes = new Map<string, string>();
  personEvidence = new Map<string, Promise<IEvidenceResult[]>>();
  /** The sentence before the answer ran again. */
  previousSentences = new Map<string, string>();
  running = new Map<string, 'waiting' | 'running'>();
  /** By the ID of the cell. */
  seenRuns = new Map<string, ISeenRun>();
  taskQueues = new Map<string, Promise<void>>();
  /** By the ID of the answer or the task, or `TRIED`. */
  work = new StoppableWork();
  /** The answers that ran without their evidence, which waits for a click. */
  withoutEvidence = new Set<string>();
  /** Not set until a page or an agent uses the notebook. */
  session?: ISessionContext;
}

interface IRun {
  panel: NotebookPanel;
  finished: Promise<IAnswerResult>;
}

export class Answers {
  constructor(options: Answers.IOptions) {
    this._executor = options.executor;
    this._contents = options.contents;
    this._openNotebook = options.openNotebook;
    this._foldCode = options.foldCode;
    this._marksRunsAbove = options.marksRunsAbove ?? (() => false);
    this._whenAssuming = options.whenAssuming ?? (() => 'go on');
    this._openRequest = options.openRequest ?? (() => undefined);
    this._loadChat = options.loadChat ?? (async () => undefined);
    this._tasks = options.tasks ?? new TaskKernels(() => 4);
    this._trusted = options.trusted ?? new TrustedCode();
    this._closedNotebooks = new ClosedNotebookAnswers(options.contents, () =>
      this._changed.emit()
    );
  }

  get changed(): ISignal<this, void> {
    return this._changed;
  }

  /** Settles before the code of the answer ends. */
  async write(panel: NotebookPanel, request: IAnswerRequest): Promise<string> {
    try {
      return await this._write(panel, request);
    } catch (reason) {
      if (!(reason instanceof NotAskedError)) {
        throw reason;
      }
      // After a reload, the page may not have the chat yet.
      await this._loadChat(panel);
      return this._write(panel, request);
    }
  }

  private async _write(
    panel: NotebookPanel,
    request: IAnswerRequest
  ): Promise<string> {
    // The notebook of a task can have no tab, and then no view watches it.
    this.watch(panel);
    const notebook = panel.content.model!.sharedModel;
    const question =
      request.task && requireTaskQuestion(notebook, request.task);
    if (question) {
      return this._writeTask(panel, question, request);
    }
    const assumes = readAssumes(request.cells, request.assumes ?? []);
    const links = await this.links(panel, request.builds_on);
    normalizeAnswers(notebook);
    const prompt = promptFor(notebook, request.replaces, request.question);
    const replaced =
      !prompt && request.replaces
        ? requireAnswer(notebook, request.replaces)
        : undefined;
    const id = prompt?.id ?? replaced?.id ?? newId();
    const openRequest = this._openRequest(panel, id);
    if (replaced) {
      refuseToOverwriteChoices(replaced, assumes, openRequest !== undefined);
    }
    // The person knows the agent by the name that the chat gives.
    const agent =
      (prompt && sentTo(prompt)?.agent) ?? openRequest?.agent ?? request.agent;
    const isAskedHere = prompt !== undefined || openRequest !== undefined;
    const asked = isAskedHere
      ? undefined
      : (replaced?.record.asked ??
        (request.replaces ? undefined : request.asked));
    const active = panel.content.activeCell?.model.id;
    // Nobody looks at the notebook of a task while its agent works.
    const undecided = request.is_task ? null : this._undecided(assumes);
    const { kept, keptText } = writeAnswer(notebook, {
      question: prompt?.question ?? request.question,
      cells: request.cells,
      record: {
        id,
        ...(agent ? { agent } : {}),
        ...(asked ? { asked } : {}),
        assumes,
        ...(links.length ? { builds_on: links } : {})
      },
      // Folded code hides the choice of the agent until the person chooses.
      fold: this._foldCode() || Boolean(undecided?.length)
    });
    const place = panel.content.widgets.findIndex(
      cell => cell.model.id === active
    );
    if (place !== -1) {
      panel.content.activeCellIndex = place;
    }
    this._trusted.noteWritten(panel, { id, assumes }, request.cells);
    const state = this._states.of(notebook);
    state.previousSentences.delete(id);
    const notes = [
      ...(kept
        ? [
            `The person had written or changed ${kept} of the cells that you replaced. They stay below the answer as cells of the person.`
          ]
        : []),
      ...(keptText
        ? [
            'The person had written in the text that you replaced. Their words stay in a cell below the answer.'
          ]
        : []),
      ...clashNotes(clashesOf(notebook, id))
    ];
    state.notes.set(id, notes.join(' '));
    renderQuestion(panel, id);
    if (undecided) {
      writeUndecided(notebook, id, undecided);
    }
    this._start(panel, id, {
      runAbove: request.run_above,
      evidenceOnly: undecided !== null
    });
    return id;
  }

  private _writeTask(
    panel: NotebookPanel,
    question: IAnswer,
    request: IAnswerRequest
  ): string {
    const id = request.task!;
    const notebook = panel.content.model!.sharedModel;
    const place = parseTaskId(id)!;
    const setup = this._setupFor(panel, question, place);
    const cells = [...(setup ? [setup] : []), ...request.cells];
    const assumes = readAssumes(cells, request.assumes ?? []);
    const old = findAnswer(notebook, id);
    const state = taskNamed(notebook, place.question, place.name)!;
    const openRequest = this._openRequest(panel, id);
    const isAsked = openRequest !== undefined;
    if (state.state === 'waiting' && !isAsked) {
      throw new NotAskedError(notTaken(question, state));
    }
    if (state.decision && !isAsked) {
      throw new NotAskedError(
        `The person ${DECIDED[state.decision]} the finding of "${place.name}", so its cells stay. Only the person can ask for it again.`
      );
    }
    if (old && !state.before && !isAsked) {
      refuseToOverwriteChoices(old, assumes, false);
      if (old.code.some(isEdited)) {
        throw new NotAskedError(
          `The person changed the code of "${place.name}". Use suggest_change for its cells instead.`
        );
      }
    }
    const agent = openRequest?.agent ?? state.agent ?? request.agent;
    writeAnswer(notebook, {
      question: place.name,
      cells,
      record: { id, ...(agent ? { agent } : {}), assumes, task: place },
      fold: this._foldCode(),
      index: indexForTask(notebook, question, place.name)
    });
    hideOtherTasks(panel);
    this._trusted.noteWritten(panel, { id, assumes }, cells);
    this._states.of(notebook).previousSentences.delete(id);
    renderQuestion(panel, id);
    this._start(panel, id, {});
    return id;
  }

  links(panel: NotebookPanel, ids: string[] = []): Promise<IAnswerLink[]> {
    return Promise.all(ids.map(id => this._link(panel, id)));
  }

  finished(panel: NotebookPanel, id: string): Promise<unknown> {
    const run = this._runs.get(answerKey(pathOf(panel), id));
    return run?.finished ?? Promise.resolve();
  }

  /** For an answer that did not run on this page. Waits while the server runs it. */
  async waitForServer(
    notebook: ISharedNotebook,
    path: string,
    id: string,
    milliseconds: number
  ): Promise<IAnswerResult> {
    const end = Date.now() + milliseconds;
    while (this.isRunning(notebook, requireAnswer(notebook, id))) {
      if (Date.now() >= end) {
        const result = resultOf(path, requireAnswer(notebook, id));
        return { ...result, status: 'running' };
      }
      await sleep(CHECK_INTERVAL);
    }
    if (requireAnswer(notebook, id).code.some(runsOnServer)) {
      // The kernel is idle a moment before the server notes the end.
      await sleep(CHECK_INTERVAL);
    }
    return resultOf(path, requireAnswer(notebook, id));
  }

  /** Null when the answer has not run in this tab. */
  async wait(
    path: string,
    id: string,
    milliseconds: number
  ): Promise<IAnswerResult | null> {
    const run = this._runs.get(answerKey(path, id));
    if (!run) {
      return null;
    }
    const late = new Promise<null>(resolve => {
      setTimeout(() => resolve(null), milliseconds);
    });
    const result = await Promise.race([run.finished, late]);
    if (result) {
      return result;
    }
    const answer = currentAnswer(run.panel, id);
    return answer
      ? { ...resultOf(pathOf(run.panel), answer), status: 'running' }
      : lostResult(run.panel, id);
  }

  suggestions(notebook: ISharedNotebook): ISuggestionSummary[] {
    return notebook.cells.flatMap(cell => {
      const suggestion = suggestionOf(cell);
      return suggestion && isId(cell.id)
        ? [
            {
              cell_id: cell.id,
              // The page does not show what the person rejected.
              ...(suggestion.rejected
                ? { state: 'the person rejected it' }
                : {
                    by: suggestion.by,
                    why: suggestion.why,
                    code: suggestion.code,
                    state: 'the person has not decided yet'
                  })
            }
          ]
        : [];
    });
  }

  read(notebook: ISharedNotebook, path: string): IAnswerSummary[] {
    const answers = readAnswers(notebook);
    return answers
      .filter(each => !isPrompt(each) && !each.record.task)
      .map(answer => {
        const note = this._outdatedForAgent(path, notebook, answer, answers);
        const disputes = readDisputes(answer.cell.getSource());
        return {
          answer_id: answer.id,
          question: answer.question,
          running: this.isRunning(notebook, answer),
          ...(note ? { outdated: note } : {}),
          ...(answer.code.some(isEdited)
            ? { code_changed_by_person: true }
            : {}),
          assumes: assumptionTexts(answer),
          builds_on: (answer.record.builds_on ?? []).map(link =>
            link.notebook ? `${link.notebook}#${link.id}` : link.id
          ),
          ...(disputes.length > 0 ? { disputes } : {}),
          ...tasksForAgent(answer),
          cells: answer.code.map(cell => ({
            code: cell.getSource(),
            ...outputOf(cell)
          }))
        };
      });
  }

  /** The assumptions to choose, or null when the code runs without waiting. */
  private _undecided(assumes: IAssumption[]): string[] | null {
    const level = this._whenAssuming();
    const open = assumes
      .filter(each => each.options.some((_, i) => i > 0 && hasCode(each, i)))
      .map(each => each.options[0].text);
    if (level === 'go on' || open.length === 0) {
      return null;
    }
    return level === 'keep closed' ? open : [];
  }

  private _outdatedForAgent(
    path: string,
    notebook: ISharedNotebook,
    answer: IAnswer,
    answers: IAnswer[]
  ): string | null {
    if (this.isRunning(notebook, answer)) {
      return null;
    }
    if (questionRun(answer).undecided) {
      return CHOOSING;
    }
    const stopReason = this.stopReason(answer);
    if (stopReason) {
      return STOP_REASONS[stopReason];
    }
    const reason = this._outdatedIn(path, notebook, answer, answers);
    switch (reason?.kind) {
      case 'not run':
        return 'The code has not run.';
      case 'code changed':
        return 'The code has changed since it ran.';
      case 'older':
        return `It ran before the last change of an answer that it builds on: ${reason.questions.join(', ')}`;
      case 'tasks older':
        return `These tasks ran before the last change of an answer that they build on (${reason.questions.join(', ')}): ${reason.tasks.join(', ')}`;
      case 'disputed':
        return `It builds on an answer that is disputed: ${reason.questions.join(', ')}`;
      case 'data disagree':
        return `It builds on an answer whose assumption the data disagree with: ${reason.questions.join(', ')}`;
      case 'cell above':
        return 'A cell above ran after this answer.';
      default:
        return null;
    }
  }

  outdated(
    panel: NotebookPanel,
    answer: IAnswer,
    answers: IAnswer[]
  ): ReturnType<typeof outdated> {
    const { sharedModel } = panel.content.model!;
    return this._outdatedIn(pathOf(panel), sharedModel, answer, answers);
  }

  private _outdatedIn(
    here: string,
    shared: ISharedNotebook,
    answer: IAnswer,
    answers: IAnswer[]
  ): ReturnType<typeof outdated> {
    const reason = outdated(answer, answers, (notebook, id) => {
      const path = pathBeside(here, notebook);
      const open = this._openNotebook(path);
      const source = open && findAnswer(open, id);
      return source
        ? sourceState(source, readAnswers(open))
        : this._closedNotebooks.state(path, id);
    });
    // The cells of a task have copies of the variables from above.
    if (reason || answer.record.task || !this._marksRunsAbove()) {
      return reason;
    }
    return ranAbove(shared, answer) ? { kind: 'cell above' } : null;
  }

  isRunning(notebook: ISharedNotebook, { id, code }: IAnswer): boolean {
    const { running, session } = this._states.of(notebook);
    const status = session?.session?.kernel?.status;
    // A server that stopped leaves its cells as they were while they ran.
    const canRun = status === 'busy' || status === 'unknown';
    return running.has(id) || (canRun && code.some(runsOnServer));
  }

  isWaiting(notebook: ISharedNotebook, id: string): boolean {
    return this._states.of(notebook).running.get(id) === 'waiting';
  }

  stopReason(answer: IAnswer): StopReason | null {
    const stopped = questionRun(answer).code_stopped;
    return stopped && stopped in STOP_REASONS ? (stopped as StopReason) : null;
  }

  previousSentence(notebook: ISharedNotebook, id: string): string | undefined {
    return this._states.of(notebook).previousSentences.get(id);
  }

  /** Call it before this page changes the notebook. */
  watch(panel: NotebookPanel): void {
    this._trusted.watch(panel);
    const { sharedModel } = panel.context.model;
    this._states.of(sharedModel).session = panel.sessionContext;
  }

  /** After the command "Trust Notebook". */
  trustNotebook(panel: NotebookPanel): void {
    this._trusted.trustNotebook(panel);
    this._changed.emit();
  }

  /** Whether an agent wrote the answer in this browser, or the person trusts it. */
  isFromHere(panel: NotebookPanel, answer: IAnswer): boolean {
    return this._trusted.has(panel, answer);
  }

  /** Whether the evidence ran, or can run, together with the code. */
  canRunEvidence(
    panel: NotebookPanel,
    answer: IAnswer,
    assumption: IAssumption
  ): boolean {
    return this._trusted.canRunEvidence(panel, answer, assumption);
  }

  /** Whether agents can use the notebook of a task without its tab. */
  isOwnFile(panel: NotebookPanel): boolean {
    return this._trusted.isOwnFile(panel);
  }

  /** Whether the answer ran while some of its evidence waited for a click. */
  ranWithoutEvidence(panel: NotebookPanel, answer: IAnswer): boolean {
    const { withoutEvidence } = this._states.of(
      panel.content.model!.sharedModel
    );
    return (
      withoutEvidence.has(answer.id) &&
      answer.record.assumes.some(
        each => !this.canRunEvidence(panel, answer, each)
      )
    );
  }

  takeOption(
    panel: NotebookPanel,
    id: string,
    assumption: number,
    option: number
  ): boolean {
    const notebook = panel.content.model!.sharedModel;
    const answer = requireAnswer(notebook, id);
    const { undecided } = questionRun(answer);
    const runAbove = this.missesCellsAbove(panel, answer) || undefined;
    const canRun = this.isFromHere(panel, answer);
    if (
      this.isRunning(notebook, answer) ||
      !takeOption(notebook, id, assumption, option)
    ) {
      return false;
    }
    renderQuestion(panel, id);
    if (!canRun) {
      // The person has to read the new code before it runs.
      showCells(panel, answer.code);
    }
    if (undecided) {
      const { options } = answer.record.assumes[assumption];
      const rest = undecided.filter(each => each !== options[0].text);
      writeUndecided(notebook, id, rest);
    } else if (canRun) {
      this.runAgain(panel, id, runAbove);
    }
    return true;
  }

  runChosen(panel: NotebookPanel, id: string): void {
    writeUndecided(panel.content.model!.sharedModel, id, undefined);
    this._start(panel, id, { byPerson: true });
  }

  missesCellsAbove(panel: NotebookPanel, answer: IAnswer): boolean {
    const notebook = panel.content.model!.sharedModel;
    return !answer.record.task && missingFromAbove(notebook, answer).length > 0;
  }

  /** By default, the cells above run only when the answer needs them. */
  runAgain(panel: NotebookPanel, id: string, runAbove?: boolean): void {
    const answer = currentAnswer(panel, id);
    const notebook = panel.content.model?.sharedModel;
    if (!answer || !notebook || this.isRunning(notebook, answer)) {
      return;
    }
    const needsAbove =
      this.stopReason(answer) === 'cell above failed' ||
      this.missesCellsAbove(panel, answer);
    const sentence = answerSentence(answer);
    const { previousSentences } = this._states.of(notebook);
    if (sentence) {
      previousSentences.set(id, sentence);
    } else {
      previousSentences.delete(id);
    }
    this._start(panel, id, {
      runAbove: runAbove ?? (needsAbove || undefined),
      byPerson: true
    });
  }

  /** The code that stopped the answer because the page hides it. */
  hiddenCode(panel: NotebookPanel, answer: IAnswer): ISharedCodeCell[] {
    const notebook = panel.content.model!.sharedModel;
    const cells = [...cellsBefore(notebook, answer), ...answer.code];
    return this.stopReason(answer) === 'hidden code'
      ? this._trusted.hiddenCode(panel, cells)
      : [];
  }

  showHiddenCode(panel: NotebookPanel, answer: IAnswer): void {
    showCells(panel, this.hiddenCode(panel, answer));
    this._changed.emit();
  }

  /** Before code runs that is not on the page and that nobody read here. */
  private async _requireShown(
    panel: NotebookPanel,
    cells: ISharedCodeCell[],
    byPerson = false
  ): Promise<void> {
    await headingsRead(panel);
    const hidden = this._trusted.hiddenCode(panel, cells);
    if (hidden.length > 0) {
      if (byPerson) {
        // The next click runs the code, because the page then shows it.
        showCells(panel, hidden);
      }
      throw new HiddenCodeError(panel.content.model!.sharedModel, hidden);
    }
  }

  /** Runs an answer again, or all of them, and throws an error for code that did not run. */
  async runToFinish(panel: NotebookPanel, only?: string): Promise<void> {
    const { sharedModel } = panel.content.model!;
    const answers = (): IAnswer[] =>
      readAnswers(sharedModel).filter(
        ({ id, code }) => code.length > 0 && (!only || id === only)
      );
    const ids = answers().map(({ id }) => id);
    // The setup above the first answer can read a file that changed.
    ids.forEach((id, i) => this.runAgain(panel, id, i === 0 || undefined));
    await Promise.all(ids.map(id => this.finished(panel, id)));
    await saveDocument(panel.context);
    const reason = answers()
      .map(each => this.stopReason(each))
      .find(Boolean);
    if (reason) {
      throw new Error(STOP_REASONS[reason]);
    }
  }

  answerOf(panel: NotebookPanel, cell: ISharedCell): IAnswer | undefined {
    const notebook = panel.content.model!.sharedModel;
    return readAnswers(notebook).find(({ code }) =>
      code.some(each => each.id === cell.id)
    );
  }

  /** Also called when the kernel skipped the cell after an error above. */
  ranByPerson(
    panel: NotebookPanel,
    code: ISharedCodeCell,
    succeeded = true
  ): void {
    const notebook = panel.content.model!.sharedModel;
    const answer = this.answerOf(panel, code);
    if (!answer || this._states.of(notebook).running.has(answer.id)) {
      return;
    }
    if (!succeeded && code.getOutputs().length === 0) {
      this._states.of(notebook).personEvidence.delete(answer.id);
      // An error in a cell of the answer has its own message.
      if (!answer.code.some(cell => errorOf(cell.getOutputs()))) {
        const failed = codeAbove(notebook, answer).find(cell =>
          errorOf(cell.getOutputs())
        );
        writeStopped(notebook, answer.id, 'cell above failed', failed);
      }
      this._changed.emit();
    } else {
      writeCodeRun(notebook, code, code.getSource());
      this._refreshFindings(panel, answer.id);
      writeStopped(notebook, answer.id, undefined);
      this._changed.emit();
      const isLast = answer.code[answer.code.length - 1].id === code.id;
      if (succeeded && isLast) {
        void this._afterPersonRan(panel, answer);
      }
    }
  }

  /** Another view of the notebook, such as Whybook, can run cells too. */
  noteRuns(panel: NotebookPanel): void {
    const notebook = panel.content.model!.sharedModel;
    const { running, seenRuns } = this._states.of(notebook);
    for (const { id, code } of readAnswers(notebook)) {
      for (const cell of code) {
        const seen = seenRuns.get(cell.id);
        const { count, at } = seenRun(cell);
        const isOther = seen && count !== seen.count && at === seen.at;
        if (isOther && count !== null && !running.has(id)) {
          this.ranByPerson(panel, cell, !errorOf(cell.getOutputs()));
        }
        seenRuns.set(cell.id, seenRun(cell));
      }
    }
  }

  async needsCellsAbove(
    panel: NotebookPanel,
    answer: IAnswer
  ): Promise<boolean> {
    const kernel = panel.sessionContext.session?.kernel;
    // JupyterLab starts a kernel when the notebook has none.
    return !kernel || this.missesCellsAbove(panel, answer) || isNew(kernel);
  }

  /** The person has read the code before the click that calls this. */
  async showEvidence(
    panel: NotebookPanel,
    answer: IAnswer,
    index: number
  ): Promise<IOutput[] | StopReason> {
    const { assumes, task } = answer.record;
    const assumption = assumes[index];
    this._trusted.noteRead(panel, assumption);
    this._changed.emit();
    const kernel = await kernelOf(panel.sessionContext);
    if (typeof kernel === 'string') {
      return kernel;
    }
    const { code } = assumption.evidence!;
    const holds = checkOf(assumption);
    let result: IIsolatedResult | StopReason;
    try {
      result = task
        ? await this._tasks.use(kernel, answer.id, async own => {
            if (
              !(await this._runAboveTasks(panel, answer, kernel, own, true))
            ) {
              return 'cell above failed';
            }
            const setup = setupOf(panel, answer);
            await this._requireShown(panel, setup, true);
            await own.prepare(false, setup.map(sourceOf));
            return own.runIsolated(code, holds);
          })
        : (await this._runAboveInNewKernel(panel, answer, kernel))
          ? await runIsolated(kernel, code, holds)
          : 'cell above failed';
    } catch (reason) {
      // JupyterLab rejects requests when the kernel restarts or dies.
      return reason instanceof HiddenCodeError
        ? 'hidden code'
        : 'kernel stopped';
    }
    if (typeof result === 'string') {
      return result;
    }
    const results: IEvidenceResult[] = assumes.map(() => ({}));
    const hasCheck = holds !== undefined;
    results[index] = readEvidence(assumption.evidence!, result, hasCheck);
    this._writeEvidence(panel, answer, results, true);
    return result.outputs;
  }

  /** False when one of the cells failed. */
  private async _runAboveInNewKernel(
    panel: NotebookPanel,
    answer: IAnswer,
    kernel: Kernel.IKernelConnection
  ): Promise<boolean> {
    if (!(await isNew(kernel))) {
      return true;
    }
    const { failed } = await this._enqueue(
      panel.content.model!.sharedModel,
      () => this._runAbove(panel, answer, { byPerson: true })
    );
    return failed === null;
  }

  /** The setup code of a task is hidden until its cells are written. */
  private _setupFor(
    panel: NotebookPanel,
    question: IAnswer,
    task: ITaskKey
  ): string | undefined {
    requireTrustedTasks(this._trusted, panel, question);
    return setupFor(question, task);
  }

  tryInTask(
    panel: NotebookPanel,
    id: string,
    code: string
  ): Promise<ICodeResult> {
    const notebook = panel.content.model!.sharedModel;
    const run = async (signal: AbortSignal): Promise<ICodeResult> => {
      const question = requireTaskQuestion(notebook, id);
      const setup = this._setupFor(panel, question, parseTaskId(id)!);
      const kernel = await requireKernel(panel);
      const tryIt = async (task: TaskKernel): Promise<ICodeResult> => {
        const answer = { index: question.index };
        if (!(await this._runAboveTasks(panel, answer, kernel, task))) {
          throw new Error(STOP_REASONS['cell above failed']);
        }
        const failed = errorOf(await task.prepare(false, setup ? [setup] : []));
        if (failed) {
          throw new Error(`The setup code of the task failed.\n${failed}`);
        }
        const { outputs } = await task.runIsolated(code);
        signal.throwIfAborted();
        return codeResult(outputs);
      };
      return this._enqueueTask(notebook, id, () =>
        this._tasks.use(kernel, id, tryIt, signal)
      );
    };
    const { work } = this._states.of(notebook);
    return work.do(id, run, () => this._interruptTask(panel, id));
  }

  /** Also stops code that waits. Without an ID, all tasks of the notebook. */
  stopTasks(panel: NotebookPanel, id?: string, message?: string): void {
    this._stop(
      panel,
      each => (id === undefined ? parseTaskId(each) !== null : each === id),
      message
    );
  }

  /** Stops an answer and the code that agents try. Without an ID, all answers. */
  stop(panel: NotebookPanel, id?: string, message?: string): void {
    this._stop(
      panel,
      each => id === undefined || each === id || each === TRIED,
      message
    );
  }

  private _stop(
    panel: NotebookPanel,
    which: (id: string) => boolean,
    message = STOP_REASONS.interrupted
  ): void {
    const notebook = panel.content.model!.sharedModel;
    const { running, work } = this._states.of(notebook);
    void work.stop(which, new Error(message));
    // The server can still run code for a page that is gone.
    const isLeft = readAnswers(notebook).some(
      answer =>
        which(answer.id) &&
        !running.has(answer.id) &&
        this.isRunning(notebook, answer)
    );
    const kernel = panel.sessionContext.session?.kernel;
    if (isLeft && kernel) {
      interruptKernel(kernel);
    }
  }

  private _interruptTask(panel: NotebookPanel, id: string): void {
    const kernel = panel.sessionContext.session?.kernel;
    if (kernel) {
      this._tasks.stop(kernel, id);
    }
  }

  forgetTask(panel: NotebookPanel, id: string): void {
    const kernel = panel.sessionContext.session?.kernel;
    if (kernel) {
      this._tasks.forget(kernel, id);
    }
  }

  tryCode(panel: NotebookPanel, code: string): Promise<ICodeResult> {
    const notebook = panel.content.model!.sharedModel;
    let running: Kernel.IKernelConnection | undefined;
    const run = async (signal: AbortSignal): Promise<ICodeResult> => {
      const kernel = await requireKernel(panel);
      const all = { index: notebook.cells.length };
      const above = cellsBefore(notebook, all).length;
      const runsAbove = above > 0 && (await isNew(kernel));
      if (runsAbove) {
        const { failed } = await this._enqueue(notebook, () => {
          running = kernel;
          return this._runAbove(panel, all, { signal });
        });
        signal.throwIfAborted();
        if (failed) {
          throw new Error(STOP_REASONS['cell above failed']);
        }
      }
      signal.throwIfAborted();
      running = kernel;
      const { outputs } = await runIsolated(kernel, code);
      signal.throwIfAborted();
      const message = `The ${above} code cells of the notebook ran first, because the kernel was new.`;
      return { ...(runsAbove ? { message } : {}), ...codeResult(outputs) };
    };
    const { work } = this._states.of(notebook);
    return work.do(TRIED, run, () => running && interruptKernel(running));
  }

  private async _link(panel: NotebookPanel, id: string): Promise<IAnswerLink> {
    const { path, id: named } = parseAnswerKey(id);
    // The question of a task has all findings, so the link goes to the
    // question.
    const answerId = parseTaskId(named)?.question ?? named;
    const here = panel.context.localPath;
    if (!path || path === here) {
      return linkOf(requireAnswer(panel.content.model!.sharedModel, answerId));
    }
    const open = this._openNotebook(path);
    const link = open
      ? linkOf(requireAnswer(open, answerId))
      : await linkToClosedAnswer(this._contents, path, answerId);
    return {
      ...link,
      notebook: PathExt.relative(PathExt.dirname(here), path)
    };
  }

  private _start(panel: NotebookPanel, id: string, options: IRunOptions): void {
    const notebook = panel.content.model!.sharedModel;
    const { notes, running, work } = this._states.of(notebook);
    running.set(id, 'waiting');
    writeStopped(notebook, id, undefined);
    const isTask = parseTaskId(id) !== null;
    const enqueue = isTask
      ? (run: () => Promise<IAnswerResult>) =>
          this._enqueueTask(notebook, id, run)
      : (run: () => Promise<IAnswerResult>) => this._enqueue(notebook, run);
    const run = async (signal: AbortSignal): Promise<IAnswerResult> => {
      try {
        const result = await this._runUnlessStopped(panel, id, options, signal);
        const messages = [notes.get(id), result.message].filter(Boolean);
        return messages.length
          ? { ...result, message: messages.join(' ') }
          : result;
      } catch (reason) {
        if (currentAnswer(panel, id)) {
          throw reason;
        }
        return lostResult(panel, id);
      } finally {
        notes.delete(id);
        running.delete(id);
        this._refreshFindings(panel, id);
        this._changed.emit();
      }
    };
    const interrupt = (): void => {
      const kernel = panel.sessionContext.session?.kernel;
      if (isTask) {
        this._interruptTask(panel, id);
      } else if (kernel && running.get(id) === 'running') {
        interruptKernel(kernel);
      }
    };
    const finished = work.do(
      id,
      signal => enqueue(() => run(signal)),
      interrupt
    );
    this._runs.set(answerKey(pathOf(panel), id), { panel, finished });
    this._changed.emit();
  }

  private async _runUnlessStopped(
    panel: NotebookPanel,
    id: string,
    options: IRunOptions,
    signal: AbortSignal
  ): Promise<IAnswerResult> {
    const stopped = (): IAnswerResult => ({
      ...this._stopped(panel, id, 'interrupted'),
      message: (signal.reason as Error).message
    });
    if (signal.aborted) {
      return stopped();
    }
    try {
      const result = parseTaskId(id)
        ? await this._runTask(panel, id, options, signal)
        : await this._run(panel, id, options, signal);
      return signal.aborted && result.status !== 'done' ? stopped() : result;
    } catch (reason) {
      if (signal.aborted) {
        return stopped();
      }
      if (reason instanceof HiddenCodeError) {
        const result = this._stopped(panel, id, 'hidden code', reason.cells[0]);
        const hint = parseTaskId(id) ? '' : `\n${RUN_WITHOUT_ABOVE}`;
        return { ...result, message: reason.message + hint };
      }
      throw reason;
    }
  }

  private _refreshFindings(panel: NotebookPanel, id: string): void {
    const place = parseTaskId(id);
    if (place && !panel.isDisposed) {
      refreshFindings(panel.content.model!.sharedModel, place.question);
    }
  }

  /** The answers of a task share variables, so they run one after another. */
  private _enqueueTask<T>(
    notebook: ISharedNotebook,
    id: string,
    run: () => Promise<T>
  ): Promise<T> {
    const { taskQueues } = this._states.of(notebook);
    const finished = (taskQueues.get(id) ?? Promise.resolve()).then(run);
    taskQueues.set(
      id,
      finished.then(
        () => undefined,
        () => undefined
      )
    );
    return finished;
  }

  private async _runTask(
    panel: NotebookPanel,
    id: string,
    { byPerson }: IRunOptions,
    signal: AbortSignal
  ): Promise<IAnswerResult> {
    const kernel = await kernelOf(panel.sessionContext);
    if (typeof kernel === 'string') {
      return this._stopped(panel, id, kernel);
    }
    try {
      return await this._tasks.use(
        kernel,
        id,
        task => this._runInTask(panel, id, kernel, task, { byPerson, signal }),
        signal
      );
    } catch (reason) {
      // JupyterLab rejects requests when the kernel restarts or dies.
      if ((reason as Error).message.startsWith('Canceled')) {
        return this._stopped(panel, id, 'kernel stopped');
      }
      throw reason;
    }
  }

  private async _runInTask(
    panel: NotebookPanel,
    id: string,
    kernel: Kernel.IKernelConnection,
    task: TaskKernel,
    { byPerson, signal }: IRunAboveOptions
  ): Promise<IAnswerResult> {
    const answer = currentAnswer(panel, id);
    if (!answer) {
      return lostResult(panel, id);
    }
    if (!(await this._runAboveTasks(panel, answer, kernel, task, byPerson))) {
      return this._stopped(panel, id, 'cell above failed');
    }
    await this._requireShown(panel, answer.code, byPerson);
    this._noteRunning(panel, id);
    await task.prepare(true);
    const runEvidence: EvidenceRunner = (code, check) =>
      task.runIsolated(code, check);
    const runCell: RunCell = async cell => {
      await task.runCell(cell as CodeCell);
      return !errorOf((cell as CodeCell).model.sharedModel.getOutputs());
    };
    const evidence: IEvidenceResult[] = answer.record.assumes.map(() => ({}));
    // The evidence can use the data that the setup loads.
    const first = setupOf(panel, answer).length;
    const how = { runCell, signal };
    let succeeded =
      !(await this._runCells(panel, answer.code.slice(0, first), how)) &&
      (await this._collectEvidence(panel, answer, runEvidence, evidence)) &&
      !(await this._runCells(panel, answer.code.slice(first), how));
    if (succeeded && evidence.some(each => each.error)) {
      succeeded = await this._collectEvidence(
        panel,
        answer,
        runEvidence,
        evidence,
        true
      );
    }
    return this._ended(panel, id, succeeded, evidence);
  }

  private _noteRunning(panel: NotebookPanel, id: string): void {
    const notebook = panel.content.model?.sharedModel;
    if (notebook) {
      this._states.of(notebook).running.set(id, 'running');
      this._changed.emit();
    }
  }

  /** False when one of the cells failed. */
  private async _runAboveTasks(
    panel: NotebookPanel,
    answer: Pick<IAnswer, 'index'> & { record?: IAnswer['record'] },
    kernel: Kernel.IKernelConnection,
    task: TaskKernel,
    byPerson?: boolean
  ): Promise<boolean> {
    // A subshell replies even while a cell of the person runs.
    if (!(await isNew(task.connection))) {
      return true;
    }
    const notebook = panel.content.model!.sharedModel;
    const place = answer.record?.task;
    const question = place && findAnswer(notebook, place.question);
    return this._enqueue(notebook, async () => {
      if (!(await isNew(kernel))) {
        return true;
      }
      const { failed } = await this._runAbove(panel, question ?? answer, {
        byPerson
      });
      return failed === null;
    });
  }

  private _enqueue<T>(
    notebook: ISharedNotebook,
    run: () => Promise<T>
  ): Promise<T> {
    const before = this._queues.get(notebook) ?? Promise.resolve();
    const finished = before.then(run);
    this._queues.set(
      notebook,
      finished.then(
        () => undefined,
        reason => {
          if (!(reason instanceof HiddenCodeError)) {
            console.error('The cells of an answer stopped.', reason);
          }
        }
      )
    );
    return finished;
  }

  private async _run(
    panel: NotebookPanel,
    id: string,
    { runAbove, evidenceOnly, byPerson }: IRunOptions,
    signal: AbortSignal
  ): Promise<IAnswerResult> {
    let answer = currentAnswer(panel, id);
    if (!answer) {
      return lostResult(panel, id);
    }
    const kernel = await kernelOf(panel.sessionContext);
    if (typeof kernel === 'string') {
      return this._stopped(panel, id, kernel);
    }
    let wasNew: boolean;
    try {
      // The kernel replies once the earlier cells have ended.
      wasNew = await isNew(kernel);
    } catch {
      return this._stopped(panel, id, 'kernel stopped');
    }
    this._noteRunning(panel, id);
    let skipped = false;
    if (runAbove ?? wasNew) {
      const above = await this._runAbove(panel, answer, { byPerson, signal });
      if (above.failed) {
        const reason = 'cell above failed';
        const result = this._stopped(panel, id, reason, above.failed);
        return result.status === 'interrupted'
          ? result
          : { ...result, message: `${result.message}\n${RUN_WITHOUT_ABOVE}` };
      }
      skipped = above.skipped;
    }
    const sources = overwrittenSources(panel.content.model!.sharedModel, id);
    const code = [...sources.flatMap(each => each.code), ...answer.code];
    await this._requireShown(panel, code, byPerson);
    for (const source of sources) {
      const failed = await this._runCells(panel, source.code, {
        isSource: true,
        signal
      });
      if (failed) {
        return this._stopped(panel, id, 'cell above failed', failed);
      }
    }
    const runEvidence = await this._evidenceRunner(kernel, signal);
    const evidence: IEvidenceResult[] = answer.record.assumes.map(() => ({}));
    // The evidence has to see the data before the answer changes them.
    let succeeded = await this._collectEvidence(
      panel,
      answer,
      runEvidence,
      evidence,
      false,
      evidenceOnly
    );
    if (evidenceOnly && succeeded) {
      const written = currentAnswer(panel, id);
      const message = evidence.some(each => each.error)
        ? EVIDENCE_FIRST
        : CHOOSING;
      return written
        ? { ...resultOf(pathOf(panel), written, evidence), message }
        : lostResult(panel, id);
    }
    succeeded =
      succeeded && !(await this._runCells(panel, answer.code, { signal }));
    if (succeeded && evidence.some(each => each.error)) {
      // The evidence can need a variable that the answer sets.
      succeeded = await this._collectEvidence(
        panel,
        answer,
        runEvidence,
        evidence,
        true
      );
    }
    const result = this._ended(panel, id, succeeded, evidence);
    answer = currentAnswer(panel, id);
    if (answer && result.status === 'error') {
      const isAlone = wasNew && runAbove === false && answer.index > 0;
      return isAlone
        ? { ...result, message: undefined, needs_cells_above: true }
        : result;
    }
    if (!skipped || result.status !== 'done') {
      return result;
    }
    const typed =
      'The cell that the person types in did not run before the answer.';
    return { ...result, message: [typed, result.message].join(' ').trim() };
  }

  private _ended(
    panel: NotebookPanel,
    id: string,
    succeeded: boolean,
    evidence: IEvidenceResult[]
  ): IAnswerResult {
    const answer = currentAnswer(panel, id);
    if (!answer) {
      return lostResult(panel, id);
    }
    const result = resultOf(pathOf(panel), answer, evidence);
    if (result.status === 'interrupted') {
      return this._stopped(panel, id, 'interrupted', undefined, evidence);
    }
    if (!succeeded && result.status !== 'error') {
      return this._stopped(panel, id, 'kernel stopped', undefined, evidence);
    }
    const message = !succeeded
      ? missingNote(panel.content.model!.sharedModel, answer)
      : evidence.some(each => each.error)
        ? CHECK_FAILED
        : undefined;
    return message ? { ...result, message } : result;
  }

  private async _evidenceRunner(
    kernel: Kernel.IKernelConnection,
    signal: AbortSignal
  ): Promise<EvidenceRunner> {
    // JupyterLab rejects this when the kernel stops, and the cells report that.
    const language = await languageOf(kernel).catch(() => null);
    return (code, check) =>
      language === null
        ? null
        : retryIfDropped(async () => {
            signal.throwIfAborted();
            return sendIsolated(kernel, code, check)!;
          });
  }

  private _stopped(
    panel: NotebookPanel,
    id: string,
    stopReason: StopReason,
    failed?: ISharedCodeCell,
    evidence?: IEvidenceResult[]
  ): IAnswerResult {
    const answer = currentAnswer(panel, id);
    if (!answer) {
      return lostResult(panel, id);
    }
    const isHidden = stopReason === 'hidden code';
    const outputs = isHidden ? [] : (failed?.getOutputs() ?? []);
    const reason = wasInterrupted(outputs) ? 'interrupted' : stopReason;
    writeStopped(panel.content.model!.sharedModel, id, reason, failed);
    const error = reason === 'interrupted' ? null : errorOf(outputs);
    return {
      ...resultOf(pathOf(panel), answer, evidence),
      status: reason === 'interrupted' ? 'interrupted' : 'not run',
      message: STOP_REASONS[reason] + (error ? `\n${error}` : '')
    };
  }

  /** False when the kernel stopped. */
  private async _collectEvidence(
    panel: NotebookPanel,
    answer: IAnswer,
    runEvidence: EvidenceRunner,
    results: IEvidenceResult[],
    hasRun = false,
    isLast = hasRun
  ): Promise<boolean> {
    try {
      await this._sendEvidence(panel, answer, runEvidence, results, hasRun);
    } catch {
      // JupyterLab rejects requests when the kernel restarts or dies.
      return false;
    }
    this._writeEvidence(panel, answer, results, isLast);
    return true;
  }

  /** Sent without waiting, so that the kernel runs it before later code. */
  private async _sendEvidence(
    panel: NotebookPanel,
    answer: IAnswer,
    runEvidence: EvidenceRunner,
    results: IEvidenceResult[],
    hasRun: boolean
  ): Promise<void> {
    const { late_evidence: late } = questionRun(answer);
    const { withoutEvidence } = this._states.of(
      panel.content.model!.sharedModel
    );
    withoutEvidence.delete(answer.id);
    await Promise.all(
      answer.record.assumes.map(async (assumption, i) => {
        const { evidence } = assumption;
        const { outputs, error } = results[i];
        // Evidence can need a variable that the cells set.
        if (!evidence || (outputs && !(hasRun && error))) {
          return;
        }
        if (!this.canRunEvidence(panel, answer, assumption)) {
          withoutEvidence.add(answer.id);
          return;
        }
        if (!hasRun && late?.includes(hashOf(evidence.code))) {
          // This evidence would read what the answer set the last time it ran.
          results[i] = { error: NEEDS_ANSWER };
          return;
        }
        const holds = checkOf(assumption);
        const result = await runEvidence(evidence.code, holds);
        if (result) {
          results[i] = {
            ...readEvidence(evidence, result, holds !== undefined),
            late: hasRun
          };
        }
      })
    );
  }

  /** `isLast` is false when failed evidence runs again after the cells. */
  private _writeEvidence(
    panel: NotebookPanel,
    answer: IAnswer,
    results: IEvidenceResult[],
    isLast: boolean
  ): void {
    const { assumes } = answer.record;
    if (panel.isDisposed || !results.some(each => each.outputs)) {
      return;
    }
    const late = new Set(questionRun(answer).late_evidence);
    results.forEach((result, i) => {
      if (result.late && !result.error) {
        late.add(hashOf(assumes[i].evidence!.code));
      }
    });
    writeEvidence(
      panel.content.model!.sharedModel,
      answer.id,
      results.map(({ outputs }) =>
        outputs && JSON.stringify(outputs).length > MAX_EVIDENCE_CHARACTERS
          ? null
          : outputs
      ),
      assumes.map(({ evidence }, i) => {
        const { fact: text = '', against, error, outputs } = results[i];
        return evidence && outputs && (isLast || !error)
          ? { text, against, unchecked: error !== undefined }
          : null;
      }),
      [...late]
    );
  }

  private _evidenceRunnerForPerson(
    answer: IAnswer,
    kernel: Kernel.IKernelConnection
  ): EvidenceRunner {
    const task = answer.record.task && new TaskKernel(kernel, answer.id);
    return (code, check) =>
      task ? task.runIsolated(code, check) : sendIsolated(kernel, code, check);
  }

  /** The evidence has to see the data before the cell changes them. */
  beforePersonRuns(panel: NotebookPanel, code: ISharedCodeCell): void {
    const answer = this.answerOf(panel, code);
    const kernel = panel.sessionContext.session?.kernel;
    if (!answer || !kernel) {
      return;
    }
    const notebook = panel.content.model!.sharedModel;
    const { personEvidence, running } = this._states.of(notebook);
    if (code.execution_count === null && !answer.record.task) {
      noteSent(notebook, code);
      // JupyterLab starts a cell only after this call.
      if (code.executionState === 'running') {
        noteOnServer(notebook, code);
      }
    }
    const place = answer.code.findIndex(each => each.id === code.id);
    if (answer.record.task) {
      const before = answer.code.slice(0, place).map(each => each.getSource());
      // The cell of the person has its own variables while the agent runs code.
      const id = answer.id + (running.has(answer.id) ? ' (yours)' : '');
      new TaskKernel(kernel, id).useForNextCell(
        code.getSource(),
        place === 0,
        before
      );
    }
    const first = Math.min(
      setupOf(panel, answer).length,
      answer.code.length - 1
    );
    if (running.has(answer.id) || place !== first) {
      return;
    }
    const results: IEvidenceResult[] = answer.record.assumes.map(() => ({}));
    const runEvidence = this._evidenceRunnerForPerson(answer, kernel);
    const sent = this._sendEvidence(panel, answer, runEvidence, results, false)
      .then(() => this._writeEvidence(panel, answer, results, false))
      .then(() => results);
    // Without a kernel, the outputs of the cell show what is wrong.
    sent.catch(() => undefined);
    personEvidence.set(answer.id, sent);
  }

  private async _afterPersonRan(
    panel: NotebookPanel,
    answer: IAnswer
  ): Promise<void> {
    const kernel = panel.sessionContext.session?.kernel;
    const { personEvidence } = this._states.of(
      panel.content.model!.sharedModel
    );
    const results = await personEvidence.get(answer.id)?.catch(() => null);
    personEvidence.delete(answer.id);
    if (kernel && results?.some(each => each.error)) {
      const runEvidence = this._evidenceRunnerForPerson(answer, kernel);
      await this._collectEvidence(panel, answer, runEvidence, results, true);
    }
  }

  /** Leaves out the cell that the person types in. */
  private async _runAbove(
    panel: NotebookPanel,
    answer: Pick<IAnswer, 'index'> & { record?: IAnswer['record'] },
    { byPerson, signal }: IRunAboveOptions = {}
  ): Promise<IAbove> {
    const notebook = panel.content.model!.sharedModel;
    const cells = cellsBefore(notebook, answer);
    const typed = cellTypedIn(panel);
    const ready = cells.filter(cell => cell.id !== typed);
    await this._requireShown(panel, ready, byPerson);
    const failed = await this._runCells(panel, ready, { signal });
    return { failed, skipped: ready.length < cells.length };
  }

  /** Returns the cell that failed, or null. */
  private async _runCells(
    panel: NotebookPanel,
    cells: ISharedCodeCell[],
    {
      runCell = this._runInNotebook(panel),
      isSource = false,
      signal
    }: IRunCellsOptions = {}
  ): Promise<ISharedCodeCell | null> {
    for (const code of cells) {
      if (panel.isDisposed || signal?.aborted) {
        return code;
      }
      const { content } = panel;
      const notebook = content.model!.sharedModel;
      const cell = content.widgets.find(each => each.model.id === code.id);
      if (!cell) {
        return code;
      }
      const isOwn = isAnswerCode(code);
      const source = code.getSource();
      const before = {
        code: codeRun(code)?.code,
        result: resultHash(code.getOutputs())
      };
      const removeOldOutputs = isOwn ? keepOldOutputs(cell) : undefined;
      let succeeded = false;
      try {
        succeeded = await runCell(cell);
      } catch {
        // The outputs of the cell have the error.
      } finally {
        removeOldOutputs?.();
      }
      if (panel.isDisposed || cell.isDisposed) {
        return code;
      }
      const ended = succeeded || code.getOutputs().length > 0;
      // The answers that build on this one stay up to date.
      const isSame =
        before.code === hashOf(source) &&
        before.result === resultHash(code.getOutputs());
      if (isOwn && ended && isSource && isSame) {
        forgetSent(notebook, code);
      } else if (isOwn && ended) {
        writeCodeRun(notebook, code, source);
      }
      this._states.of(notebook).seenRuns.set(code.id, seenRun(code));
      if (!succeeded) {
        cell.inputHidden = false;
        return code;
      }
    }
    return null;
  }

  private _runInNotebook({ content, sessionContext }: NotebookPanel): RunCell {
    const { model, notebookConfig } = content;
    const { sharedModel } = model!;
    return cell => {
      const code = cell.model.sharedModel as ISharedCodeCell;
      if (isAnswerCode(code)) {
        noteSent(sharedModel, code);
      }
      const run = { cell, notebook: model!, notebookConfig, sessionContext };
      return runToEnd(this._executor, run, () =>
        noteOnServer(sharedModel, code)
      );
    };
  }

  private _changed = new Signal<this, void>(this);
  private _contents: Contents.IManager;
  private _executor: INotebookCellExecutor;
  private _foldCode: () => boolean;
  private _closedNotebooks: ClosedNotebookAnswers;
  private _loadChat: NonNullable<Answers.IOptions['loadChat']>;
  private _marksRunsAbove: () => boolean;
  private _openNotebook: Answers.IOptions['openNotebook'];
  private _openRequest: NonNullable<Answers.IOptions['openRequest']>;
  private _tasks: Pick<TaskKernels, 'use' | 'stop' | 'forget'>;
  private _trusted: TrustedCode;
  private _queues = new WeakMap<ISharedNotebook, Promise<void>>();
  private _whenAssuming: () => WhenAssuming;
  /** By the path of the notebook and the ID. An agent can wait for them. */
  private _runs = new Map<string, IRun>();
  private _states = new PerNotebook(() => new NotebookState());
}

export namespace Answers {
  export interface IOptions {
    executor: INotebookCellExecutor;
    contents: Contents.IManager;
    /** An open notebook, which can have answers that are not saved yet. */
    openNotebook: (path: string) => ISharedNotebook | undefined;
    foldCode: () => boolean;
    marksRunsAbove?: () => boolean;
    whenAssuming?: () => WhenAssuming;
    /** The request of the person that an agent works on, by the ID of the answer. */
    openRequest?: (
      panel: NotebookPanel,
      id: string
    ) => { agent?: string } | undefined;
    loadChat?: (panel: NotebookPanel) => Promise<void>;
    trusted?: TrustedCode;
    tasks?: Pick<TaskKernels, 'use' | 'stop' | 'forget'>;
  }
}

/** The setup code of a task is the first cell of its answer. */
function setupOf(panel: NotebookPanel, answer: IAnswer): ISharedCodeCell[] {
  const { task } = answer.record;
  const question =
    task && findAnswer(panel.content.model!.sharedModel, task.question);
  return question && setupFor(question, task!) ? answer.code.slice(0, 1) : [];
}

function sourceOf(cell: ISharedCodeCell): string {
  return cell.getSource();
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function requireKernel({
  sessionContext
}: NotebookPanel): Promise<Kernel.IKernelConnection> {
  const kernel = await kernelOf(sessionContext);
  if (typeof kernel === 'string') {
    throw new Error(STOP_REASONS[kernel]);
  }
  return kernel;
}

function interruptKernel(kernel: Kernel.IKernelConnection): void {
  kernel.interrupt().catch(reason => {
    console.error('The kernel was not interrupted.', reason);
  });
}

function seenRun(cell: ISharedCodeCell): ISeenRun {
  return { count: cell.execution_count, at: codeRun(cell)?.at };
}

function clashNotes(clashes: IClash[]): string[] {
  if (clashes.length === 0) {
    return [];
  }
  const owners = clashes.map(({ name, question }) =>
    question === null
      ? `${name} (a cell of the person)`
      : `${name} (the answer to "${question}")`
  );
  return [
    `Your cells set variables that belong to other code: ${owners.join(', ')}. That code and what builds on it now read your values. Replace the answer, and use other names.`
  ];
}

function missingNote(
  notebook: ISharedNotebook,
  answer: IAnswer
): string | undefined {
  const [above] = missingFromAbove(notebook, answer);
  if (above && !answer.record.task) {
    return `The cells above define ${above}, but they have not run in this kernel. Call again with run_above=true.`;
  }
  const missing = answer.code
    .map(cell => missingVariable(errorOf(cell.getOutputs()) ?? ''))
    .find(name =>
      answer.record.assumes.some(
        ({ evidence }) => name && definesVariable(evidence?.code ?? '', name)
      )
    );
  return missing
    ? `The cells do not have the variables of the evidence. Import or define ${missing} in the code.`
    : undefined;
}

function codeResult(outputs: IOutput[]): ICodeResult {
  const error = errorOf(outputs);
  const images = imagesOf(outputs);
  return {
    output: textOf(outputs),
    ...(error ? { error } : {}),
    ...(images.length ? { images } : {})
  };
}

/** Refuse an answer that would undo a choice of the person. */
function refuseToOverwriteChoices(
  answer: IAnswer,
  assumes: IAssumption[],
  isAsked: boolean
): void {
  if (answer.record.split) {
    throw new Error(
      `The question ${answer.id} is split into tasks. Write a new answer with builds_on=["${answer.id}"] instead.`
    );
  }
  if (isAsked) {
    return;
  }
  const first = assumes.map(each => each.options[0].text.toLowerCase());
  answer.record.assumes.forEach((assumption, i) => {
    const used = usedOption(assumption);
    const { text } = assumption.options[used];
    const isChosen = used > 0 || answer.lines[i].kept;
    if (isChosen && !first.includes(text.toLowerCase())) {
      throw new NotAskedError(
        `The person chose "${text}" in this answer. Keep it as the text of an assumption, or dispute it with dispute_answer.`
      );
    }
  });
}

function readEvidence(
  evidence: IEvidence,
  { outputs, check }: IIsolatedResult,
  hasCheck: boolean
): IEvidenceResult {
  const error = errorOf(outputs);
  if (error) {
    return { error, outputs };
  }
  const text = textOf(outputs);
  const fact = hasImage(outputs) ? null : factOf(text, evidence.words);
  const verdict = hasCheck ? truthOf(check) : true;
  return {
    evidence: fact ?? text,
    fact: fact ?? '',
    against: verdict === false,
    outputs,
    ...(typeof verdict === 'string'
      ? { error: `holds: ${verdict}`, outputs: [...outputs, ...check] }
      : {})
  };
}

/** True or false, or the reason why the check gives neither. */
function truthOf(outputs: IOutput[]): boolean | string {
  const error = errorOf(outputs);
  if (error) {
    return error;
  }
  const last = textOf(outputs).split('\n').pop()!.trim();
  const [, word] = /^(?:\[1\] )?(?:np\.)?(true|false)_?$/i.exec(last) ?? [];
  return word
    ? word.toLowerCase() === 'true'
    : 'It has to give one true or false value. Add .all() or .any() to a value for each row.';
}

function currentAnswer(panel: NotebookPanel, id: string): IAnswer | undefined {
  const model = panel.isDisposed ? null : panel.content.model;
  return model ? findAnswer(model.sharedModel, id) : undefined;
}

function pathOf(panel: NotebookPanel): string {
  return panel.context.localPath;
}

function lostResult(panel: NotebookPanel, id: string): IAnswerResult {
  return {
    answer_id: id,
    notebook: panel.isDisposed ? '' : panel.context.localPath,
    status: 'not run',
    message: panel.isDisposed ? NOTEBOOK_CLOSED : ANSWER_REMOVED,
    cells: [],
    assumes: []
  };
}

/** The first sentence, because agents print the answer before the details. */
export function printedAnswer(
  answer: IAnswer
): ({ cell: ISharedCodeCell } & IPrintedSentence) | null {
  for (const cell of answer.code) {
    const printed = sentenceOf(cell.getOutputs());
    if (printed) {
      return { cell, ...printed };
    }
  }
  return null;
}

export interface IFailure {
  code: string;
  error: string;
}

export function failureOf(answer: IAnswer): IFailure | null {
  for (const cell of answer.code) {
    const code = cell.getSource();
    const error = errorOf(cell.getOutputs());
    if (error && codeRun(cell)?.code === hashOf(code)) {
      return wasInterrupted(cell.getOutputs()) ? null : { code, error };
    }
  }
  return null;
}

export function answerSentence(answer: IAnswer): string | null {
  return printedAnswer(answer)?.sentence ?? null;
}

function outputOf(cell: ISharedCodeCell): { output: string; error?: string } {
  const outputs = cell.getOutputs();
  const error = errorOf(outputs);
  return { output: textOf(outputs), ...(error ? { error } : {}) };
}

function assumptionTexts(answer: IAnswer): string[] {
  return answer.record.assumes.map((assumption, i) => {
    const used = usedOption(assumption);
    const line = answer.lines[i];
    const { fact, against, kept, unchecked, changedFrom } = line;
    const others = assumption.options
      .filter((_, option) => option !== used && option > 0)
      .map(option => plainName(option.text));
    return [
      assumption.options[used].text,
      ...(fact ? [`(${fact})`] : []),
      ...(against
        ? [
            kept
              ? '(the data disagree, and the person keeps it)'
              : '(the data disagree)'
          ]
        : []),
      ...(unchecked ? ['(it could not be checked)'] : []),
      ...(used && changedFrom
        ? [`(the person changed it from: ${changedFrom})`]
        : []),
      ...(others.length > 0 ? [`(other options: ${others.join('; ')})`] : [])
    ].join(' ');
  });
}

function tasksForAgent(
  answer: IAnswer
): Pick<IAnswerSummary, 'tasks' | 'messages' | 'options'> {
  const tasks = readTasks(answer).map(task => {
    const { name, look, notebook, disputes, changed } = task;
    const { state, finding, before, assumed_differently, decision } = task;
    // The page shows the earlier finding only in these states.
    const showsBefore = state !== 'done' || decision === 'corrected';
    return {
      task: name,
      state,
      ...(finding ? { finding } : {}),
      ...(before && showsBefore ? { before } : {}),
      ...(assumed_differently ? { assumed_differently } : {}),
      ...(decision ? { decision } : {}),
      ...(look === undefined ? {} : { needs_look: look }),
      ...(changed ? { outdated: CHANGED_TASK[changed] } : {}),
      ...(disputes.length > 0 ? { disputes } : {}),
      ...(notebook
        ? { notebook }
        : { task_id: taskId({ question: answer.id, name }) })
    };
  });
  const messages = messagesOf(answer).map(({ task, text }) => ({
    ...(task ? { task } : {}),
    text
  }));
  const options = optionsOf(answer);
  return {
    ...(tasks.length > 0 ? { tasks } : {}),
    ...(messages.length > 0 ? { messages } : {}),
    ...(options.length > 0 ? { options } : {})
  };
}

function resultOf(
  notebook: string,
  answer: IAnswer,
  evidence: IEvidenceResult[] = []
): IAnswerResult {
  // The cells of a task have no execution count.
  const ran = answer.code.every(cell =>
    answer.record.task ? codeRun(cell) : cell.execution_count !== null
  );
  const outputs = answer.code.map(cell => cell.getOutputs());
  const failed = outputs.some(each => errorOf(each));
  return {
    answer_id: answer.id,
    notebook,
    status: outputs.some(wasInterrupted)
      ? 'interrupted'
      : failed
        ? 'error'
        : ran
          ? 'done'
          : 'not run',
    cells: answer.code.map((cell, i) => {
      const images = imagesOf(outputs[i]);
      return { ...outputOf(cell), ...(images.length ? { images } : {}) };
    }),
    assumes: answer.record.assumes.map((assumption, i) => {
      const { evidence: shown, against, error } = evidence[i] ?? {};
      return {
        text: assumption.options[usedOption(assumption)].text,
        ...(shown === undefined ? {} : { evidence: shown }),
        ...(against ? { contradicted: true } : {}),
        ...(error ? { error } : {})
      };
    })
  };
}
