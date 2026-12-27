import type {
  ISharedCell,
  ISharedCodeCell,
  ISharedNotebook,
  YNotebook
} from '@jupyter/ydoc';
import type { INotebookContent, IOutput } from '@jupyterlab/nbformat';
import type { NotebookPanel } from '@jupyterlab/notebook';
import type { CommandRegistry } from '@lumino/commands';
import type { IMessageHandler, Message } from '@lumino/messaging';
import { MessageLoop } from '@lumino/messaging';
import { digest } from 'lib0/hash/sha256';

import type { IAnswer } from './cells';
import { findAnswer, questionRecord, readAnswers } from './cells';
import type { IAssumption, IQuestionRecord } from './format';
import { checkOf, METADATA_KEY } from './format';
import { shownCells } from './shownCells';
import { readRecord, writeQuestion } from './text';

const NOT_TRUSTED =
  'The tasks of this question can come from another person, with their names, their instructions, their setup code and the messages to the agents. Ask the person to read them below the question, under "What each agent has to do" and "What the agents told each other", and then to run the command "Trust Notebook".';

/** The code that the page did not show, and that nobody read in this browser. */
export class HiddenCodeError extends Error {
  constructor(
    notebook: ISharedNotebook,
    public cells: ISharedCodeCell[]
  ) {
    const names = cells
      .slice(0, MAX_NAMED)
      .map(cell => `${notebook.cells.indexOf(cell) + 1} (ID ${cell.id})`);
    const rest = cells.length - names.length;
    const others = rest > 0 ? `, and ${rest} more` : '';
    super(
      `The code did not run, because it needs cells whose code the person has not seen, and it can come from another person: cell ${names.join(', cell ')}${others}. Ask the person to look at these cells in the notebook, or to run the command "Trust Notebook" in it.`
    );
  }
}

const MAX_NAMED = 5;

const STORAGE_KEY = 'whybook-groundwork:trusted';

/** The storage of a browser holds about 5 million characters for all pages. */
const MAX_CHARACTERS = 1_000_000;

/** The length of a hash in bytes. */
const HASH_LENGTH = 18;
const HASH = /[A-Za-z0-9+/]{24}/g;

/**
 * The hidden code that runs without a click: an agent wrote it in this browser,
 * the page showed it, or the person trusted the notebook. A change on this page
 * keeps the trust, and a change that comes with the file ends it. The server
 * marks an unread notebook as trusted once JupyterLab saves it, so the browser
 * keeps the hashes of what it saved.
 */
export class TrustedCode {
  /** Call it before this page changes the notebook. */
  watch(panel: NotebookPanel): void {
    this._of(panel);
  }

  /** After an agent wrote these cells. The question can have text of others. */
  noteWritten(
    panel: NotebookPanel,
    { id, assumes, split }: IQuestionRecord,
    cells: string[] = []
  ): void {
    const answer = findAnswer(panel.context.model.sharedModel, id);
    // The text of a comment can lose spaces, so this reads it as the cell does.
    const sent = readRecord(writeQuestion('', { id: 'a', assumes, split }))!;
    if (answer?.code.every(cell => cells.includes(cell.getSource()))) {
      const trust = this._of(panel);
      trust.addCode(answer.code);
      if (commentsOf(answer.record) === commentsOf(sent)) {
        trust.addAnswers([answer]);
      }
    }
  }

  /** After the person read the notebook. */
  trustNotebook(panel: NotebookPanel): void {
    this._of(panel).trustAll();
  }

  has(panel: NotebookPanel, answer: IAnswer): boolean {
    return this._of(panel).has(answer);
  }

  /** Another page of this browser can have the trust of the person since. */
  readAgain(panel: NotebookPanel): void {
    this._of(panel).trustStored();
  }

  /** The person has read this evidence, but not the whole answer. */
  noteRead(panel: NotebookPanel, assumption: IAssumption): void {
    this._of(panel).read.add(evidenceCode(assumption));
  }

  canRunEvidence(
    panel: NotebookPanel,
    answer: IAnswer,
    assumption: IAssumption
  ): boolean {
    const { read } = this._of(panel);
    return (
      this.has(panel, answer) ||
      !assumption.evidence ||
      read.has(evidenceCode(assumption))
    );
  }

  /** The cells that have to be on the page before their code runs. */
  hiddenCode(
    panel: NotebookPanel,
    cells: ISharedCodeCell[]
  ): ISharedCodeCell[] {
    return this._of(panel).hiddenCode(cells);
  }

