import type { JupyterFrontEnd } from '@jupyterlab/application';
import type { ICommandPalette } from '@jupyterlab/apputils';
import type { Cell } from '@jupyterlab/cells';
import { PathExt } from '@jupyterlab/coreutils';
import type { IFileBrowserFactory } from '@jupyterlab/filebrowser';
import type { ILauncher } from '@jupyterlab/launcher';
import type { INotebookTracker } from '@jupyterlab/notebook';
import { NotebookActions } from '@jupyterlab/notebook';
import type { Contents, KernelSpec } from '@jupyterlab/services';
import type { TranslationBundle } from '@jupyterlab/translation';
import type { IDisposable } from '@lumino/disposable';

import type { Chats, IShownMessage } from './chat';
import { METADATA_KEY } from './format';
import { askIcon, askIconUrl } from './icons';
import type { Prompts } from './prompts';
import { readerOf } from './readers';
import type { IVisit } from './visits';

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
  /** Opens a notebook, and then does something in it. */
  visit: (path: string, visit: IVisit) => Promise<void>;
  shownMessage: Chats['shownMessage'];
  showsTile: () => boolean;
  launcher: ILauncher | null;
  browser: IFileBrowserFactory | null;
  palette: ICommandPalette | null;
  trans: TranslationBundle;
}

/** Returns a function that updates the tile in the launcher. */
export function addEntryPoints(options: IEntryOptions): () => void {
  const { app, tracker, load, isAvailable, visit } = options;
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

  /** A right-click in the code of a cell does not always make it the active cell. */
  const clickedCell = (): Cell | undefined => {
    const node = app.contextMenuHitTest(each =>
      each.classList.contains('jp-Cell')
    );
    return tracker.currentWidget?.content.widgets.find(
      each => each.node === node
    );
  };

  commands.addCommand(AskCommands.askCell, {
    label: trans.__('Ask About This Cell'),
    caption: trans.__('Ask an AI agent about this cell'),
    icon: askIcon,
    describedBy: {
      args: {
        type: 'object',
        properties: {
          clicked: {
            type: 'boolean',
            description:
              'Whether to ask about the cell of the context menu instead of the active cell'
          }
        }
      }
    },
    isEnabled: hasNotebook,
    isVisible: isAvailable,
    execute: async ({ clicked }) => {
      const cell = (clicked ? clickedCell() : tracker.activeCell)?.model.id;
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

  /** Without a kernel in the file, Jupyter asks the person for one. */
  const kernel = async (): Promise<KernelSpec.ISpecModel | undefined> => {
    const { kernelspecs } = serviceManager;
    await kernelspecs.ready;
    return kernelspecs.specs?.kernelspecs[kernelspecs.specs.default];
  };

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
        const code = readerOf(file.name, 'python')!;
        await contents.save(notebook, newNotebook(await kernel(), code));
      }
      await visit(notebook, { ask: { file: file.name, isRead: !known } });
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
      const { contents } = serviceManager;
      const file = await contents.newUntitled({
        path: folder,
        type: 'notebook'
      });
      await contents.save(file.path, newNotebook(await kernel()));
      await visit(contents.localPath(file.path), { ask: {} });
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
      const path =
        message?.notebook ?? tracker.currentWidget?.context.localPath;
      if (message && path) {
        await visit(path, { message });
      }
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

function newNotebook(
  kernel: KernelSpec.ISpecModel | undefined,
  code = ''
): Partial<Contents.IModel> {
  const kernelspec = kernel && {
    name: kernel.name,
    display_name: kernel.display_name,
    language: kernel.language
  };
  return {
    type: 'notebook',
    format: 'json',
    content: {
      cells: [
        {
          cell_type: 'code',
          id: 'first',
          metadata: {},
          execution_count: null,
          outputs: [],
          source: code
        }
      ],
      metadata: kernelspec ? { kernelspec } : {},
      nbformat: 4,
      nbformat_minor: 5
    }
  };
}
