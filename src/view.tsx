import type { ISharedNotebook, YNotebook } from '@jupyter/ydoc';
import type { Cell, ICellModel, MarkdownCell } from '@jupyterlab/cells';
import { CodeCell } from '@jupyterlab/cells';
import type { NotebookPanel } from '@jupyterlab/notebook';
import type { IDisposable } from '@lumino/disposable';
import { Debouncer, Throttler } from '@lumino/polling';
import { flushSync } from 'react-dom';

import { printedAnswer } from './answers';
import type { IAnswer } from './cells';
import {
  findAnswer,
  hasOpenDispute,
  isAnswerCode,
  dataDisagree,
  questionRecord,
  questionRun,
  readAnswers,
  resultCode,
  normalizeAnswers
} from './cells';
import { closedTask, hideOtherTasks, showTask } from './taskCells';
import {
  findingsOf,
  isRecent,
  isSilent,
  LOOK_AGAIN,
  messagesOf,
  readTasks,
  splitOf
} from './tasks';
import { isPrompt } from './prompt';
import { PromptView } from './promptView';
import type { IViewOptions } from './questionView';
import { QuestionView } from './questionView';
import { showBefore, watchSentences } from './sentence';
import { hasSuggestion } from './suggest';
import { SuggestionView } from './suggestionView';
import type { HeadingMark } from './tableOfContents';
import { TaskActions } from './taskActions';

const CODE_CLASS = 'groundwork-code';
const FINDINGS_CLASS = 'groundwork-findings';
/** Code with a choice that the person has not made yet. */
const NOT_CHOSEN_CLASS = 'groundwork-not-chosen';

/** In milliseconds. Another page gives its pasted answers their IDs before. */
const WAIT_FOR_PAGE = 1000;
/** Pages wait for different times, so that only one of them writes. */
const WAIT_RANGE = 2000;

export class NotebookView implements IDisposable {
  constructor(panel: NotebookPanel, options: IViewOptions) {
    this._panel = panel;
    this._options = options;
    this._refresh = new Throttler(() => this._update(), {
      limit: 200,
      edge: 'trailing'
    });
    const notebook = panel.content.model!.sharedModel as YNotebook;
    this._notebook = notebook;
    this._normalizeOthers = new Debouncer(
      () => normalizeAnswers(notebook, true),
      WAIT_FOR_PAGE + (notebook.ydoc.clientID % WAIT_RANGE)
    );
    panel.content.modelContentChanged.connect(this._onChange, this);
    panel.content.model?.metadataChanged?.connect(this._onChange, this);
    panel.content.model?.cells?.changed.connect(this._onCells, this);
    panel.sessionContext.statusChanged?.connect(this._onChange, this);
    panel.content.activeCellChanged?.connect(this._onActiveCell, this);
    panel.node.addEventListener('click', this._onClick, true);
    options.answers.changed.connect(this._onChange, this);
    options.prompts.changed.connect(this._onChange, this);
    options.settingsChanged.connect(this._onChange, this);
    options.autoStart.changed.connect(this._onChange, this);
    options.answers.watch(panel);
    this._update();
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    const { content } = this._panel;
    content.modelContentChanged.disconnect(this._onChange, this);
    content.activeCellChanged?.disconnect(this._onActiveCell, this);
    this._panel.node.removeEventListener('click', this._onClick, true);
    content.model?.metadataChanged?.disconnect(this._onChange, this);
    content.model?.cells?.changed.disconnect(this._onCells, this);
    this._panel.sessionContext.statusChanged?.disconnect(this._onChange, this);
    content.widgets.forEach(cell => {
      cell.model?.metadataChanged?.disconnect(this._onChange, this);
      (cell as MarkdownCell).renderedChanged?.disconnect(this._onChange, this);
    });
    this._options.answers.changed.disconnect(this._onChange, this);
    this._options.prompts.changed.disconnect(this._onChange, this);
    this._options.settingsChanged.disconnect(this._onChange, this);
    this._options.autoStart.changed.disconnect(this._onChange, this);
    this._options.autoStart.forget(this._notebook);
    window.clearTimeout(this._later);
    this._refresh.dispose();
    this._normalizeOthers.dispose();
    this._views.forEach(view => view.dispose());
    this._views.clear();
    this._prompts.forEach(view => view.dispose());
    this._prompts.clear();
    this._suggestions.forEach(view => view.dispose());
    this._suggestions.clear();
  }

  /** The question of the active cell that agents work on, or the last one, with messages if any has them. */
  get splitQuestion(): string | null {
    const { activeCell, model } = this._panel.content;
    const split = readAnswers(model!.sharedModel).filter(splitOf);
    const active = split.find(({ cell }) => cell.id === activeCell?.model.id);
    const written = split.filter(answer => messagesOf(answer).length > 0);
    return (active ?? written.pop() ?? split.pop())?.id ?? null;
  }

