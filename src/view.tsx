import type { ISharedNotebook, YNotebook } from '@jupyter/ydoc';
import type { Cell, MarkdownCell } from '@jupyterlab/cells';
import { CodeCell } from '@jupyterlab/cells';
import type { NotebookPanel } from '@jupyterlab/notebook';
import type { IDisposable } from '@lumino/disposable';
import { Debouncer, Throttler } from '@lumino/polling';
import { Widget } from '@lumino/widgets';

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
  normalizeAnswers
} from './cells';
import { closedTask, hideOtherTasks, showTask } from './taskCells';
import { findingsOf, splitOf } from './tasks';
import { isPrompt } from './prompt';
import { PromptView } from './promptView';
import type { IViewOptions } from './questionView';
import { QuestionView } from './questionView';
import { showSentence } from './sentence';
import { hasSuggestion } from './suggest';
import { SuggestionView } from './suggestionView';

const CODE_CLASS = 'groundwork-code';
const FINDINGS_CLASS = 'groundwork-findings';
const FROM_FILE_CLASS = 'groundwork-from-file';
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
    this._normalizeOthers = new Debouncer(
      () => normalizeAnswers(notebook, true),
      WAIT_FOR_PAGE + (notebook.ydoc.clientID % WAIT_RANGE)
    );
    panel.content.modelContentChanged.connect(this._onChange, this);
    panel.content.model?.metadataChanged?.connect(this._onChange, this);
    panel.context.saveState?.connect(this._onChange, this);
    panel.sessionContext.statusChanged?.connect(this._onChange, this);
    panel.content.activeCellChanged?.connect(this._onActiveCell, this);
    panel.node.addEventListener('click', this._onClick, true);
    options.answers.changed.connect(this._onChange, this);
    options.prompts.changed.connect(this._onChange, this);
    options.settingsChanged.connect(this._onChange, this);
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
    this._panel.context.saveState?.disconnect(this._onChange, this);
    this._panel.sessionContext.statusChanged?.disconnect(this._onChange, this);
    content.widgets.forEach(cell => {
      cell.model?.metadataChanged?.disconnect(this._onChange, this);
      (cell as MarkdownCell).renderedChanged?.disconnect(this._onChange, this);
    });
    this._options.answers.changed.disconnect(this._onChange, this);
    this._options.prompts.changed.disconnect(this._onChange, this);
    this._options.settingsChanged.disconnect(this._onChange, this);
    this._refresh.dispose();
    this._normalizeOthers.dispose();
    this._views.forEach(view => view.dispose());
    this._views.clear();
    this._prompts.forEach(view => view.dispose());
    this._prompts.clear();
    this._suggestions.forEach(view => view.dispose());
    this._suggestions.clear();
    this._fromFile?.dispose();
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
        .flatMap(({ code }) => code.map(cell => cell.id))
    );
    const cells = new Map<string, Cell>();
    content.widgets.forEach(cell => {
      const { id, sharedModel } = cell.model;
      cells.set(id, cell);
      cell.toggleClass(CODE_CLASS, isAnswerCode(sharedModel));
      cell.toggleClass(NOT_CHOSEN_CLASS, notChosen.has(id));
      // Connecting the same slot twice has no effect.
      cell.model.metadataChanged?.connect(this._onChange, this);
      (cell as MarkdownCell).renderedChanged?.connect(this._onChange, this);
    });
    this._markFindings();
    this._showFromFile(answers, cells);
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
      let view = this._views.get(cell);
      if (!view) {
        view = new QuestionView(cell, this._panel, this._options);
        this._views.set(cell, view);
      }
      view.update(answer, answers);
      this._markSentence(answer, cells);
    }
    const waiting = answers.filter(each => this._needsPerson(each, answers));
    this._options.markTableOfContents(
      this._panel,
      new Set(waiting.map(each => each.cell.id))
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

  /** Folded code and marks look the same whether they were made here or not. */
  private _showFromFile(all: IAnswer[], cells: Map<string, Cell>): void {
    const { answers, trans } = this._options;
    const others = all.filter(
      each => !isPrompt(each) && !answers.isFromHere(this._panel, each)
    );
    const code = others
      .flatMap(answer => answer.code.map(({ id }) => cells.get(id)))
      .filter((cell): cell is Cell => cell !== undefined);
    this._unfold(new Set(code));
    const sentences: string[] = [];
    if (others.length > 0) {
      sentences.push(
        trans.__(
          'These answers are new to this browser, so someone else may have written or checked them.'
        )
      );
    }
    if (
      !answers.isOwnFile(this._panel) &&
      this._options.isTaskNotebook(this._panel)
    ) {
      sentences.push(
        trans.__(
          'The code of this task was changed outside this browser. Agents wait until you read it and click "Trust Notebook".'
        )
      );
    }
    const text = sentences.join(' ');
    if (text !== (this._fromFile?.node.title ?? '')) {
      this._fromFile?.dispose();
      this._fromFile = text ? this._headerLine(text) : null;
    }
  }

  private _headerLine(text: string): Widget {
    const line = new Widget();
    line.addClass(FROM_FILE_CLASS);
    line.node.title = text;
    const words = document.createElement('span');
    words.textContent = text;
    const trust = document.createElement('button');
    trust.type = 'button';
    trust.className = 'groundwork-link';
    trust.textContent = this._options.trans.__('Trust Notebook');
    trust.onclick = () => this._options.trustNotebook();
    line.node.append(words, trust);
    this._panel.contentHeader.addWidget(line);
    return line;
  }

  /** Does not change the file. The other cells are as in the file again. */
  private _unfold(cells: Set<Cell>): void {
    for (const cell of this._unfolded) {
      if (!cells.has(cell)) {
        this._unfolded.delete(cell);
        if (!cell.isDisposed) {
          cell.syncCollapse = true;
        }
      }
    }
    for (const cell of cells) {
      // The person can fold a cell again.
      if (!this._unfolded.has(cell)) {
        this._unfolded.add(cell);
        cell.syncCollapse = false;
        cell.inputHidden = false;
      }
    }
  }

  private _markFindings(): void {
    for (const cell of this._panel.content.widgets) {
      const isFindings = findingsOf(cell.model.sharedModel) !== undefined;
      cell.toggleClass(FINDINGS_CLASS, isFindings);
    }
  }

  private _updateSuggestions(): void {
    const { runCell, trans } = this._options;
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
          new SuggestionView(cell, this._panel, runCell, trans);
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
      let view = this._prompts.get(cell);
      if (!view) {
        view = new PromptView(cell, this._panel, this._options);
        this._prompts.set(cell, view);
      }
      view.update(answer);
    }
  }

  /** Show the first sentence of an answer larger than other output. */
  private _markSentence(answer: IAnswer, cells: Map<string, Cell>): void {
    const { answers, settings, trans } = this._options;
    const notebook = this._panel.content.model!.sharedModel;
    if (answers.isRunning(notebook, answer)) {
      // The cell that prints the answer may not have run yet.
      return;
    }
    const printed = printedAnswer(answer);
    const before = answers.previousSentence(notebook, answer.id);
    const isNew = before !== undefined && before !== printed?.sentence;
    const look = {
      isLarge: settings().largeSentence,
      before: isNew ? trans.__('Before: %1', before) : null
    };
    for (const { id } of answer.code) {
      const cell = cells.get(id);
      if (!(cell instanceof CodeCell)) {
        continue;
      }
      const outputs = cell.outputArea?.node.querySelectorAll(
        ':scope > .jp-OutputArea-child'
      );
      outputs?.forEach((output, i) => {
        const text = output.querySelector('.jp-RenderedText > pre');
        const isAnswer = id === printed?.cell.id && i === printed.output;
        if (text) {
          showSentence(text, isAnswer ? look : null);
        }
      });
    }
  }

  private _fromFile: Widget | null = null;
  private _isDisposed = false;
  private _normalizeOthers: Debouncer;
  private _options: IViewOptions;
  private _panel: NotebookPanel;
  private _prompts = new Map<Cell, PromptView>();
  private _refresh: Throttler;
  private _suggestions = new Map<Cell, SuggestionView>();
  private _unfolded = new Set<Cell>();
  private _views = new Map<Cell, QuestionView>();
}