  /** For the notebook of a task, which can run without a tab. */
  noteFile(content: INotebookContent): void {
    storeHashes([codeHash(content)]);
  }

  /** Whether this browser saved all code of the notebook as it is now. */
  isOwnFile(panel: NotebookPanel): boolean {
    return this._of(panel).isOwnFile;
  }

  /** Throws an error for the agent when the file can be of another person. */
  requireOwnFile(panel: NotebookPanel): void {
    if (!this.isOwnFile(panel)) {
      throw new Error(
        `The code of ${panel.context.localPath} is not as this browser saved it, so it can come from another person. Ask the person to open the notebook, to read it, and then to run the command "Trust Notebook" in it.`
      );
    }
  }

  private _of(panel: NotebookPanel): NotebookTrust {
    const { sharedModel } = panel.context.model;
    let trust = this._notebooks.get(sharedModel);
    if (!trust) {
      trust = new NotebookTrust(panel);
      this._notebooks.set(sharedModel, trust);
    }
    // A notebook can have a second tab, and the first one can close.
    trust.panel = panel;
    if (!this._panels.has(panel)) {
      this._panels.add(panel);
      MessageLoop.installMessageHook(panel, this._onMessage);
    }
    return trust;
  }

  /** The person can see the tab between these two messages. */
  private _onMessage = (
    handler: IMessageHandler,
    { type }: Message
  ): boolean => {
    const panel = handler as NotebookPanel;
    const isSeen = type === 'after-show' || type === 'before-hide';
    // Lumino also hides a tab that JupyterLab has closed.
    if (isSeen && panel.content.model) {
      this._of(panel).noteShown();
    }
    return true;
  };

  private _notebooks = new WeakMap<ISharedNotebook, NotebookTrust>();
  private _panels = new WeakSet<NotebookPanel>();
}

class NotebookTrust {
  constructor(public panel: NotebookPanel) {
    const { context } = panel;
    this._notebook = context.model.sharedModel;
    this._cells = new Set(this._notebook.cells);
    this._onLoad();
    this._notebook.changed.connect((_, { cellsChange }) => {
      if (cellsChange) {
        this._onCells();
      }
    });
    this._followOthers();
    context.saveState.connect((_, state) => this._onSave(state));
    context.model.stateChanged.connect((model, { name, newValue }) => {
      // The server saves a shared notebook, and this page only hears of it.
      if (model.collaborative && name === 'dirty' && !newValue) {
        this._onSave('completed');
      }
    });
  }

  /** The evidence that the person ran with a click. */
  read = new Set<string>();

  isOwnFile = false;

  has({ cell, code }: IAnswer): boolean {
    return [cell, ...code].every(each => this._own.has(each));
  }

  addAnswers(answers: IAnswer[]): void {
    this._own.add(answers.flatMap(({ cell, code }) => [cell, ...code]));
  }

  addCode(cells: ISharedCell[]): void {
    this._code.add(cells);
  }

  trustAll(): void {
    this.isOwnFile = true;
    this.addCode(this._codeCells());
    this.addAnswers(readAnswers(this._notebook));
    storeHashes(this._hashes());
  }

  trustStored(): void {
    const stored = new Set(readHashes());
    const isEmpty = this._codeCells().every(cell => !cell.getSource().trim());
    if (isEmpty || stored.has(this._codeHash())) {
      this.isOwnFile = true;
      this.addCode(this._codeCells());
    }
    const answers = readAnswers(this._notebook);
    this.addAnswers(answers.filter(each => stored.has(this._hashOf(each))));
  }

  hiddenCode(cells: ISharedCodeCell[]): ISharedCodeCell[] {
    if (cells.every(cell => this._isKnown(cell))) {
      return [];
    }
    this.trustStored();
    this._noteVisible();
    return cells.filter(cell => !this._isKnown(cell));
  }

  /** Code that was on the page stays known when the person hides it. */
  noteShown(): void {
    const shown = shownCells(this.panel);
    this.addCode(
      this._codeCells().filter(
        cell => shown.has(cell.id) && !this._code.has(cell)
      )
    );
  }

  /** An agent can open a notebook in a tab that nobody looks at. */
  private _noteVisible(): void {
    if (this.panel.isVisible) {
      this.noteShown();
    }
  }

  private _onLoad(): void {
    this.isOwnFile = false;
    this.trustStored();
    this._noteVisible();
  }

