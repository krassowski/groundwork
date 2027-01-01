import type { ISharedCodeCell } from '@jupyter/ydoc';
import type {
  JupyterFrontEnd,
  JupyterFrontEndPlugin
} from '@jupyterlab/application';
import { ILayoutRestorer } from '@jupyterlab/application';
import { Clipboard, ICommandPalette } from '@jupyterlab/apputils';
import { IEditorServices } from '@jupyterlab/codeeditor';
import { IEditorLanguageRegistry } from '@jupyterlab/codemirror';
import { PageConfig, PathExt } from '@jupyterlab/coreutils';
import { IDocumentManager } from '@jupyterlab/docmanager';
import { IFileBrowserFactory } from '@jupyterlab/filebrowser';
import { ILauncher } from '@jupyterlab/launcher';
import {
  INotebookCellExecutor,
  INotebookTracker,
  NotebookActions,
  NotebookPanel
} from '@jupyterlab/notebook';
import { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import type { INotebookContent } from '@jupyterlab/nbformat';
import { ISettingRegistry } from '@jupyterlab/settingregistry';
import { ITableOfContentsTracker } from '@jupyterlab/toc';
import { ITranslator, nullTranslator } from '@jupyterlab/translation';
import type { ReadonlyPartialJSONObject } from '@lumino/coreutils';
import { UUID } from '@lumino/coreutils';
import { Signal } from '@lumino/signaling';

import type { Answers, ICodeResult } from './answers';
import type { AutoStart } from './autoStart';
import type { BackgroundNotebooks } from './background';
import type {
  Coordinator,
  IFinding,
  INewMessage,
  IRating
} from './coordinator';
import { TableOfContentsMarks } from './tableOfContents';
import { CurrentNotebook } from './current';
import type { IAnswerLink } from './format';
// Nearly every chunk uses this module, and would get its own copy of it.
// eslint-disable-next-line jupyter/prefer-lazy-imports
import { taskId, parseTaskId } from './format';
import type { ITask, ITasksChoice, ISplitRequest } from './tasks';
import { Notebooks } from './notebooks';
import type { ISettings } from './settings';
import type { IMessagesTabOptions } from './messagesTab';
import type { Prompts } from './prompts';
import { Visits } from './visits';
import type { IViewOptions, IWantedTask } from './questionView';
import type { IAnswerRequest } from './request';
import type { TabReporter } from './tabs';
import type { NotebookView } from './view';
import { saveDocument } from './saving';

const PLUGIN_ID = 'whybook-groundwork:plugin';

export namespace CommandIDs {
  export const write = 'groundwork:write';
  export const wait = 'groundwork:wait';
  export const read = 'groundwork:read';
  export const split = 'groundwork:split';
  export const nextTask = 'groundwork:next-task';
  export const tell = 'groundwork:tell';
  export const showDifferences = 'groundwork:show-differences';
  export const rateFindings = 'groundwork:rate-findings';
  export const tryCode = 'groundwork:try';
  export const dispute = 'groundwork:dispute';
  export const suggest = 'groundwork:suggest';
  export const finishTask = 'groundwork:finish-task';
}

const INTERRUPT = 'notebook:interrupt-kernel';

interface ITaskPlace {
  /** The notebook with the question. */
  panel: NotebookPanel;
  id: string;
  task: string;
  /** Only set when the task has a notebook. */
  path?: string;
}

/** Without the name of its task, code would change the variables of the person. */
const NO_TASK =
  'Give the name of your task or its task_id in task, or the notebook that next_task gave you.';

const NOTEBOOK_ARGUMENT = {
  type: 'string',
  description: 'The path of the notebook. By default, the current notebook.'
};

/** The tasks whose messages an agent used, or not. */
const NAMED_TASKS = {
  follows: { type: 'array', items: { type: 'string' } },
  disagrees_with: { type: 'array', items: { type: 'string' } }
};

export interface ILoaded {
  answers: Answers;
  autoStart: AutoStart;
  background: BackgroundNotebooks;
  coordinator: Coordinator;
  prompts: Prompts;
}

const plugin: JupyterFrontEndPlugin<void> = {
  id: PLUGIN_ID,
  description:
    'Writes answers of AI agents as notebook cells, with what each answer assumes.',
  autoStart: true,
  requires: [
    INotebookTracker,
    INotebookCellExecutor,
    IDocumentManager,
    NotebookPanel.IContentFactory,
    IRenderMimeRegistry,
    IEditorServices,
    IEditorLanguageRegistry
  ],
  optional: [
    ISettingRegistry,
    ITranslator,
    ILauncher,
    IFileBrowserFactory,
    ICommandPalette,
    ITableOfContentsTracker,
    ILayoutRestorer
  ],
  activate: async (
    app: JupyterFrontEnd,
    tracker: INotebookTracker,
    executor: INotebookCellExecutor,
    documents: IDocumentManager,
    contentFactory: NotebookPanel.IContentFactory,
    rendermime: IRenderMimeRegistry,
    editorServices: IEditorServices,
    languages: IEditorLanguageRegistry,
    settingRegistry: ISettingRegistry | null,
    translator: ITranslator | null,
    launcher: ILauncher | null,
    browser: IFileBrowserFactory | null,
    palette: ICommandPalette | null,
    contentsTracker: ITableOfContentsTracker | null,
    restorer: ILayoutRestorer | null
  ) => {
    // JupyterLab restores the tabs once this plugin is active, so what adds
    // the commands and the tabs cannot load later than that.
    const [{ Chats }, { addEntryPoints }, { addMessagesTab }] =
      await Promise.all([
        import('./chat'),
        import('./entry'),
        import('./messagesTab')
      ]);
    const trans = (translator ?? nullTranslator).load('whybook_groundwork');
    const { contents } = app.serviceManager;
    // The defaults apply until the settings are loaded.
    let settings: ISettings = {
      whenAssuming: 'go on',
      foldCode: true,
      markRunsAbove: false,
      followAnswers: true,
      tasksView: 'tiles',
      tasksWhere: 'agent',
      firstTasks: 0,
      startOthersAfter: 30,
      agentMessages: true,
      backgroundKernels: 4,
      kernelMinutes: 60,
      agentsPanel: true,
      launcherTile: true,
      tellChanges: true,
      contentsMarks: true
    };
    const settingsChanged = new Signal<object, void>({});
    const taskWanted = new Signal<object, IWantedTask>({});
    const chats = new Chats(app);
    void settingRegistry?.load(PLUGIN_ID).then(loaded => {
      const read = (): void => {
        settings = loaded.composite as unknown as ISettings;
        updateEntryPoints();
        settingsChanged.emit();
      };
      read();
      loaded.changed.connect(read);
    });

    // Only the pages of Jupyter Notebook have this option.
    const hasTabs = PageConfig.getOption('notebookPage') === '';
    const current = new CurrentNotebook(app.shell, documents, tracker);
    const notebooks = new Notebooks({
      tracker,
      documents,
      current,
      hasTabs,
      background: async () => (await load()).background,
      readFile: async path => {
        const [{ background }, { readNotebook }] = await Promise.all([
          load(),
          import('./closedNotebooks')
        ]);
        await background.settled(path);
        return readNotebook(contents, path);
      }
    });
    const inTab = (path: string): NotebookPanel | undefined =>
      notebooks.inTab(path);

    let loaded: Promise<ILoaded> | undefined;
    const load = (): Promise<ILoaded> =>
      (loaded ??= Promise.all([
        import('./answers'),
        import('./autoStart'),
        import('./background'),
        import('./coordinator'),
        import('./prompts'),
        import('./subshell'),
        import('./kernel')
      ]).then(
        ([
          { Answers },
          { AutoStart },
          { BackgroundNotebooks },
          { Coordinator },
          { Prompts },
          { TaskKernels },
          { kernelOf, languageOf }
        ]) => {
          const background = new BackgroundNotebooks({
            registry: app.docRegistry,
            manager: app.serviceManager,
            rendermime,
            contentFactory,
            mimeTypeService: editorServices.mimeTypeService,
            limit: () => settings.backgroundKernels,
            kernelMinutes: () => settings.kernelMinutes
          });
          background.saved.connect((_, path) => {
            const context = inTab(path)?.context;
            if (context && !context.model.dirty) {
              void context.revert();
            }
          });
          const prompts = new Prompts({
            chats,
            contents,
            openNotebook: path => inTab(path)?.content.model?.sharedModel,
            runCell: ({ content, sessionContext }, index) =>
              void NotebookActions.runCells(
                content,
                [content.widgets[index]],
                sessionContext
              ),
            save: path => {
              const panel = inTab(path);
              if (panel) {
                saveAnswer(panel);
              }
            },
            isInFront: panel => app.shell.currentWidget === panel,
            focusNotebook: panel => {
              const { activeElement, body } = document;
              const isFree = !activeElement || activeElement === body;
              if (isFree && app.shell.currentWidget === panel) {
                panel.content.mode = 'command';
                panel.content.activate();
              }
            },
            tellsChanges: () => settings.tellChanges,
            trans
          });
          const answers = new Answers({
            executor,
            contents,
            openNotebook: path => inTab(path)?.content.model?.sharedModel,
            foldCode: () => settings.foldCode,
            marksRunsAbove: () => settings.markRunsAbove,
            whenAssuming: () => settings.whenAssuming,
            openRequest: (panel, id) => prompts.openRequest(panel, id),
            loadChat: panel => prompts.loadChat(panel),
            tasks: new TaskKernels(() => settings.backgroundKernels)
          });
          return {
            answers,
            autoStart: new AutoStart(() => settings.startOthersAfter),
            background,
            coordinator: new Coordinator({
              contents,
              read: async path => {
                const { model } = inTab(path)?.content ?? {};
                if (model) {
                  return model.toJSON() as INotebookContent;
                }
                await background.settled(path);
                const file = await contents.get(path, {
                  type: 'notebook',
                  content: true
                });
                return file.content as INotebookContent;
              },
              finished: (panel, id) =>
                answers.finished(panel, id).catch(() => undefined),
              firstTasks: () => settings.firstTasks,
              canTell: () => settings.agentMessages,
              where: () => settings.tasksWhere,
              language: async ({ sessionContext }) => {
                const kernel = await kernelOf(sessionContext);
                return typeof kernel === 'string' ? null : languageOf(kernel);
              }
            }),
            prompts
          };
        }
      ));

    /** Without a name, JupyterLab asks the person for a kernel. */
    const defaultKernel = async (): Promise<{ name: string } | undefined> => {
      const { kernelspecs } = app.serviceManager;
      await kernelspecs.ready;
      const name = kernelspecs.specs?.default;
      return name ? { name } : undefined;
    };

    /** Needs the notebook with the question of the task to be open. */
    const taskOf = async (
      path: string | undefined
    ): Promise<ITaskPlace | undefined> => {
      const { taskAt } = await import('./tasks');
      let found: ReturnType<typeof taskAt>;
      const panel = tracker.find(panel => {
        const { model } = panel.content;
        const folder = PathExt.dirname(panel.context.localPath);
        const relative = path && PathExt.relative(folder, path);
        found =
          relative && model ? taskAt(model.sharedModel, relative) : undefined;
        return found !== undefined;
      });
      return (
        panel &&
        found && { panel, id: found.answer.id, task: found.task.name, path }
      );
    };

    /**
     * The task of a call. An agent can name it with its ID, with the path of its
     * notebook or with both.
     */
    const taskOfCall = async (
      path: string | undefined,
      id: string | undefined
    ): Promise<ITaskPlace | undefined> => {
      const found = await taskOf(path);
      if (found || id === undefined) {
        return found;
      }
      const place = parseTaskId(id);
      if (!place) {
        throw new Error(
          `"${id}" is not the ID of a task. Give the task_id or the notebook that next_task gave you.`
        );
      }
      const { taskWithId } = await import('./tasks');
      const { question } = place;
      const panel = await panelWithTasks({
        notebook: path,
        question_id: question
      });
      const { context, content } = panel;
      const task = taskWithId(content.model!.sharedModel, id);
      const folder = PathExt.dirname(context.localPath);
      return {
        panel,
        id: question,
        task: task?.name ?? place.name,
        ...(task?.notebook ? { path: PathExt.join(folder, task.notebook) } : {})
      };
    };

    /** Refuses the work of an agent whose question the person stopped. */
    const noteWork = async (
      coordinator: Coordinator,
      { panel, id, task, path }: ITaskPlace,
      what: 'wrote' | 'tried'
    ): Promise<void> => {
      const here = panel.context.localPath;
      const isAsked = (): boolean =>
        path
          ? chats.isAsked(path)
          : chats.state(taskId({ question: id, name: task }), here) !== null;
      try {
        coordinator.requireGoingOn(panel, id, task);
      } catch (reason) {
        // The person can ask an agent about a task that they stopped. After a
        // reload, the page may not have the chat yet.
        if (!isAsked()) {
          await chats.follow(path ?? here).catch(() => undefined);
        }
        if (!isAsked()) {
          coordinator.noteTold(panel, id, task);
          throw reason;
        }
      }
      noteCall(coordinator, { panel, id, task }, what);
    };

    const noteCall = (
      coordinator: Coordinator,
      { panel, id, task }: ITaskPlace,
      what: 'wrote' | 'tried'
    ): void => {
      const { sharedModel } = panel.content.model!;
      coordinator.noteActivity(sharedModel, id, task, what);
    };
    contents.fileChanged.connect((_, { type, oldValue, newValue }) => {
      if (type === 'rename' && oldValue?.path && newValue?.path) {
        chats.rename(oldValue.path, newValue.path);
      }
      if (type === 'save' && newValue?.path?.endsWith('.ipynb')) {
        void taskOf(newValue.path).then(async found => {
          if (found) {
            const { coordinator } = await load();
            await coordinator.checkTaskNotebook(
              found.panel,
              found.id,
              found.task
            );
          }
        });
      }
    });

    /** An agent can give no notebook, or the notebook of its task. */
    const panelWithTasks = async (args: {
      notebook?: string;
      question_id?: string;
    }): Promise<NotebookPanel> => {
      const { findAnswer } = await import('./cells');
      const { notebook, question_id: id = '' } = args;
      const open: NotebookPanel[] = [];
      tracker.forEach(panel => {
        const { model } = panel.content;
        if (model && findAnswer(model.sharedModel, id)?.record.split) {
          open.push(panel);
        }
      });
      return (
        open.find(({ context }) => context.localPath === notebook) ??
        open[0] ??
        notebooks.openOrCurrent(notebook)
      );
    };

    const openLink = async (
      from: NotebookPanel,
      link: IAnswerLink
    ): Promise<void> => {
      const { showQuestion } = await import('./follow');
      if (!link.notebook) {
        return showQuestion(from, link.id);
      }
      const folder = PathExt.dirname(from.context.localPath);
      await showAnswer(PathExt.join(folder, link.notebook), link.id);
    };

    const showAnswer = (path: string, id: string): Promise<void> =>
      visits.visit(path, { answer: id });

    /** Agents and a reload of the page read the notebook from its file. */
    const saveAnswer = ({ context }: NotebookPanel): void => {
      saveDocument(context).catch(reason => {
        console.error(`${context.localPath} was not saved.`, reason);
      });
    };

    const runCell = (
      { content, sessionContext }: NotebookPanel,
      index: number
    ): void => {
      void sessionContext.ready.then(() =>
        executor.runCell({
          cell: content.widgets[index],
          notebook: content.model!,
          notebookConfig: content.notebookConfig,
          sessionContext,
          onCellExecuted: () => undefined,
          onCellExecutionScheduled: () => undefined
        })
      );
    };

    const visits = new Visits({
      tracker,
      documents,
      notebooks,
      hasTabs,
      baseUrl: app.serviceManager.serverSettings.baseUrl,
      activate: panel => app.shell.activateById(panel.id),
      loadPrompts: async () => (await load()).prompts,
      runCell
    });

    const updateEntryPoints = addEntryPoints({
      app,
      tracker,
      load: async () => (await load()).prompts,
      isAvailable: () => chats.isAvailable,
      visit: (path, visit) => visits.visit(path, visit),
      shownMessage: node => chats.shownMessage(node),
      showsTile: () => settings.launcherTile,
      launcher,
      browser,
      palette,
      trans
    });

    app.commands.addCommand(CommandIDs.write, {
      label: trans.__('Write an Answer'),
      caption: trans.__(
        'Writes a question, what its answer assumes and its code in a notebook, and runs the code'
      ),
      describedBy: {
        args: {
          type: 'object',
          required: ['question', 'cells'],
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            question: { type: 'string' },
            cells: { type: 'array', items: { type: ['string', 'object'] } },
            assumes: { type: 'array', items: { type: 'object' } },
            builds_on: { type: 'array', items: { type: 'string' } },
            replaces: { type: 'string' },
            task: { type: 'string' },
            question_id: { type: 'string' },
            run_above: { type: 'boolean' },
            is_new: { type: 'boolean' },
            agent: { type: 'string' }
          }
        }
      },
      execute: async args => {
        const { answers, background, coordinator } = await load();
        const given = args.notebook as string | undefined;
        const task = await taskOfCall(given, args.task as string | undefined);
        if (task) {
          await noteWork(coordinator, task, 'wrote');
        } else if (args.question_id) {
          throw new Error(NO_TASK);
        }
        /** Settles when the code of the answer has ended. */
        const ended = (panel: NotebookPanel, id: string): Promise<unknown> =>
          task
            ? coordinator
                .follow(task, () => answers.ran(panel, id))
                .catch(() => undefined)
            : answers.finished(panel, id);
        if (task && !task.path) {
          const { panel } = task;
          const id = taskId({ question: task.id, name: task.task });
          await answers.write(panel, {
            ...(args as unknown as IAnswerRequest),
            task: id,
            replaces: undefined
          });
          void ended(panel, id).then(() =>
            coordinator.saveQuestion(panel, task.id)
          );
          return { answer_id: id, notebook: panel.context.localPath };
        }
        const path = task?.path ?? given;
        const request = {
          ...(args as unknown as IAnswerRequest),
          task: undefined,
          is_task: task !== undefined
        };
        const kernel = args.is_new ? await defaultKernel() : undefined;
        const isElsewhere = path && notebooks.isElsewhere(path);
        if (path && (isElsewhere || (task && !inTab(path)))) {
          const write = async (panel: NotebookPanel): Promise<string> => {
            const written = await answers.write(panel, request);
            void background.keepUntil(path, ended(panel, written));
            return written;
          };
          return {
            answer_id: await coordinator.follow(task, () =>
              background.use(path, write, kernel)
            ),
            notebook: path,
            ...(isElsewhere && !task
              ? {
                  message: `No page shows ${path}. Tell the person to open it.`
                }
              : {})
          };
        }
        const panel = await notebooks.openOrCurrent(path, kernel);
        const [{ followAnswer }, { showNewAnswerButton }] = await Promise.all([
          import('./follow'),
          import('./newAnswerButton')
        ]);
        const written = await answers.write(panel, request);
        const finished = ended(panel, written);
        void finished.then(() => saveAnswer(panel));
        const showButton = (): void =>
          showNewAnswerButton(panel, written, trans);
        if (settings.followAnswers) {
          void followAnswer(panel, written, finished, showButton);
        } else {
          showButton();
        }
        return { answer_id: written, notebook: panel.context.localPath };
      }
    });

    app.commands.addCommand(CommandIDs.wait, {
      label: trans.__('Wait for an Answer'),
      describedBy: {
        args: {
          type: 'object',
          required: ['answer_id', 'milliseconds'],
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            answer_id: { type: 'string' },
            milliseconds: { type: 'number' }
          }
        }
      },
      execute: async args => {
        const { answers, coordinator } = await load();
        const id = args.answer_id as string;
        const path =
          (args.notebook as string | undefined) ??
          (await notebooks.openOrCurrent(undefined)).context.localPath;
        // A closed notebook stays closed.
        const isHere = parseTaskId(id) !== null && inTab(path) !== undefined;
        const task = await taskOfCall(path, isHere ? id : undefined);
        if (task) {
          noteCall(coordinator, task, 'wrote');
        }
        const time = args.milliseconds as number;
        const result = await answers.wait(path, id, time);
        if (result) {
          return result;
        }
        const { notebook } = await notebooks.read(path);
        return answers.waitForServer(notebook, path, id, time);
      }
    });

    app.commands.addCommand(CommandIDs.read, {
      label: trans.__('Read the Answers in a Notebook'),
      describedBy: {
        args: {
          type: 'object',
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            findings_of: { type: 'string' },
            after: { type: 'string' }
          }
        }
      },
      execute: async (args: ReadonlyPartialJSONObject) => {
        const { answers, coordinator } = await load();
        const question_id = args.findings_of as string | undefined;
        if (question_id) {
          const panel = await panelWithTasks({
            notebook: args.notebook as string | undefined,
            question_id
          });
          const after = args.after as string | undefined;
          const page = await coordinator.findings(panel, question_id, after);
          saveAnswer(panel);
          return { ...page, notebook: panel.context.localPath };
        }
        const { notebook, path } = await notebooks.read(
          args.notebook as string | undefined
        );
        const suggestions = answers.suggestions(notebook);
        return {
          notebook: path,
          answers: answers.read(notebook, path),
          ...(suggestions.length > 0 ? { suggestions } : {})
        };
      }
    });

    app.commands.addCommand(CommandIDs.split, {
      label: trans.__('Split a Question Among Agents'),
      caption: trans.__(
        'Writes a question and splits it into tasks for several agents'
      ),
      describedBy: {
        args: {
          type: 'object',
          required: ['question', 'instructions', 'tasks', 'folder'],
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            question: { type: 'string' },
            instructions: { type: 'string' },
            tasks: { type: 'array', items: { type: 'string' } },
            where: { type: 'string', enum: ['cells', 'notebooks'] },
            folder: { type: 'string' },
            setup: { type: 'string' },
            assumes: { type: 'array', items: { type: ['string', 'object'] } },
            builds_on: { type: 'array', items: { type: 'string' } },
            replaces: { type: 'string' },
            is_new: { type: 'boolean' },
            agent: { type: 'string' }
          }
        }
      },
      execute: async args => {
        const { answers, coordinator } = await load();
        const panel = await notebooks.openOrCurrent(
          args.notebook as string | undefined,
          args.is_new ? await defaultKernel() : undefined
        );
        const split = await coordinator.split(panel, {
          ...(args as unknown as ISplitRequest),
          builds_on: await answers.links(panel, args.builds_on as string[])
        });
        const { followAnswer } = await import('./follow');
        void followAnswer(panel, split.question_id, Promise.resolve(), () => {
          void import('./newAnswerButton').then(({ showNewAnswerButton }) =>
            showNewAnswerButton(panel, split.question_id, trans)
          );
        });
        return { ...split };
      }
    });

    app.commands.addCommand(CommandIDs.nextTask, {
      label: trans.__('Give a Task to an Agent'),
      describedBy: {
        args: {
          type: 'object',
          required: ['question_id'],
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            question_id: { type: 'string' },
            task: { type: 'string' },
            agent: { type: 'string' }
          }
        }
      },
      execute: async args => {
        const { coordinator } = await load();
        const task = await coordinator.next(
          await panelWithTasks(args),
          args.question_id as string,
          args.task as string | undefined,
          args.agent as string | undefined
        );
        return task && { ...task };
      }
    });

    app.commands.addCommand(CommandIDs.finishTask, {
      label: trans.__('Save the Finding of an Agent'),
      describedBy: {
        args: {
          type: 'object',
          required: ['question_id', 'task', 'finding', 'needs_look'],
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            question_id: { type: 'string' },
            task: { type: 'string' },
            finding: { type: 'string' },
            needs_look: { type: 'boolean' },
            stuck: { type: 'boolean' },
            assumed_differently: { type: 'string' },
            ...NAMED_TASKS
          }
        }
      },
      execute: async args => {
        const { answers, background, coordinator } = await load();
        const panel = await panelWithTasks(args);
        const id = args.question_id as string;
        const finding = args as unknown as IFinding;
        const { name, notebook, ...progress } = await coordinator.finish(
          panel,
          id,
          finding
        );
        if (notebook) {
          background.finish(notebook);
        } else {
          answers.forgetTask(panel, taskId({ question: id, name }));
        }
        return { ...progress };
      }
    });

    app.commands.addCommand(CommandIDs.tell, {
      label: trans.__('Write to the Other Agents'),
      describedBy: {
        args: {
          type: 'object',
          required: ['question_id', 'task', 'text'],
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            question_id: { type: 'string' },
            task: { type: 'string' },
            text: { type: 'string' },
            ...NAMED_TASKS
          }
        }
      },
      execute: async args => {
        const { coordinator } = await load();
        const panel = await panelWithTasks(args);
        const message = args as unknown as INewMessage;
        const id = args.question_id as string;
        return { messages: coordinator.tell(panel, id, message) };
      }
    });

    app.commands.addCommand(CommandIDs.showDifferences, {
      label: trans.__('Show Where the Agents Chose Differently'),
      describedBy: {
        args: {
          type: 'object',
          required: ['question_id', 'options'],
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            question_id: { type: 'string' },
            choice: { type: 'string' },
            options: { type: 'array', items: { type: 'object' } }
          }
        }
      },
      execute: async args => {
        const { coordinator } = await load();
        const panel = await panelWithTasks(args);
        const choice = args as unknown as ITasksChoice;
        coordinator.showDifferences(panel, args.question_id as string, choice);
        return { options: choice.options.length };
      }
    });

    app.commands.addCommand(CommandIDs.rateFindings, {
      label: trans.__('Set the Levels of the Findings'),
      describedBy: {
        args: {
          type: 'object',
          required: ['question_id', 'critical', 'look', 'note', 'why'],
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            question_id: { type: 'string' },
            critical: { type: 'array', items: { type: 'string' } },
            look: { type: 'array', items: { type: 'string' } },
            note: { type: 'array', items: { type: 'string' } },
            why: { type: 'string' }
          }
        }
      },
      execute: async args => {
        const { coordinator } = await load();
        const panel = await panelWithTasks(args);
        const { critical, look, note, why } = args as unknown as IRating;
        coordinator.rate(panel, args.question_id as string, {
          critical,
          look,
          note,
          why
        });
        return {
          critical: critical.length,
          look: look.length,
          note: note.length
        };
      }
    });

    /** The code that agents tried, until its result is fetched. */
    const tries = new Map<
      string,
      { result: Promise<ICodeResult>; task?: ITaskPlace }
    >();

    app.commands.addCommand(CommandIDs.tryCode, {
      label: trans.__('Try Code in the Kernel of a Notebook'),
      caption: trans.__(
        'Returns the output of the code, or an ID to wait for when the code takes longer than the time limit'
      ),
      describedBy: {
        args: {
          type: 'object',
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            code: { type: 'string' },
            task: { type: 'string' },
            question_id: { type: 'string' },
            is_new: { type: 'boolean' },
            wait_for: { type: 'string' },
            milliseconds: { type: 'number' }
          }
        }
      },
      execute: async args => {
        const { answers, background, coordinator } = await load();
        const id = (args.wait_for as string | undefined) ?? UUID.uuid4();
        if (!args.wait_for) {
          const given = args.notebook as string | undefined;
          const code = args.code as string;
          const task = await taskOfCall(given, args.task as string | undefined);
          const path = task?.path ?? given;
          if (task) {
            await noteWork(coordinator, task, 'tried');
          } else if (args.question_id) {
            throw new Error(NO_TASK);
          }
          const kernel = args.is_new ? await defaultKernel() : undefined;
          const run = (): Promise<ICodeResult> => {
            if (task && !task.path) {
              const place = { question: task.id, name: task.task };
              return answers.tryInTask(task.panel, taskId(place), code);
            }
            return path && task && !inTab(path)
              ? background.use(path, panel => answers.tryCode(panel, code))
              : notebooks.use(
                  path,
                  panel => answers.tryCode(panel, code),
                  kernel
                );
          };
          tries.set(id, { result: coordinator.follow(task, run), task });
        }
        const tried = tries.get(id);
        if (!tried) {
          throw new Error(
            `No code with the ID "${id}" is running in this page.`
          );
        }
        if (args.wait_for && tried.task) {
          noteCall(coordinator, tried.task, 'tried');
        }
        const time = (args.milliseconds as number | undefined) ?? 40_000;
        const late = new Promise<null>(resolve => {
          setTimeout(() => resolve(null), time);
        });
        const result = await Promise.race([tried.result, late]).catch(
          reason => {
            tries.delete(id);
            throw reason;
          }
        );
        if (!result) {
          return { running: id };
        }
        tries.delete(id);
        return { ...result };
      }
    });

    app.commands.addCommand(CommandIDs.dispute, {
      label: trans.__('Dispute an Answer'),
      describedBy: {
        args: {
          type: 'object',
          required: ['answer_id', 'text'],
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            answer_id: { type: 'string' },
            text: { type: 'string' },
            agent: { type: 'string' }
          }
        }
      },
      execute: async args => {
        const [
          { addDispute },
          { disputeFinding, noteDisputed, refreshFindings }
        ] = await Promise.all([import('./cells'), import('./tasks')]);
        const id = args.answer_id as string;
        const dispute = {
          by: (args.agent as string | undefined) ?? trans.__('an agent'),
          text: args.text as string,
          resolved: false
        };
        return notebooks.use(args.notebook as string | undefined, panel => {
          const notebook = panel.context.localPath;
          const { sharedModel } = panel.content.model!;
          const place = parseTaskId(id);
          if (
            !addDispute(sharedModel, id, dispute) &&
            !(place && disputeFinding(sharedModel, place, dispute))
          ) {
            throw new Error(`No answer in ${notebook} has the ID "${id}".`);
          }
          if (place) {
            noteDisputed(sharedModel, place);
            refreshFindings(sharedModel, place.question);
          }
          saveAnswer(panel);
          return { answer_id: id, notebook };
        });
      }
    });

    app.commands.addCommand(CommandIDs.suggest, {
      label: trans.__('Suggest a Change to a Cell'),
      describedBy: {
        args: {
          type: 'object',
          required: ['cell_id', 'code', 'why'],
          properties: {
            notebook: NOTEBOOK_ARGUMENT,
            cell_id: { type: 'string' },
            code: { type: 'string' },
            why: { type: 'string' },
            agent: { type: 'string' }
          }
        }
      },
      execute: async args => {
        const { suggest } = await import('./suggest');
        return notebooks.use(args.notebook as string | undefined, panel => {
          suggest(panel.content.model!.sharedModel, args.cell_id as string, {
            by: (args.agent as string | undefined) ?? trans.__('An agent'),
            code: args.code as string,
            why: args.why as string
          });
          saveAnswer(panel);
          return { cell_id: args.cell_id, notebook: panel.context.localPath };
        });
      }
    });

    const contentsMarks =
      contentsTracker && new TableOfContentsMarks(contentsTracker);

    const openTask = (from: NotebookPanel, task: ITask): void => {
      if (!task.notebook) {
        return;
      }
      const folder = PathExt.dirname(from.context.localPath);
      const path = PathExt.join(folder, task.notebook);
      void load()
        .then(({ background }) => background.handOver(path))
        .then(() => documents.openOrReveal(path, 'Notebook'));
    };

    /** Returns what the page can do for the notebook, or nothing when it was closed. */
    const show = async (
      panel: NotebookPanel
    ): Promise<IViewOptions | undefined> => {
      const [{ NotebookView }, { openPanels }, modules] = await Promise.all([
        import('./view'),
        import('./sidePanel'),
        load(),
        panel.context.ready
      ]);
      if (panel.isDisposed) {
        return undefined;
      }
      ready = modules;
      const { answers, autoStart, background, coordinator, prompts } = modules;
      void background.handOver(panel.context.localPath);
      const runTask = async (
        from: NotebookPanel,
        question: string,
        { name, notebook }: ITask
      ): Promise<void> => {
        if (!notebook) {
          return answers.runToFinish(from, taskId({ question, name }));
        }
        const folder = PathExt.dirname(from.context.localPath);
        const path = PathExt.join(folder, notebook);
        const tab = inTab(path);
        await (tab
          ? answers.runToFinish(tab)
          : background.use(path, panel => answers.runToFinish(panel)));
      };
      const options: IViewOptions = {
        answers,
        autoStart,
        openLink: (from, link) => void openLink(from, link),
        copy: async text => Clipboard.copyToSystem(text),
        loadTask: (from, task) => coordinator.outputs(from, task),
        openTable: (from, table) => {
          const folder = PathExt.dirname(from.context.localPath);
          documents.openOrReveal(PathExt.join(folder, table));
        },
        openTask,
        stopTask: (from, question, { name, notebook }, message) => {
          if (!notebook) {
            const id = taskId({ question, name });
            const isBusy = answers.isBusy(from, id);
            answers.stopTasks(from, id, message);
            return isBusy;
          }
          const folder = PathExt.dirname(from.context.localPath);
          const path = PathExt.join(folder, notebook);
          const tab = inTab(path);
          const isBusy = tab ? answers.isBusy(tab) : background.isBusy(path);
          if (tab) {
            answers.stop(tab, undefined, message);
          } else {
            void background.stop(path, message, panel =>
              answers.stop(panel, undefined, message)
            );
          }
          return isBusy;
        },
        onStop: () => tabReporter?.report(),
        runTasks: async (from, question, tasks) => {
          const waiting = [...tasks];
          const failed: string[] = [];
          const run = async (): Promise<void> => {
            for (let task = waiting.shift(); task; task = waiting.shift()) {
              try {
                await runTask(from, question, task);
              } catch (reason) {
                console.error(`The task "${task.name}" did not run.`, reason);
                failed.push(task.name);
              }
            }
          };
          // A notebook that waits long for a free kernel gives up.
          await Promise.all(
            Array.from({ length: settings.backgroundKernels }, run)
          );
          return failed;
        },
        taskWanted,
        showTask: task => taskWanted.emit(task),
        goTo: (from, id) =>
          void import('./follow').then(({ showQuestion }) =>
            showQuestion(from, id)
          ),
        openPanels: () => openPanels(tracker),
        lastSign: (...task) => coordinator.activity(...task)?.at,
        saveFindings: (from, id) => coordinator.saveTable(from, id),
        showMessages: openMessages,
        runCell: (from, index) => {
          const cell = from.content.model!.sharedModel.cells[index];
          const answer = answers.answerOf(from, cell);
          if (answer) {
            answers.runAgain(from, answer.id);
          } else {
            runCell(from, index);
          }
        },
        markTableOfContents: (from, marks) =>
          contentsMarks?.mark(from, settings.contentsMarks ? marks : new Map()),
        languages,
        prompts,
        settings: () => settings,
        settingsChanged,
        trans
      };
      viewOptions.set(panel, options);
      const view = new NotebookView(panel, options);
      views.set(panel, view);
      panel.disposed.connect(() => {
        views.delete(panel);
        view.dispose();
      });
      panel.content.modelContentChanged.connect(() => refreshOthers(panel));
      return options;
    };
    const views = new Map<NotebookPanel, NotebookView>();
    const viewOptions = new WeakMap<NotebookPanel, IViewOptions>();
    const shown = new WeakMap<NotebookPanel, ReturnType<typeof show>>();
    const showFinding: IMessagesTabOptions['showFinding'] = (
      panel,
      id,
      wanted
    ) => {
      const notebook = panel.context.localPath;
      void showAnswer(notebook, id).then(() => {
        if (wanted) {
          taskWanted.emit({ ...wanted, notebook, id });
        }
      });
    };
    const openMessages = addMessagesTab({
      app,
      tracker,
      restorer,
      palette,
      hasTabs,
      questionIn: panel => views.get(panel)?.splitQuestion ?? null,
      load: async panel => shown.get(panel),
      showFinding,
      showAnswer: (notebook, id) => void showAnswer(notebook, id),
      showList: () =>
        void import('./sidePanel').then(({ LIST_COMMAND }) =>
          app.commands.execute(LIST_COMMAND)
        ),
      trans
    });
    /** A change in one notebook can make an answer in another one older. */
    const refreshOthers = (changed: NotebookPanel): void => {
      views.forEach((view, panel) => {
        if (panel !== changed && panel.isVisible) {
          view.refresh();
        }
      });
    };
    // An interrupt of the kernel stops only the code in its main shell.
    app.commands.commandExecuted.connect((_, { id }) => {
      const panel = tracker.currentWidget;
      if (panel && id === INTERRUPT) {
        ready?.answers.stopTasks(panel);
      }
    });
    tracker.currentChanged.connect((_, panel) => {
      if (panel) {
        views.get(panel)?.refresh();
      }
    });
    tracker.forEach(panel => shown.set(panel, show(panel)));
    tracker.widgetAdded.connect((_, panel) => shown.set(panel, show(panel)));

    // JupyterLab sends the code of the cell right after the signal.
    let ready: ILoaded | undefined;
    NotebookActions.executionScheduled.connect((_, { notebook, cell }) => {
      const panel = tracker.find(each => each.content === notebook);
      const code = cell.model.sharedModel as ISharedCodeCell;
      if (panel && code.cell_type === 'code') {
        ready?.answers.beforePersonRuns(panel, code);
      }
    });
    NotebookActions.executed.connect((_, { notebook, cell, success }) => {
      const panel = tracker.find(each => each.content === notebook);
      const code = cell.model.sharedModel as ISharedCodeCell;
      if (panel && code.cell_type === 'code') {
        void load().then(({ answers }) =>
          answers.ranByPerson(panel, code, success)
        );
      }
    });

    let tabReporter: TabReporter | undefined;
    void app.restored.then(async () => {
      const [{ TabReporter }, { addSidePanel }, { addTaskCommands }] =
        await Promise.all([
          import('./tabs'),
          import('./sidePanel'),
          import('./taskCommands')
        ]);
      tabReporter = new TabReporter(app, tracker, current);
      addTaskCommands({
        app,
        tracker,
        viewOptions: panel => viewOptions.get(panel),
        showFinding: (panel, id, name) => showFinding(panel, id, { name }),
        trans
      });
      const updateSidePanel = addSidePanel({
        app,
        tracker,
        chats,
        load,
        openNotebook: path => notebooks.open(path),
        changeAnswer: async (path, id, change) => {
          if (!notebooks.isElsewhere(path)) {
            return change(await notebooks.open(path));
          }
          const { answers, background } = await load();
          await background.use(path, async panel => {
            change(panel);
            await background.keepUntil(path, answers.finished(panel, id));
          });
        },
        showAnswer,
        openTask,
        showTask: task => taskWanted.emit(task),
        showMessages: openMessages,
        isShown: () => settings.agentsPanel,
        openText: path => documents.openOrReveal(path, 'Markdown Preview'),
        palette,
        trans
      });
      updateSidePanel();
      settingsChanged.connect(updateSidePanel);
    });
    void Promise.all([app.restored, chats.ready]).then(() => {
      updateEntryPoints();
      app.commands.notifyCommandChanged();
    });
  }
};

export default plugin;
