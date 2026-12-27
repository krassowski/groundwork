import type { ISharedNotebook } from '@jupyter/ydoc';
import { PathExt } from '@jupyterlab/coreutils';
import type { NotebookPanel } from '@jupyterlab/notebook';
import type { Contents } from '@jupyterlab/services';
import type { TranslationBundle } from '@jupyterlab/translation';
import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import type { IAnswer } from './cells';
import { endOf, findAnswer, languageIn, questionRun } from './cells';
import type { Chats, IEnded, IRequest, IShownMessage } from './chat';
import { renderQuestion, showQuestion } from './follow';
import type { IPrompt } from './format';
import { answerKey, hashOf } from './format';
import { PerNotebook } from './perNotebook';
import {
  endDoubleCheck,
  goOnMessage,
  leaveTasks,
  markStuck,
  readTasks,
  waitingTasks,
  waitsAgain,
  wantedTasks,
  workLimitsOf
} from './tasks';
import {
  addWords,
  changeSent,
  insertPrompt,
  isPrompt,
  markSent,
  messageOf,
  placeBelow,
  sentTo,
  takeBack,
  withChanges,
  writeEnded
} from './prompt';
import { readerOf } from './readers';
import { saveDocument } from './saving';

export const MAX_FILES = 8;

/** Why a task is stuck when its agent did not give a reason. */
const ENDED = 'The agent ended its turn without a finding.';

/** The words of a request that did not change the answer. */
export type IReply = Pick<IEnded, 'words' | 'ending'>;

export interface IOwnWords {
  words: string;
  /** Not set when the person asks another question. */
  assumption?: number;
}

export interface IAboutOptions {
  own?: IOwnWords;
  /** How many findings the agent has to double-check. */
  doubleChecks?: number;
}

interface IMessageAbout {
  text: string;
  request: IRequest;
}

/** What this page knows about the questions of one notebook, by their IDs. */
class NotebookState {
  /** The answers with a request of this person that is open or has just ended. */
  asked = new Set<string>();
  /** What the person changed since the last question. */
  changes: string[] = [];
  problems = new Map<string, string>();
  replies = new Map<string, IReply>();
  sending = new Set<string>();
  /** Settles when the chat has the last request about an answer. It does not reject. */
  lastSent: Promise<unknown> = Promise.resolve();
}

export class Prompts {
  constructor(private _options: Prompts.IOptions) {
    const { chats, openNotebook } = _options;
    chats.changed.connect(() => this._changed.emit());
    chats.ended.connect((_, { notebook, prompt, request, words, ending }) => {
      const model = openNotebook(notebook);
      if (!model) {
        // After a reload, the chat reports the end again.
        return;
      }
      const state = this._states.of(model);
      if (isSentHere(notebook, prompt)) {
        state.asked.add(prompt);
        if (!chats.state(prompt, notebook)) {
          forgetSent(notebook, prompt);
        }
      }
      const answer = findAnswer(model, prompt);
      if (answer?.record.split && request.double_checks) {
        const agent = request.agent ?? _options.trans.__('the agent');
        this._endDoubleCheck(notebook, answer, { words, ending }, agent);
        return;
      }
      if (answer && !chats.state(prompt, notebook)) {
        this._endTasks(notebook, answer);
      }
      const known = answer && questionRun(answer);
      if (known?.words || known?.sent?.ended) {
        // The chat reports the end of the question again after a reload of the
        // page.
        return;
      }
      if (answer && isPrompt(answer)) {
        if (sentTo(answer) && (words || ending)) {
          writeEnded(model, prompt, { words, ending });
          this._options.save(notebook);
        }
      } else if (
        answer?.record.split
          ? words && !ending && waitingTasks(answer).length > 0
          : answer && this._isAsAsked(notebook, state, answer)
      ) {
        state.replies.set(prompt, { words, ending });
        this._changed.emit();
      }
    });
  }

  /** The agent of the chat ends after its subagents, so nobody works on these tasks. */
  private _endTasks(path: string, answer: IAnswer): void {
    const { openNotebook, save } = this._options;
    const left = readTasks(answer).filter(({ state }) => state === 'working');
    for (const { name } of left) {
      markStuck(openNotebook(path)!, answer.id, name, ENDED);
    }
    if (left.length > 0) {
      save(path);
    }
  }