  private _onCells(): void {
    const { cells } = this._notebook;
    const isLoad = !cells.some(cell => this._cells.has(cell));
    const added = cells.filter(cell => !this._cells.has(cell));
    this._cells = new Set(cells);
    this._own.forgetOthers(this._cells);
    this._code.forgetOthers(this._cells);
    if (isLoad) {
      this._onLoad();
      return;
    }
    // Moved, copied and restored cells are new, and so are the parts of a split cell.
    this._own.addKnown(added);
    this._code.addKnown(added);
    this._noteVisible();
    this._own.add(added.filter(cell => this._code.has(cell)));
    if (added.some(cell => questionRecord(cell) && !this._own.has(cell))) {
      // The person can paste an answer of another notebook.
      this.trustStored();
    }
  }

  /** Another person can write in the notebook at the same time. */
  private _followOthers(): void {
    const { ydoc } = this._notebook as YNotebook;
    const known = [this._own, this._code];
    let before: Set<string>[];
    ydoc.on('beforeTransaction', ({ local }) => {
      if (!local) {
        before = known.map(each => each.texts());
      }
    });
    ydoc.on('afterTransaction', ({ local }) => {
      if (!local) {
        known.forEach((each, i) => each.keep(before[i]));
      }
    });
  }

  private _onSave(state: string): void {
    // The file stays as it was when the save fails, so its hashes stay too.
    if (state === 'started' || state === 'completed') {
      this._noteVisible();
      storeHashes(this._hashes());
    }
    if (state === 'completed') {
      this.isOwnFile = this._isAllKnown();
    }
  }

  private _hashes(): string[] {
    const trusted = readAnswers(this._notebook).filter(each => this.has(each));
    return [
      ...trusted.flatMap(each => [
        this._hashOf(each),
        this._hashOf(each, false)
      ]),
      ...(this._isAllKnown() ? [this._codeHash()] : [])
    ];
  }

  private _isKnown(cell: ISharedCell): boolean {
    return this._code.has(cell) || this._own.has(cell);
  }

  private _isAllKnown(): boolean {
    return this._codeCells().every(cell => this._isKnown(cell));
  }

  private _codeCells(): ISharedCodeCell[] {
    return this._notebook.cells.filter(
      (cell): cell is ISharedCodeCell => cell.cell_type === 'code'
    );
  }

  private _codeHash(): string {
    return codeHash({
      cells: this._codeCells().map(cell => ({
        cell_type: cell.cell_type,
        source: cell.getSource()
      })),
      metadata: this._notebook.getMetadata()
    });
  }

  /** Some tools save a notebook without its outputs, which cannot mislead. */
  private _hashOf({ id, cell, code }: IAnswer, hasOutputs = true): string {
    const outputs = code.map(each => (hasOutputs ? this._outputsOf(each) : ''));
    return sha256([id, [cell, ...code].map(textOfCell), outputs]);
  }

  /** Empty without outputs. A save would take seconds with 50 MB of them. */
  private _outputsOf(cell: ISharedCodeCell): string {
    let hash = this._outputs.get(cell);
    if (hash === undefined) {
      const outputs = cell.getOutputs().map(contentOf);
      hash = outputs.length > 0 ? sha256(outputs) : '';
      this._outputs.set(cell, hash);
      cell.changed.connect(this._forgetOutputs, this);
    }
    return hash;
  }

  private _forgetOutputs(cell: ISharedCell): void {
    this._outputs.delete(cell);
  }

  private _cells: Set<ISharedCell>;
  private _code = new KnownCells(cell => cell.getSource());
  private _notebook: ISharedNotebook;
  private _outputs = new WeakMap<ISharedCell, string>();
  /** The questions of the answers, and their code. */
  private _own = new KnownCells(textOfCell);
}

/** Cells that stay known when this page edits, moves, copies or restores them. */
class KnownCells {
  constructor(private _textOf: (cell: ISharedCell) => string) {}

  has(cell: ISharedCell): boolean {
    return this._texts.has(cell);
  }

  add(cells: ISharedCell[]): void {
    for (const cell of cells) {
      this._texts.set(cell, this._textOf(cell));
      cell.changed.connect(this._onChange, this);
    }
  }

  /** The cells with a text that is known, or that was before a cell left. */
  addKnown(cells: ISharedCell[]): void {
    const texts = this.texts();
    this.add(cells.filter(cell => texts.has(this._textOf(cell))));
  }

  texts(): Set<string> {
    return new Set([...this._texts.values(), ...this._removed]);
  }