  /** An answer here can build on one in another notebook. */
  refresh(): void {
    this._onChange();
  }

  private _onChange(): void {
    void this._refresh.invoke().catch(() => {
      // The throttler rejects the calls that wait when it is disposed.
    });
  }

  /** A new question does not wait for the next update, or the page would show it as a Markdown cell first. */
  private _onCells(
    _: unknown,
    { newValues, type }: { newValues: readonly ICellModel[]; type: string }
  ): void {
    const isNew =
      type === 'add' &&
      newValues.some(({ sharedModel }) => questionRecord(sharedModel)?.prompt);
    if (!isNew) {
      return;
    }
    const { model, widgets } = this._panel.content;
    const prompts = readAnswers(model!.sharedModel).filter(isPrompt);
    const cells = new Map(widgets.map(cell => [cell.model.id, cell]));
    flushSync(() => this._updatePrompts(prompts, cells));
  }

  /** Show a closed task when the table of contents or a search goes to it. */
  private _onActiveCell(_: unknown, cell: Cell | null): void {
    const task = closedTask(this._panel, cell);
    if (task) {
      this._showTask(task.question, task.name);
    }
  }

  /** A closed task has no heading that the link could go to. */
  private _onClick = (event: MouseEvent): void => {
    const link = (event.target as Element).closest(`.${FINDINGS_CLASS} a`);
    const { content } = this._panel;
    const cell = link && content.widgets.find(each => each.node.contains(link));
    const id = cell && findingsOf(cell.model.sharedModel);
    const question = id && findAnswer(content.model!.sharedModel, id);
    const split = question ? splitOf(question) : undefined;
    const name = link?.textContent ?? '';
    if (id && split?.where === 'cells' && split.tasks.includes(name)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this._showTask(id, name);
    }
  };

  private _showTask(id: string, name: string): void {
    const notebook = this._panel.context.localPath;
    this._options.showTask({ notebook, id, name });
  }

  private _update(): void {
    if (this._isDisposed) {
      return;
    }
    const notebook = this._panel.content.model!.sharedModel;
    if (normalizeAnswers(notebook)) {
      void this._normalizeOthers.invoke();
    }
    hideOtherTasks(this._panel);
    try {
      this._draw(notebook);
    } catch (reason) {
      // Without the tiles, nothing would open the cells of a task.
      readAnswers(notebook)
        .filter(splitOf)
        .forEach(({ id }) => showTask(this._panel, id, true));
      throw reason;
    }
  }

  private _draw(notebook: ISharedNotebook): void {
    const { content } = this._panel;
    this._options.answers.noteRuns(this._panel);
    const answers = readAnswers(notebook);
    const byCell = new Map(
      answers
        .filter(answer => !isPrompt(answer))
        .map(answer => [answer.cell.id, answer])
    );
    const notChosen = new Set(
      answers
        .filter(answer => questionRun(answer).undecided?.length)
        .flatMap(answer => resultCode(answer).map(cell => cell.id))
    );
    const cells = new Map<string, Cell>();
    content.widgets.forEach(cell => {
      const { id, sharedModel } = cell.model;
      cells.set(id, cell);
      const isCode = isAnswerCode(sharedModel);
      cell.toggleClass(CODE_CLASS, isCode);
      if (isCode && cell instanceof CodeCell && cell.outputArea) {
        watchSentences(cell.outputArea.node);
      }
      cell.toggleClass(NOT_CHOSEN_CLASS, notChosen.has(id));
      // Connecting the same slot twice has no effect.
      cell.model.metadataChanged?.connect(this._onChange, this);
      (cell as MarkdownCell).renderedChanged?.connect(this._onChange, this);
    });
    this._updateCountdowns(answers.filter(splitOf));
    this._markFindings();
    this._updateSuggestions();
    this._updatePrompts(answers.filter(isPrompt), cells);
    for (const [cell, view] of this._views) {
      if (cell.isDisposed || !byCell.has(cell.model.id)) {
        view.dispose();
        this._views.delete(cell);
      }
    }
    for (const [id, answer] of byCell) {
      const cell = cells.get(id) as MarkdownCell | undefined;
      if (!cell || !questionRecord(cell.model.sharedModel)) {
        continue;
      }
      const view =
        this._views.get(cell) ??
        new QuestionView(cell, this._panel, this._options);
      this._views.set(cell, view);
      view.update(answer, answers);
      this._showBefore(answer, cells);
    }
    const marks = new Map<string, HeadingMark>();
    for (const answer of answers) {
      if (this._isStuck(answer)) {
        marks.set(answer.cell.id, 'stuck');
      } else if (this._needsPerson(answer, answers)) {
        marks.set(answer.cell.id, 'look');
      }
    }
    this._options.markTableOfContents(this._panel, marks);
    window.clearTimeout(this._later);
    const tasks = answers.flatMap(readTasks);
    if (tasks.some(task => task.state === 'working' || isRecent(task))) {
      this._later = window.setTimeout(() => this._onChange(), LOOK_AGAIN);
    }
  }

