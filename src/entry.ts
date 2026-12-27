import type { JupyterFrontEnd } from '@jupyterlab/application';
import type { ICommandPalette } from '@jupyterlab/apputils';
import { PathExt } from '@jupyterlab/coreutils';
import type { IFileBrowserFactory } from '@jupyterlab/filebrowser';
import type { ILauncher } from '@jupyterlab/launcher';
import type { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';
import { NotebookActions } from '@jupyterlab/notebook';
import type { Contents } from '@jupyterlab/services';
import type { TranslationBundle } from '@jupyterlab/translation';
import type { IDisposable } from '@lumino/disposable';

import type { Chats, IShownMessage } from './chat';
import { METADATA_KEY } from './format';
import { askIcon, askIconUrl } from './icons';
import type { Prompts } from './prompts';
import { readerOf } from './readers';

const CHAT = '.jp-chat-messages-container';

const RUN_COMMANDS = [
  'notebook:run-cell',
  'notebook:run-cell-and-select-next',
  'notebook:run-cell-and-insert-below'
];

export namespace AskCommands {
  export const ask = 'groundwork:ask';
  export const askCell = 'groundwork:ask-about-cell';
  export const askFile = 'groundwork:ask-about-file';
  export const askNew = 'groundwork:ask-in-new-notebook';
  export const send = 'groundwork:send';
  export const keepMessage = 'groundwork:keep-message';
}

export interface IEntryOptions {
  app: JupyterFrontEnd;
  tracker: INotebookTracker;
  load: () => Promise<Prompts>;
  isAvailable: () => boolean;
  /** A new notebook starts the default kernel without a dialog. */
  openNotebook: (path: string, isNew: boolean) => Promise<NotebookPanel>;
  runCell: (panel: NotebookPanel, index: number) => void;
  shownMessage: Chats['shownMessage'];
  showsTile: () => boolean;
  launcher: ILauncher | null;
  browser: IFileBrowserFactory | null;
  palette: ICommandPalette | null;
  trans: TranslationBundle;
}

/** Returns a function that updates the tile in the launcher. */
export function addEntryPoints(options: IEntryOptions): () => void {
  const { app, tracker, load, isAvailable, openNotebook } = options;
  const { launcher, browser, palette, trans } = options;
  const { commands, serviceManager } = app;
  const args = { type: 'object', properties: {} } as const;

  const hasNotebook = (): boolean => tracker.currentWidget !== null;

  commands.addCommand(AskCommands.ask, {
    label: trans.__('Ask About This Notebook'),
    caption: trans.__('Ask an AI agent about this notebook'),
    icon: askIcon,
    describedBy: { args },
    isEnabled: hasNotebook,
    isVisible: isAvailable,
    execute: async () => {
      const prompts = await load();
      await prompts.add(tracker.currentWidget!, {});
    }
  });

  commands.addCommand(AskCommands.askCell, {
    label: trans.__('Ask About This Cell'),
    caption: trans.__('Ask an AI agent about this cell'),
    icon: askIcon,
    describedBy: { args },
    isEnabled: hasNotebook,
    isVisible: isAvailable,
    execute: async () => {
      const cell = tracker.activeCell?.model.id;
      const prompts = await load();
      await prompts.add(tracker.currentWidget!, { cell });
    }
  });

  commands.addCommand(AskCommands.send, {
    label: trans.__('Send the Question'),
    describedBy: { args },
    isEnabled: hasNotebook,
    execute: async () => {
      const { questionRecord } = await import('./cells');
      const cell = tracker.activeCell?.model.sharedModel;
      const id = cell && questionRecord(cell)?.id;
      if (id) {
        const prompts = await load();
        await prompts.send(tracker.currentWidget!, id);
      }
    }
  });

  // "Run All Cells" also renders questions, and must not send them.
  let ran: string | undefined;
  NotebookActions.executed.connect((_, { cell }) => {
    const record = cell.model.sharedModel.getMetadata(METADATA_KEY) as
      { id: string; prompt?: object } | undefined;
    ran = record?.prompt ? record.id : ran;
  });
  commands.commandExecuted.connect((_, { id }) => {
    const panel = tracker.currentWidget;
    const question = ran;
    ran = undefined;
    if (question && panel && RUN_COMMANDS.includes(id)) {
      void load().then(prompts => prompts.send(panel, question));
    }
  });

  const selectedFile = (): Contents.IModel | undefined => {
    const file = browser?.tracker.currentWidget?.selectedItems().next().value;
    return file && readerOf(file.name, 'python') ? file : undefined;
  };

  commands.addCommand(AskCommands.askFile, {
    label: trans.__('Ask About This File'),
    caption: trans.__('Open a notebook with a question about this file'),
    icon: askIcon,
    describedBy: { args },
    isVisible: () => isAvailable() && selectedFile() !== undefined,
    execute: async () => {
      const file = selectedFile();
      if (!file) {
        return;
      }
      const { contents } = serviceManager;
      const path = contents.localPath(file.path);
      const name = `${PathExt.basename(path, PathExt.extname(path))}.ipynb`;
      const notebook = PathExt.join(PathExt.dirname(path), name);
      const known = await exists(contents, notebook);
      if (!known) {
        await contents.save(notebook, newNotebook(file.name));
      }
      const panel = await openNotebook(notebook, !known);
      app.shell.activateById(panel.id);
      const prompts = await load();
      const id = await prompts.addAtEnd(panel);
      if (known) {
        prompts.startFrom(panel, id, file.name);
      } else {
        options.runCell(panel, 0);
      }
    }
  });

  commands.addCommand(AskCommands.askNew, {
    label: ({ isPalette }) =>
      isPalette
        ? trans.__('Ask About Data in a New Notebook')
        : trans.__('Ask about data'),
    caption: trans.__('Open a new notebook with a question to an AI agent'),
    icon: ({ isPalette }) => (isPalette ? undefined : askIcon),
    describedBy: {
      args: { type: 'object', properties: { cwd: { type: 'string' } } }
    },
    isVisible: isAvailable,
    execute: async ({ cwd }) => {
      const folder = (cwd as string | undefined) ?? '';
      const file = await serviceManager.contents.newUntitled({
        path: folder,
        type: 'notebook'
      });
      const panel = await openNotebook(file.path, true);
      app.shell.activateById(panel.id);
      const prompts = await load();
      await prompts.addAtEnd(panel);
    }
  });

  const clickedMessage = (): IShownMessage | null => {
    const node = app.contextMenuHitTest(
      each => each.dataset.index !== undefined && each.closest(CHAT) !== null
    );
    return node ? options.shownMessage(node) : null;
  };

  commands.addCommand(AskCommands.keepMessage, {
    label: trans.__('Put in the Notebook'),
    caption: trans.__('Add the question and this answer to the notebook'),
    describedBy: { args },
    isVisible: () => clickedMessage() !== null,
    execute: async () => {
      const message = clickedMessage();
      const panel = message?.notebook
        ? await openNotebook(message.notebook, false)
        : tracker.currentWidget;
      if (!message || !panel) {
        return;
      }
      app.shell.activateById(panel.id);
      const prompts = await load();
      await prompts.keepMessage(panel, message);
    }
  });

  [AskCommands.ask, AskCommands.askCell].forEach(command =>
    palette?.addItem({ command, category: trans.__('Notebook Operations') })
  );
  palette?.addItem({
    command: AskCommands.askNew,
    category: trans.__('Notebook Operations'),
    args: { isPalette: true }
  });

  let tile: IDisposable | undefined;
  return () => {
    const isShown = isAvailable() && options.showsTile();
    if (!isShown) {
      tile?.dispose();
      tile = undefined;
    } else {
      tile ??= launcher?.add({
        command: AskCommands.askNew,
        category: trans.__('Notebook'),
        rank: 100,
        kernelIconUrl: askIconUrl
      });
    }
  };
}

async function exists(
  contents: Contents.IManager,
  path: string
): Promise<boolean> {
  const folder = await contents.get(PathExt.dirname(path));
  return (folder.content as Contents.IModel[]).some(
    file => file.name === PathExt.basename(path)
  );
}

/** A notebook that reads a file, with the default kernel. */
function newNotebook(file: string): Partial<Contents.IModel> {
  return {
    type: 'notebook',
    format: 'json',
    content: {
      cells: [
        {
          cell_type: 'code',
          id: 'read-file',
          metadata: {},
          execution_count: null,
          outputs: [],
          source: readerOf(file, 'python')!
        }
      ],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5
    }
  };
}
