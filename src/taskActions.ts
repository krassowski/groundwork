import type { ISharedNotebook } from '@jupyter/ydoc';
import type { NotebookPanel } from '@jupyterlab/notebook';

import { findAnswer } from './cells';
import type { IAboutOptions } from './prompts';
import type { IViewOptions } from './questionView';
import type { ITask, ITasksRequest } from './tasks';
import {
  goOnMessage,
  haltTasks,
  noteTold,
  readTasks,
  releaseTask,
  reopenTasks,
  resumeTask,
  stoppedMessage,
  stoppedTaskMessage,
  stopTask,
  takenMessage,
  taskNamed,
  undoBothRight,
  undoRequest,
  undoTask,
  wantedTasks,
  writeBothRight,
  writeWorkLimits
} from './tasks';

export interface IReopenOptions {
  /** Whether the tasks that no agent has started have to wait. */
  keepLimit?: boolean;
  /** The tasks whose agents get the message. By default, all of them. */
  to?: string[];
}

/** What the person asks of the agents of a question, in its cell or in the tab of their messages. */
export class TaskActions {
  constructor(
    private _panel: NotebookPanel,
    /** The ID of the question. */
    private _id: string,
    private _options: Pick<
      IViewOptions,
      'answers' | 'copy' | 'onStop' | 'prompts' | 'saveFindings' | 'stopTask'
    >
  ) {}

  /** Without a chat, the request is copied. Settles with false when it failed. */
  async send(text: string, options?: IAboutOptions): Promise<boolean> {
    const { copy, prompts } = this._options;
    if (prompts.chats.isAvailable) {
      return prompts.sendAbout(this._panel, this._id, text, options);
    }
    await copy(text);
    return true;
  }

  /** Asks for an agent for each of these tasks, or for each task that waits. */
  async goOn(names?: string[]): Promise<void> {
    const { copy, prompts } = this._options;
    const answer = findAnswer(this._notebook, this._id);
    if (prompts.chats.isAvailable) {
      await prompts.askForAgents(this._panel, this._id, names);
    } else if (answer) {
      // This one replaces an earlier request in the clipboard.
      await copy(goOnMessage(answer, names && wantedTasks(answer)));
    }
  }

  /** Agents can take all tasks that wait. `note` is for all of them. */
  async start(note = ''): Promise<void> {
    writeWorkLimits(this._notebook, this._id, { note });
    await this.goOn();
  }

  /** Agents do the tasks with these names again. */
  async reopen(
    names: string[],
    message: string,
    { keepLimit, to }: IReopenOptions = {}
  ): Promise<void> {
    reopenTasks(this._notebook, this._id, names, message, keepLimit, to);
    this._save();
    if (names.length > 0) {
      await this.goOn(keepLimit ? names : undefined);
    }
  }

  /** Stops the agent of the question, its subagents and their code. */
  stopAll(): void {
    const { answers, prompts, stopTask: stopCode, onStop } = this._options;
    const answer = findAnswer(this._notebook, this._id)!;
    if (prompts.openRequest(this._panel, this._id)?.double_checks) {
      // The tasks that wait can still start.
      prompts.stop(this._panel, this._id);
      return;
    }
    const message = stoppedMessage(answer);
    const tasks = readTasks(answer);
    if (tasks.some(task => task.state !== 'done')) {
      const stopped = haltTasks(this._notebook, this._id);
      tasks
        .filter(task => stopped.includes(task.name))
        .forEach(task => stopCode(this._panel, this._id, task, message));
      onStop();
    }
    answers.stop(this._panel, this._id, message);
    prompts.stop(this._panel, this._id);
  }

  /**
   * Stops the agent of one task: its code is interrupted and its next call is
   * refused. Replace this with a cancel of the subagent once Jupyter AI has one:
   * https://github.com/jupyter-ai-contrib/jupyter-ai-acp-client/issues/238
   */
  stop(name: string): void {
    const { onStop, stopTask: stopCode } = this._options;
    const task = taskNamed(this._notebook, this._id, name);
    if (task?.state !== 'working') {
      return;
    }
    stopTask(this._notebook, this._id, name);
    const message = stoppedTaskMessage(task);
    if (stopCode(this._panel, this._id, task, message)) {
      noteTold(this._notebook, this._id, name);
    }
    onStop();
    this._save();
  }

  async resume(name: string): Promise<void> {
    const needsAgent = resumeTask(this._notebook, this._id, name);
    this._options.onStop();
    this._save();
    if (needsAgent) {
      await this.goOn([name]);
    }
  }

  /** Another agent takes each of these tasks from the one that has it. */
  async release(tasks: ITask[]): Promise<void> {
    tasks.forEach(task => {
      const message = takenMessage(task);
      this._options.stopTask(this._panel, this._id, task, message);
      releaseTask(this._notebook, this._id, task.name);
    });
    await this.goOn(tasks.map(({ name }) => name));
  }

  /** Two tasks have different choices, and the person finds both right. */
  bothRight(tasks: [string, string]): void {
    writeBothRight(this._notebook, this._id, tasks);
    this._save();
  }

  undoBothRight(tasks: [string, string]): void {
    undoBothRight(this._notebook, this._id, tasks);
    this._save();
  }

  undoRequest(request: ITasksRequest): void {
    undoRequest(this._notebook, this._id, request);
    this._afterUndo(request.tasks);
  }

  /** Takes back a decision, or the request to do the task again. */
  undo(name: string): void {
    undoTask(this._notebook, this._id, name);
    this._afterUndo([name]);
  }

  private _afterUndo(names: string[]): void {
    const { prompts } = this._options;
    if (prompts.chats.isAvailable) {
      void prompts.updateRequest(this._panel, this._id, names);
    }
    this._save();
  }

  private _save(): void {
    this._options.saveFindings(this._panel, this._id);
  }

  private get _notebook(): ISharedNotebook {
    return this._panel.content.model!.sharedModel;
  }
}