  private _endDoubleCheck(
    path: string,
    answer: IAnswer,
    { words, ending }: IReply,
    agent: string
  ): void {
    const { openNotebook, save } = this._options;
    const { double_check: known } = questionRun(answer);
    if (known?.by) {
      // After a reload, the chat reports the end again.
      return;
    }
    const model = openNotebook(path)!;
    if (known) {
      endDoubleCheck(model, answer.id, ending ? undefined : agent);
      save(path);
    }
    const { asked, replies } = this._states.of(model);
    const isUnread = !ending && !known && words !== '';
    if (asked.has(answer.id) && (ending === 'closed' || isUnread)) {
      replies.set(answer.id, { words, ending });
      this._changed.emit();
    }
  }

  /** Emitted when the state of a question changes outside of its notebook. */
  get changed(): ISignal<this, void> {
    return this._changed;
  }

  get chats(): Chats {
    return this._options.chats;
  }

  private _of({ content }: NotebookPanel): NotebookState {
    return this._states.of(content.model!.sharedModel);
  }

  isSending(panel: NotebookPanel, id: string): boolean {
    return this._of(panel).sending.has(id);
  }

  /** Why a question did not reach an agent. */
  problem(panel: NotebookPanel, id: string): string | null {
    return this._of(panel).problems.get(id) ?? null;
  }

  /** What the agent said about an answer that has not changed since. */
  reply(panel: NotebookPanel, answer: IAnswer): IReply | null {
    const state = this._of(panel);
    return answer.record.split ||
      this._isAsAsked(panel.context.localPath, state, answer)
      ? (state.replies.get(answer.id) ?? null)
      : null;
  }

  /** Whether the answer is unchanged since this person asked about it. */
  private _isAsAsked(
    path: string,
    { asked }: NotebookState,
    { id, cell }: IAnswer
  ): boolean {
    const request = asked.has(id) ? this.chats.request(id, path) : undefined;
    // An answer that the agent writes again has a new cell.
    return (
      request?.cell_id === cell.id &&
      request.text_hash === hashOf(cell.getSource())
    );
  }

  forgetReply(panel: NotebookPanel, id: string): void {
    this._of(panel).replies.delete(id);
    this._changed.emit();
  }

  noteChange(panel: NotebookPanel, change: string): void {
    if (this._options.tellsChanges()) {
      this._of(panel).changes.push(change);
    }
  }

  private _takeChanges(panel: NotebookPanel): string[] {
    return this._of(panel).changes.splice(0);
  }

  async add(panel: NotebookPanel, prompt: IPrompt, text = ''): Promise<void> {
    const { content } = panel;
    const notebook = content.model!.sharedModel;
    const after = prompt.cell
      ? notebook.cells.findIndex(cell => cell.id === prompt.cell)
      : content.activeCellIndex;
    const index = placeBelow(notebook, after);
    const replaced = emptyCellAt(notebook, index - 1);
    const id = insertPrompt(notebook, replaced ?? index, prompt, text);
    if (replaced !== null) {
      notebook.deleteCell(replaced + 1);
    }
    await this.focus(panel, id);
  }

  /** Returns the ID of the question. */
  async addAtEnd(panel: NotebookPanel): Promise<string> {
    const notebook = panel.content.model!.sharedModel;
    const end = endOf(notebook);
    const id = insertPrompt(notebook, end, {});
    notebook.deleteCellRange(end + 1, notebook.cells.length);
    await this.focus(panel, id);
    return id;
  }

  async focus(panel: NotebookPanel, id: string): Promise<void> {
    const { content } = panel;
    const answer = findAnswer(content.model!.sharedModel, id);
    if (!answer) {
      return;
    }
    content.activeCellIndex = answer.index;
    await content.scrollToItem(answer.index, 'smart').catch(() => undefined);
    const cell = content.widgets[answer.index];
    await cell.ready;
    content.mode = 'edit';
    const { editor } = cell;
    editor?.focus();
    editor?.setCursorPosition(
      editor.getPositionAt(editor.model.sharedModel.getSource().length)!
    );
  }