  private _isStuck(answer: IAnswer): boolean {
    const notebook = this._panel.content.model!.sharedModel;
    return readTasks(answer).some(
      task =>
        task.state === 'stuck' ||
        isSilent(task, this._options.lastSign(notebook, answer.id, task.name))
    );
  }

  private _needsPerson(answer: IAnswer, all: IAnswer[]): boolean {
    const { answers, prompts } = this._options;
    const { localPath } = this._panel.context;
    const notebook = this._panel.content.model!.sharedModel;
    const outdated = isPrompt(answer)
      ? undefined
      : answers.outdated(this._panel, answer, all)?.kind;
    return (
      dataDisagree(answer) ||
      hasOpenDispute(answer) ||
      questionRun(answer).undecided !== undefined ||
      prompts.chats.state(answer.id, localPath)?.kind === 'permission' ||
      (outdated === 'older' && !answers.isRunning(notebook, answer))
    );
  }

  private _updateCountdowns(questions: IAnswer[]): void {
    const { autoStart, prompts } = this._options;
    for (const question of questions) {
      const actions = new TaskActions(this._panel, question.id, this._options);
      const start = prompts.chats.isAvailable ? () => actions.start() : null;
      autoStart.update(this._notebook, question, start);
    }
  }

  private _markFindings(): void {
    for (const cell of this._panel.content.widgets) {
      const isFindings = findingsOf(cell.model.sharedModel) !== undefined;
      cell.toggleClass(FINDINGS_CLASS, isFindings);
    }
  }

  private _updateSuggestions(): void {
    const { languages, runCell, trans } = this._options;
    const { widgets } = this._panel.content;
    for (const [cell, view] of this._suggestions) {
      if (cell.isDisposed || !hasSuggestion(cell.model.sharedModel)) {
        view.dispose();
        this._suggestions.delete(cell);
      }
    }
    for (const cell of widgets) {
      if (hasSuggestion(cell.model.sharedModel)) {
        const view =
          this._suggestions.get(cell) ??
          new SuggestionView(cell, this._panel, languages, runCell, trans);
        this._suggestions.set(cell, view);
        view.update();
      }
    }
  }

  private _updatePrompts(answers: IAnswer[], cells: Map<string, Cell>): void {
    const ids = new Set(answers.map(answer => answer.cell.id));
    for (const [cell, view] of this._prompts) {
      if (cell.isDisposed || !ids.has(cell.model.id)) {
        view.dispose();
        this._prompts.delete(cell);
      }
    }
    for (const answer of answers) {
      const cell = cells.get(answer.cell.id) as MarkdownCell | undefined;
      if (!cell) {
        continue;
      }
      const view =
        this._prompts.get(cell) ??
        new PromptView(cell, this._panel, this._options);
      this._prompts.set(cell, view);
      view.update(answer);
    }
  }

  /** Show what the answer was before a change, below its new sentence. */
  private _showBefore(answer: IAnswer, cells: Map<string, Cell>): void {
    const { answers, trans } = this._options;
    const notebook = this._panel.content.model!.sharedModel;
    // The cell that shows the answer may not have run yet.
    if (answers.isRunning(notebook, answer)) {
      return;
    }
    const shown = printedAnswer(answer);
    const before = answers.previousSentence(notebook, answer.id);
    const isNew = before !== undefined && before !== shown?.sentence;
    for (const { id } of answer.code) {
      const cell = cells.get(id);
      if (!(cell instanceof CodeCell)) {
        continue;
      }
      const outputs = cell.outputArea?.node.querySelectorAll(
        ':scope > .jp-OutputArea-child'
      );
      outputs?.forEach((output, i) => {
        const isAnswer = id === shown?.cell.id && i === shown.output;
        showBefore(
          output,
          isAnswer && isNew ? trans.__('Before: %1', before) : null
        );
      });
    }
  }

  private _isDisposed = false;
  private _later?: number;
  private _normalizeOthers: Debouncer;
  private _notebook: ISharedNotebook;
  private _options: IViewOptions;
  private _panel: NotebookPanel;
  private _prompts = new Map<Cell, PromptView>();
  private _refresh: Throttler;
  private _suggestions = new Map<Cell, SuggestionView>();
  private _views = new Map<Cell, QuestionView>();
}
