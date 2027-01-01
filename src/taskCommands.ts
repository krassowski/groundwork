import type { JupyterFrontEnd } from '@jupyterlab/application';
import { Notification } from '@jupyterlab/apputils';
import type { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';
import type { TranslationBundle } from '@jupyterlab/translation';
import { MenuSvg } from '@jupyterlab/ui-components';
import type { IDisposable } from '@lumino/disposable';
import { DisposableDelegate } from '@lumino/disposable';

import { findAnswer } from './cells';
import type { IViewOptions } from './questionView';
import { needsAgent } from './stopControls';
import { TaskActions } from './taskActions';
import type { ITask } from './tasks';
import { isSilent, readTasks, withSilent } from './tasks';
import { copiedWords } from './tasksView';

/** In the context menu of a tile, and of a row with the class `groundwork-task-row`. */
export namespace TaskCommands {
  export const show = 'groundwork:show-task';
  export const showOverTime = 'groundwork:show-task-over-time';
  export const openNotebook = 'groundwork:open-task-notebook';
  export const stop = 'groundwork:stop-task';
  export const resume = 'groundwork:resume-task';
  export const askAgain = 'groundwork:ask-again-for-task';
  export const release = 'groundwork:release-task';
}

/** The entries for a tile. The schema has the ones for a row. */
const TILE_ENTRIES = [
  [TaskCommands.show, TaskCommands.showOverTime, TaskCommands.openNotebook],
  [
    TaskCommands.stop,
    TaskCommands.resume,
    TaskCommands.askAgain,
    TaskCommands.release
  ]
];

export interface ITaskCommandsOptions {
  app: JupyterFrontEnd;
  tracker: INotebookTracker;
  /** Undefined until the page shows the answers of the notebook. */
  viewOptions: (panel: NotebookPanel) => IViewOptions | undefined;
  /** Goes to the question, and opens the task below it. */
  showFinding: (panel: NotebookPanel, id: string, name: string) => void;
  trans: TranslationBundle;
}

interface IClickedTask {
  panel: NotebookPanel;
  /** The ID of the question. */
  id: string;
  task: ITask;
  /** Whether it waits, although no agent has a request for it. */
  isUnasked: boolean;
  options: IViewOptions;
}

/** Adds the commands for the task that the person right-clicks. Disposing takes out the menu of the tiles. */
export function addTaskCommands(options: ITaskCommandsOptions): IDisposable {
  const { app, tracker, viewOptions, showFinding, trans } = options;

  const clicked = (): IClickedTask | null => {
    const row = app.contextMenuHitTest(node =>
      node.matches('.groundwork-task-row, .groundwork-tile')
    );
    const name =
      row?.dataset.task ??
      row?.querySelector<HTMLElement>('[data-task]')?.dataset.task;
    const { notebook, question: id } =
      row?.closest<HTMLElement>('[data-question]')?.dataset ?? {};
    // A tile is in the notebook with its question.
    const panel = tracker.find(({ context, node }) =>
      notebook === undefined
        ? node.contains(row ?? null)
        : context.localPath === notebook
    );
    const own = panel && viewOptions(panel);
    const sharedModel = panel?.content.model?.sharedModel;
    const answer = sharedModel && id && findAnswer(sharedModel, id);
    if (!own || !answer) {
      return null;
    }
    const tasks = withSilent(readTasks(answer), each =>
      isSilent(each, own.lastSign(sharedModel, answer.id, each.name))
    );
    const task = tasks.find(each => each.name === name);
    return task
      ? {
          panel,
          id: answer.id,
          task,
          isUnasked: own.prompts
            .unaskedTasks(panel, answer)
            .includes(task.name),
          options: own
        }
      : null;
  };

  const add = (
    command: string,
    label: string,
    isVisible: (clicked: IClickedTask) => boolean,
    execute: (clicked: IClickedTask) => void | Promise<void>
  ): void => {
    app.commands.addCommand(command, {
      label,
      describedBy: { args: { type: 'object', properties: {} } },
      isVisible: () => {
        const found = clicked();
        return found !== null && isVisible(found);
      },
      execute: async () => {
        const found = clicked();
        // The task can change while the menu is open.
        if (found && isVisible(found)) {
          await execute(found);
        }
      }
    });
  };

  const actionsOf = ({ panel, id, options }: IClickedTask): TaskActions =>
    new TaskActions(panel, id, options);

  const noteCopied = ({ options: { prompts } }: IClickedTask): void => {
    if (!prompts.chats.isAvailable) {
      Notification.info(copiedWords(trans));
    }
  };

  const resume = async (found: IClickedTask): Promise<void> => {
    await actionsOf(found).resume(found.task.name);
    if (needsAgent(found.task)) {
      noteCopied(found);
    }
  };

  add(
    TaskCommands.show,
    trans.__('Show Below the Question'),
    () => true,
    ({ panel, id, task }) => showFinding(panel, id, task.name)
  );
  add(
    TaskCommands.showOverTime,
    trans.__('Show the Agents over Time'),
    () => true,
    ({ panel, id, task, options }) =>
      options.showMessages(panel, id, { task: task.name })
  );
  add(
    TaskCommands.openNotebook,
    trans.__('Open Its Notebook'),
    ({ task }) => task.notebook !== null && task.state !== 'waiting',
    ({ panel, task, options }) => options.openTask(panel, task)
  );
  add(
    TaskCommands.stop,
    trans.__('Stop This Agent'),
    ({ task }) => task.state === 'working',
    found => actionsOf(found).stop(found.task.name)
  );
  add(
    TaskCommands.resume,
    trans.__('Resume'),
    ({ task }) => task.state === 'stopped',
    resume
  );
  add(
    TaskCommands.askAgain,
    trans.__('Ask for an Agent Again'),
    ({ task, isUnasked }) => task.state === 'waiting' && isUnasked,
    resume
  );
  add(
    TaskCommands.release,
    trans.__('Let Another Agent Take It'),
    ({ task }) => task.state === 'working' || task.state === 'stuck',
    async found => {
      await actionsOf(found).release([found.task]);
      noteCopied(found);
    }
  );

  // The context menu of JupyterLab would add all entries for the cell.
  const menu = new MenuSvg({ commands: app.commands });
  TILE_ENTRIES.forEach((entries, i) => {
    if (i > 0) {
      menu.addItem({ type: 'separator' });
    }
    entries.forEach(command => menu.addItem({ command }));
  });
  // JupyterLab listens before this, and notes what the person clicked.
  const open = (event: MouseEvent): void => {
    const isTile = (event.target as Element).closest('.groundwork-tile');
    if (isTile && !event.shiftKey && clicked()) {
      event.preventDefault();
      menu.open(event.clientX, event.clientY);
    }
  };
  document.addEventListener('contextmenu', open);
  return new DisposableDelegate(() => {
    document.removeEventListener('contextmenu', open);
    menu.dispose();
  });
}