  async send(panel: NotebookPanel, id: string): Promise<void> {
    const { chats, trans } = this._options;
    const notebook = panel.content.model!.sharedModel;
    const answer = findAnswer(notebook, id);
    const { problems, sending } = this._of(panel);
    if (
      !answer ||
      !isPrompt(answer) ||
      sentTo(answer) ||
      sending.has(id) ||
      answer.question === ''
    ) {
      return;
    }
    problems.delete(id);
    sending.add(id);
    this._changed.emit();
    let isSent = false;
    try {
      // The agent can read the notebook from its file.
      await saveDocument(panel.context);
      const path = panel.context.localPath;
      const agents = await chats.agents(path);
      if (agents.length === 0) {
        problems.set(id, 'no agent');
        return;
      }
      markSent(notebook, id, agents.length === 1 ? agents[0] : undefined);
      noteSentHere(path, id);
      const agent = await chats.send(
        path,
        id,
        withChanges(messageOf(notebook, path, answer), this._takeChanges(panel))
      );
      isSent = true;
      changeSent(notebook, id, sent => ({ ...sent, ...(agent && { agent }) }));
      this._options.focusNotebook(panel);
      // After a reload, the page has to find the question as sent.
      this._options.save(path);
    } catch (reason) {
      takeBack(notebook, id);
      problems.set(
        id,
        trans.__('The question was not sent. %1', (reason as Error).message)
      );
    } finally {
      sending.delete(id);
      this._changed.emit();
      if (!isSent && this._options.isInFront(panel)) {
        await this._focusAgain(panel, id);
      }
    }
  }

  private async _focusAgain(panel: NotebookPanel, id: string): Promise<void> {
    const { activeCell, model } = panel.content;
    const cell = findAnswer(model!.sharedModel, id)?.cell;
    if (cell && cell.id === activeCell?.model.id) {
      await this.focus(panel, id);
    }
  }

  /** Returns whether the chat took the request. */
  async sendAbout(
    panel: NotebookPanel,
    id: string,
    text: string,
    { own, doubleChecks }: IAboutOptions = {}
  ): Promise<boolean> {
    const { localPath } = panel.context;
    if (this.isSending(panel, id) || this.chats.state(id, localPath)) {
      // The person clicked twice.
      return false;
    }
    const cell = findAnswer(panel.content.model!.sharedModel, id)?.cell;
    const request: IRequest = {
      ...(cell && { cell_id: cell.id, text_hash: hashOf(cell.getSource()) }),
      ...own,
      ...(doubleChecks ? { double_checks: doubleChecks } : {})
    };
    return this._sendInTurn(panel, id, () => ({ text, request }));
  }

  /**
   * Asks for an agent for each of these tasks, or for each task that waits. The
   * message takes the place of a request that still waits in the chat and has
   * its tasks too, because the agent of the chat needs a turn for each message.
   */
  async askForAgents(
    panel: NotebookPanel,
    id: string,
    names?: string[]
  ): Promise<void> {
    if (names) {
      const { sharedModel } = panel.context.model;
      const answer = findAnswer(sharedModel, id)!;
      const left = this.unaskedTasks(panel, answer).filter(
        name => !names.includes(name)
      );
      // `next_task` would give these before the tasks of this request.
      leaveTasks(sharedModel, id, left);
    }
    await this._sendInTurn(panel, id, () => this._requestFor(panel, id, names));
  }

  /** After the person took back what was asked of the agents of these tasks. */
  async updateRequest(
    panel: NotebookPanel,
    id: string,
    names: string[]
  ): Promise<void> {
    const { waiting } = this.chats.askedTasks(id, panel.context.localPath);
    if (names.some(name => waiting.includes(name))) {
      await this.askForAgents(panel, id, waiting);
    }
  }

  /** The tasks that wait for another agent, although no agent has a request for them. */
  unaskedTasks(panel: NotebookPanel, answer: IAnswer): string[] {
    if (this.isSending(panel, answer.id)) {
      return [];
    }
    const { localPath } = panel.context;
    const { started, waiting } = this.chats.askedTasks(answer.id, localPath);
    const asked = [...started, ...waiting];
    return readTasks(answer)
      .filter(task => waitsAgain(task) && !asked.includes(task.name))
      .map(({ name }) => name);
  }