  /** After cells left the notebook. */
  forgetOthers(cells: Set<ISharedCell>): void {
    for (const [cell, text] of this._texts) {
      if (!cells.has(cell)) {
        this._texts.delete(cell);
        this._removed.add(text);
      }
    }
  }

  /** Forget the cells with another text. */
  keep(texts: Set<string>): void {
    for (const [cell, text] of this._texts) {
      if (!texts.has(text)) {
        this._texts.delete(cell);
      }
    }
  }

  private _onChange(cell: ISharedCell): void {
    if (this._texts.has(cell)) {
      this._texts.set(cell, this._textOf(cell));
    }
  }

  private _removed = new Set<string>();
  private _texts = new Map<ISharedCell, string>();
}

/** All code of a question that only its source shows, and what its tasks are. */
function commentsOf({ assumes, split }: IQuestionRecord): string {
  return canonical({ assumes, split });
}

/** The evidence with the check that runs after it. */
function evidenceCode(assumption: IAssumption): string {
  return canonical([assumption.evidence?.code, checkOf(assumption)]);
}

/** Its source, and what this extension keeps in its metadata. */
function textOfCell(cell: ISharedCell): string {
  const own = Object.entries(cell.getMetadata()).filter(([key]) =>
    key.startsWith(METADATA_KEY)
  );
  return canonical([cell.cell_type, cell.getSource(), Object.fromEntries(own)]);
}

/** A file can have the lines of a text in a list. */
function contentOf({ text, data, ename, evalue, traceback }: IOutput): string {
  const isText = (each: unknown): boolean => typeof each === 'string';
  return JSON.stringify(
    [text, data, ename, evalue, traceback].map(sorted),
    (_, each) =>
      Array.isArray(each) && each.every(isText) ? each.join('') : each
  );
}

interface IFileContent {
  cells: { cell_type: unknown; source: string | string[] }[];
  metadata: INotebookContent['metadata'];
}

/** The kernel, and the code that runs in it. */
function codeHash({ cells, metadata }: IFileContent): string {
  const code = cells
    .filter(cell => cell.cell_type === 'code')
    .map(({ source }) => (Array.isArray(source) ? source.join('') : source));
  return sha256([metadata.kernelspec?.name, code]);
}

function sha256(value: unknown): string {
  const bytes = new TextEncoder().encode(canonical(value));
  return btoa(String.fromCharCode(...digest(bytes).slice(0, HASH_LENGTH)));
}

/** The server sorts the keys of a file. */
function canonical(value: unknown): string {
  return JSON.stringify(sorted(value));
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries.map(([key, each]) => [key, sorted(each)]));
}

/** Throws an error for the agent when the tasks can be of another person. */
export function requireTrustedTasks(
  trusted: TrustedCode,
  panel: NotebookPanel,
  question: IAnswer
): void {
  if (!trusted.has(panel, question)) {
    trusted.readAgain(panel);
  }
  if (!trusted.has(panel, question)) {
    throw new Error(NOT_TRUSTED);
  }
}

/** Calls `onTrust` when the person has accepted the command "Trust Notebook". */
export function whenTrusted(
  commands: CommandRegistry,
  current: () => NotebookPanel | null,
  onTrust: (panel: NotebookPanel) => void
): void {
  commands.commandExecuted.connect((_, { id, result }) => {
    const panel = id === 'notebook:trust' ? current() : null;
    if (panel) {
      void result
        .then((reply?: { trusted: boolean }) => {
          // Jupyter Notebook 7.6 gives no result, and "Cancel" leaves text cells.
          const { widgets } = panel.content;
          if (reply?.trusted ?? widgets.every(({ model }) => model.trusted)) {
            onTrust(panel);
          }
        })
        .catch(() => undefined);
    }
  });
}

/** Of all notebooks. The one that this browser saved last is at the end. */
function readHashes(): string[] {
  try {
    return window.localStorage.getItem(STORAGE_KEY)?.match(HASH) ?? [];
  } catch {
    // A browser can block its storage. The code then waits for a click.
    return [];
  }
}

function storeHashes(hashes: string[]): void {
  const own = new Set(hashes);
  const others = readHashes().filter(hash => !own.has(hash));
  const text = [...others, ...own].join(' ');
  try {
    window.localStorage.setItem(STORAGE_KEY, text.slice(-MAX_CHARACTERS));
  } catch {
    // A browser can block its storage, or it can be full.
  }
}
