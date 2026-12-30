import type { JupyterFrontEnd } from '@jupyterlab/application';
import type { ICommandPalette } from '@jupyterlab/apputils';
import { PathExt } from '@jupyterlab/coreutils';
import type { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';
import type { Contents } from '@jupyterlab/services';
import type { TranslationBundle } from '@jupyterlab/translation';
import { Signal } from '@lumino/signaling';

import type { IAgentRow } from './agents';
import type { AgentsPanel } from './agentsPanel';
import type { Chats } from './chat';
import { parseAnswerKey } from './format';
import type { ILoaded } from './index';
import { agentsIcon } from './icons';
import type { IViewOptions, IWantedTask } from './questionView';
import type { ITask } from './tasks';
import type {
  ILoadedNotebook,
  IFolderAnswer,
  FolderNotebooks
} from './folderAnswers';

const SUMMARY_COMMAND = 'groundwork:write-summary';

export const LIST_COMMAND = 'groundwork:show-agents';

/** For the View menu, where JupyterLab lists its own panels. */
const PANEL_COMMAND = 'groundwork:show-panel';

export interface ISidePanelOptions {
  app: JupyterFrontEnd;
  tracker: INotebookTracker;
  chats: Chats;
  load: () => Promise<ILoaded>;
  openNotebook: (path: string) => Promise<NotebookPanel>;
  /** Changes an answer, and settles when its code has run or runs in a tab. */
  changeAnswer: (
    path: string,
    id: string,
    change: (panel: NotebookPanel) => void
  ) => Promise<void>;
  /** Opens the notebook, and scrolls to the question of the answer. */
  showAnswer: (path: string, id: string) => Promise<void>;
  openTask: (from: NotebookPanel, task: ITask) => void;
  showTask: (task: IWantedTask) => void;
  showMessages: IViewOptions['showMessages'];
  isShown: () => boolean;
  openText: (path: string) => void;
  palette: ICommandPalette | null;
  trans: TranslationBundle;
}

/** The person can have edited an earlier summary. */
async function freePath(
  contents: Contents.IManager,
  folder: string
): Promise<string> {
  const { content } = await contents.get(folder);
  const taken = (content as Contents.IModel[]).map(file => file.name);
  for (let number = 1; ; number++) {
    const name = `what-the-answers-assume${number > 1 ? `-${number}` : ''}.md`;
    if (!taken.includes(name)) {
      return PathExt.join(folder, name);
    }
  }
}

/** The open notebooks whose cells are loaded. */
export function openPanels(tracker: INotebookTracker): NotebookPanel[] {
  const panels: NotebookPanel[] = [];
  tracker.forEach(panel => {
    if (panel.content.model) {
      panels.push(panel);
    }
  });
  return panels;
}

/** Returns a function that updates the panel. */
export function addSidePanel(options: ISidePanelOptions): () => void {
  const { app, tracker, chats, load, openNotebook, palette, trans } = options;
  const { showAnswer } = options;
  const { contents } = app.serviceManager;

  const loaded = (): ILoadedNotebook[] =>
    openPanels(tracker).map(({ content, context }) => ({
      path: context.localPath,
      notebook: content.model!.sharedModel
    }));

  const folder = (): string =>
    PathExt.dirname(tracker.currentWidget?.context.localPath ?? '');

  let files: FolderNotebooks | undefined;
  const readAnswers = async (): Promise<IFolderAnswer[]> => {
    const { FolderNotebooks, readFolderAnswers } =
      await import('./folderAnswers');
    files ??= new FolderNotebooks(contents);
    return readFolderAnswers(await files.load(folder(), loaded()));
  };

  app.commands.addCommand(SUMMARY_COMMAND, {
    label: trans.__('Write a Summary of the Assumptions'),
    caption: trans.__(
      'Write a Markdown file about the answers of the notebooks in this folder'
    ),
    describedBy: { args: { type: 'object', properties: {} } },
    isEnabled: () => tracker.currentWidget !== null,
    execute: async () => {
      const { summaryText } = await import('./assumptionsSummary');
      const here = folder();
      const answers = (await readAnswers()).filter(
        each => PathExt.dirname(each.path) === here
      );
      const path = await freePath(contents, here);
      await contents.save(path, {
        type: 'file',
        format: 'text',
        content: summaryText(answers, here)
      });
      options.openText(path);
    }
  });
  palette?.addItem({
    command: SUMMARY_COMMAND,
    category: trans.__('Notebook Operations')
  });

  const useOption = async (text: string, keys: string[]): Promise<void> => {
    const [{ answers }, { findAnswer }] = await Promise.all([
      load(),
      import('./cells')
    ]);
    for (const key of keys) {
      const { path, id } = parseAnswerKey(key);
      const same = (words: string): boolean =>
        words.toLowerCase() === text.toLowerCase();
      await options.changeAnswer(path!, id, panel => {
        const answer = findAnswer(panel.content.model!.sharedModel, id);
        answer?.record.assumes.forEach((assumption, i) => {
          const option = assumption.options.findIndex(each => same(each.text));
          if (option !== -1 && option !== (assumption.used ?? 0)) {
            answers.takeOption(panel, id, i, option);
          }
        });
      });
    }
  };

  const make = async (): Promise<AgentsPanel> => {
    const [{ AgentsPanel }, { agentRows }, { coordinator }] = await Promise.all(
      [import('./agentsPanel'), import('./agents'), load()]
    );
    const changed = new Signal<object, void>({});
    const emit = (): void => changed.emit();
    const watch = ({ content }: NotebookPanel): void => {
      content.modelContentChanged.connect(emit);
      content.disposed.connect(emit);
    };
    tracker.forEach(watch);
    tracker.widgetAdded.connect((_, panel) => watch(panel));
    tracker.currentChanged.connect(emit);
    chats.changed.connect(emit);
    coordinator.activityChanged.connect(emit);
    const openRow = async (row: IAgentRow): Promise<void> => {
      const panel = await openNotebook(row.notebook);
      const { taskNamed } = await import('./tasks');
      const { sharedModel } = panel.content.model!;
      const task = taskNamed(sharedModel, row.id, row.task!);
      if (task) {
        options.openTask(panel, task);
      }
    };
    return new AgentsPanel({
      isChatMissing: () => chats.isMissing,
      rows: () =>
        agentRows(loaded(), {
          chats,
          activity: (...task) => coordinator.activity(...task)
        }),
      changed,
      onShow: row =>
        void showAnswer(row.notebook, row.id).then(() => {
          if (row.task) {
            const { id, notebook, task } = row;
            options.showTask({ notebook, id, name: task });
          }
        }),
      onOpen: row => void openRow(row),
      onShowOverTime: row =>
        void openNotebook(row.notebook).then(panel =>
          options.showMessages(panel, row.id)
        ),
      loadAnswers: readAnswers,
      onShowAnswer: row => void showAnswer(row.path, row.answer.id),
      onUseOption: async (text, keys) => {
        await useOption(text, keys);
        // No tab tells that a closed notebook changed.
        emit();
      },
      onWriteSummary: async () => {
        await app.commands.execute(SUMMARY_COMMAND);
      },
      trans
    });
  };

  let panel: Promise<AgentsPanel> | undefined;
  app.commands.addCommand(PANEL_COMMAND, {
    label: trans.__('Agents and Answers'),
    describedBy: { args: { type: 'object', properties: {} } },
    isVisible: options.isShown,
    execute: async () => {
      const widget = await panel;
      if (widget) {
        app.shell.activateById(widget.id);
      }
    }
  });
  app.commands.addCommand(LIST_COMMAND, {
    label: trans.__('Show the List of Agents'),
    caption: trans.__('Show the agents of all open notebooks in the side bar'),
    icon: agentsIcon,
    describedBy: { args: { type: 'object', properties: {} } },
    isVisible: options.isShown,
    execute: async () => {
      const widget = await panel;
      if (widget) {
        widget.showAgents();
        app.shell.activateById(widget.id);
      }
    }
  });
  palette?.addItem({
    command: LIST_COMMAND,
    category: trans.__('Notebook Operations')
  });
  return () => {
    if (options.isShown() && !panel) {
      panel = make().then(widget => {
        app.shell.add(widget, 'left', { rank: 650, type: 'Agents' });
        return widget;
      });
    } else if (!options.isShown() && panel) {
      void panel.then(widget => widget.dispose());
      panel = undefined;
    }
    app.commands.notifyCommandChanged(LIST_COMMAND);
  };
}