  /** Null when none of these tasks waits any more. */
  private _requestFor(
    { context: { localPath, model } }: NotebookPanel,
    id: string,
    names?: string[]
  ): IMessageAbout | null {
    const answer = findAnswer(model.sharedModel, id);
    if (!answer) {
      return null;
    }
    const { waiting } = this.chats.askedTasks(id, localPath);
    // After "Stop", only the tasks that the person asked for since then.
    const listOpen = workLimitsOf(answer).halted ? wantedTasks : waitingTasks;
    const tasks = listOpen(answer).filter(
      name => !names || names.includes(name) || waiting.includes(name)
    );
    if (tasks.length === 0) {
      this.chats.cancel(id, localPath, true);
      return null;
    }
    return { text: goOnMessage(answer, tasks), request: { tasks } };
  }

  /** `compose` runs when the chat has the requests before this one. */
  private _sendInTurn(
    panel: NotebookPanel,
    id: string,
    compose: () => IMessageAbout | null
  ): Promise<boolean> {
    const state = this._of(panel);
    state.sending.add(id);
    const sent = state.lastSent.then(() => this._sendNow(panel, id, compose));
    state.lastSent = sent;
    return sent;
  }

  private async _sendNow(
    panel: NotebookPanel,
    id: string,
    compose: () => IMessageAbout | null
  ): Promise<boolean> {
    const { chats, trans } = this._options;
    const path = panel.context.localPath;
    const { asked, problems, replies, sending } = this._of(panel);
    replies.delete(id);
    problems.delete(id);
    sending.add(id);
    this._changed.emit();
    try {
      await saveDocument(panel.context);
      if ((await chats.agents(path)).length === 0) {
        problems.set(id, 'no agent');
        return false;
      }
      const message = compose();
      if (message) {
        const text = withChanges(message.text, this._takeChanges(panel));
        asked.add(id);
        noteSentHere(path, id);
        await chats.send(path, id, text, message.request);
        this._options.focusNotebook(panel);
      }
      return true;
    } catch (reason) {
      forgetSent(path, id);
      problems.set(
        id,
        trans.__('The request was not sent. %1', (reason as Error).message)
      );
      return false;
    } finally {
      sending.delete(id);
      this._changed.emit();
    }
  }

  /** The request about an answer that an agent has not finished. */
  openRequest(panel: NotebookPanel, id: string): ReturnType<Chats['request']> {
    const { localPath } = panel.context;
    return this.chats.state(id, localPath)
      ? this.chats.request(id, localPath)
      : undefined;
  }

  /** What was asked about an answer that is not new since. */
  ownWords(panel: NotebookPanel, { id, cell }: IAnswer): IOwnWords | undefined {
    const { localPath } = panel.context;
    const request = this._of(panel).asked.has(id)
      ? this.chats.request(id, localPath)
      : this.openRequest(panel, id);
    return request?.words !== undefined && request.cell_id === cell.id
      ? { words: request.words, assumption: request.assumption }
      : undefined;
  }

  /** The notebook can be without a chat. */
  async loadChat({ context }: NotebookPanel): Promise<void> {
    await this.chats.follow(context.localPath).catch(() => undefined);
  }

  /** The agent can still work on a question from before a reload. */
  follow({ context }: NotebookPanel, id: string): void {
    const { localPath } = context;
    // A chat opens only after a click, or for a question that was sent here.
    if (!this._followed.has(localPath) && isSentHere(localPath, id)) {
      this._followed.add(localPath);
      this.chats.follow(localPath).catch(reason => {
        console.warn(`The chat of ${localPath} was not loaded.`, reason);
      });
    }
  }

  async sendAgain(panel: NotebookPanel, id: string): Promise<void> {
    takeBack(panel.content.model!.sharedModel, id);
    await this.send(panel, id);
  }

  async keepMessage(
    panel: NotebookPanel,
    message: IShownMessage
  ): Promise<void> {
    const id = addWords(panel.content.model!.sharedModel, message);
    renderQuestion(panel, id);
    await showQuestion(panel, id);
  }

  /** Also cancels a question or a request that the agent has not started. */
  stop(panel: NotebookPanel, id: string): void {
    this._stopNow(panel, id);
    if (this.isSending(panel, id)) {
      // The chat does not have the message yet.
      void this._of(panel).lastSent.then(() => this._stopNow(panel, id));
    }
  }

  private _stopNow(panel: NotebookPanel, id: string): void {
    const { chats } = this._options;
    const { localPath } = panel.context;
    const kind = chats.isAvailable && chats.state(id, localPath)?.kind;
    if (kind) {
      chats.cancel(id, localPath);
    }
    if (kind === 'waiting') {
      forgetSent(localPath, id);
    } else if (kind) {
      chats.stop(localPath).catch(reason => {
        console.error('The agent was not stopped.', reason);
      });
    }
  }

  cancel(panel: NotebookPanel, id: string): void {
    const { chats } = this._options;
    const { localPath } = panel.context;
    const { sharedModel } = panel.content.model!;
    leaveTasks(sharedModel, id, chats.askedTasks(id, localPath).waiting);
    chats.cancel(id, localPath);
    forgetSent(localPath, id);
    const answer = findAnswer(sharedModel, id);
    if (answer && isPrompt(answer)) {
      this.change(panel, id);
    }
  }

  change(panel: NotebookPanel, id: string): void {
    takeBack(panel.content.model!.sharedModel, id);
    // After a reload, the page must not find the question as sent.
    this._options.save(panel.context.localPath);
    void this.focus(panel, id);
  }

  async dataFiles(panel: NotebookPanel): Promise<string[]> {
    const folder = PathExt.dirname(panel.context.localPath);
    const { content } = await this._options.contents.get(folder);
    return (content as Contents.IModel[])
      .map(file => file.name)
      .filter(name => readerOf(name, 'python') !== null)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, MAX_FILES);
  }

  startFrom(panel: NotebookPanel, id: string, file: string): void {
    const notebook = panel.content.model!.sharedModel;
    const answer = findAnswer(notebook, id);
    const code = notebook.cells.map(cell => cell.getSource());
    const source = readerOf(file, languageIn(notebook), freeVariable(code));
    if (!answer || !source || code.some(each => each.includes(file))) {
      return;
    }
    notebook.insertCell(answer.index, { cell_type: 'code', source });
    this._options.runCell(panel, answer.index);
    void this.focus(panel, id);
  }

  private _changed = new Signal<this, void>(this);
  /** The notebooks whose chat was loaded, or could not be loaded. */
  private _followed = new Set<string>();
  private _states = new PerNotebook(() => new NotebookState());
}

export namespace Prompts {
  export interface IOptions {
    chats: Chats;
    contents: Contents.IManager;
    openNotebook: (path: string) => ISharedNotebook | undefined;
    runCell: (panel: NotebookPanel, index: number) => void;
    save: (path: string) => void;
    isInFront: (panel: NotebookPanel) => boolean;
    focusNotebook: (panel: NotebookPanel) => void;
    tellsChanges: () => boolean;
    trans: TranslationBundle;
  }
}

const SENT_KEY = 'whybook-groundwork:sent';
const MAX_SENT = 100;

/** The questions that this browser sent and that have no reply yet. */
function sentHere(): string[] {
  try {
    return JSON.parse(window.localStorage.getItem(SENT_KEY) ?? '[]');
  } catch {
    // A browser can block its storage.
    return [];
  }
}

function writeSent(sent: string[]): void {
  try {
    const text = JSON.stringify(sent.slice(-MAX_SENT));
    window.localStorage.setItem(SENT_KEY, text);
  } catch {
    // A browser can block its storage, or it can be full.
  }
}

function isSentHere(path: string, id: string): boolean {
  return sentHere().includes(answerKey(path, id));
}

function noteSentHere(path: string, id: string): void {
  writeSent([...sentHere(), answerKey(path, id)]);
}

function forgetSent(path: string, id: string): void {
  writeSent(sentHere().filter(each => each !== answerKey(path, id)));
}

/** `data`, or `data_2` and so on when the notebook uses the name. */
function freeVariable(code: string[]): string {
  const used = new Set(code.flatMap(each => each.match(/\w+/g) ?? []));
  let name = 'data';
  for (let number = 2; used.has(name); number++) {
    name = `data_${number}`;
  }
  return name;
}

/** The index of an empty cell that a question can replace. */
function emptyCellAt(notebook: ISharedNotebook, index: number): number | null {
  const cell = notebook.cells[index];
  return cell && cell.getSource().trim() === '' ? index : null;
}
