import type { ILayoutRestorer, JupyterFrontEnd } from '@jupyterlab/application';
import type { ICommandPalette } from '@jupyterlab/apputils';
import { WidgetTracker } from '@jupyterlab/apputils';
import { PathExt } from '@jupyterlab/coreutils';
import type { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';
import type { TranslationBundle } from '@jupyterlab/translation';
import { UUID } from '@lumino/coreutils';
import type { Message } from '@lumino/messaging';
import { Panel } from '@lumino/widgets';

import { shownCode } from './format';
import { agentsIcon } from './icons';
import type { Picked } from './messages';
import type { IMessagesWidgetOptions, MessagesWidget } from './messagesWidget';
import type { IWantedTask } from './questionView';

const SHOW_COMMAND = 'groundwork:show-messages';

export interface IMessagesTabOptions {
  app: JupyterFrontEnd;
  tracker: INotebookTracker;
  /** Null in a page that does not keep its tabs. */
  restorer: ILayoutRestorer | null;
  palette: ICommandPalette | null;
  /** Jupyter Notebook shows one document, so it has the agents beside the notebook. */
  hasTabs: boolean;
  /** Null for a notebook without a question that agents work on. */
  questionIn: (panel: NotebookPanel) => string | null;
  /** Undefined when the notebook was closed before the page showed it. */
  load: (
    panel: NotebookPanel
  ) => Promise<IMessagesWidgetOptions['options'] | undefined>;
  showFinding: (
    panel: NotebookPanel,
    id: string,
    wanted?: Pick<IWantedTask, 'name' | 'filter'>
  ) => void;
  showAnswer: IMessagesWidgetOptions['showAnswer'];
  showList: IMessagesWidgetOptions['showList'];
  trans: TranslationBundle;
}

/** The agents of one question over time. Its content is loaded when the person looks at it. */
export class MessagesTab extends Panel {
  constructor(
    readonly notebook: NotebookPanel,
    /** The ID of the question. */
    readonly question: string,
    private _options: IMessagesTabOptions
  ) {
    super();
    this.id = `groundwork-messages-${UUID.uuid4()}`;
    this.addClass('groundwork-talk-tab');
    this.node.tabIndex = -1;
    this.title.icon = agentsIcon;
    this.title.closable = true;
    this._name();
    notebook.context.pathChanged.connect(this._name, this);
    // JupyterLab would show the notebook again if this tab closed first.
    notebook.disposed.connect(() => queueMicrotask(() => this.dispose()), this);
  }

  /** Shows a line or the messages of an agent, or all messages. */
  pick(picked?: Picked): void {
    this._picked = picked;
    this._content?.pick(picked);
  }

  /** The person can keep the tab in an area that shows it from the start. */
  protected onAfterAttach(msg: Message): void {
    super.onAfterAttach(msg);
    if (this.isVisible) {
      void this._load();
    }
  }

  protected onAfterShow(msg: Message): void {
    super.onAfterShow(msg);
    void this._load();
  }

  protected onActivateRequest(msg: Message): void {
    super.onActivateRequest(msg);
    // The current tab of JupyterLab is the one with the focus.
    this.node.focus();
    void this._load().then(() => {
      if (this.isVisible) {
        this._content?.activate();
      }
    });
  }

  private _load(): Promise<void> {
    return (this._loading ??= this._addContent());
  }

  private async _addContent(): Promise<void> {
    const { load, showFinding, showAnswer, showList } = this._options;
    const { notebook: panel, question: id } = this;
    const [{ MessagesWidget }, options] = await Promise.all([
      import('./messagesWidget'),
      load(panel)
    ]);
    if (this.isDisposed || !options) {
      return;
    }
    const content = new MessagesWidget({
      panel,
      id,
      options,
      showFinding: wanted => showFinding(panel, id, wanted),
      showAnswer,
      showList
    });
    if (!content.hasQuestion) {
      // The page restored the tab of a question that was deleted.
      content.dispose();
      this.dispose();
      return;
    }
    content.pick(this._picked);
    this.addWidget(content);
    this._content = content;
  }

  private _name(): void {
    const { trans } = this._options;
    const { localPath } = this.notebook.context;
    // The context menu of a row reads these.
    this.node.dataset.notebook = localPath;
    this.node.dataset.question = this.question;
    this.title.label = trans.__('Agents: %1', PathExt.basename(localPath));
    this.title.caption = trans.__(
      'The agents of %1, and their messages',
      localPath
    );
    void this._nameQuestion();
  }

  /** A notebook can have several questions, whose tabs have the same label. */
  private async _nameQuestion(): Promise<void> {
    const { context, content } = this.notebook;
    const [{ findAnswer }] = await Promise.all([
      import('./cells'),
      context.ready
    ]);
    const answer =
      content.model && findAnswer(content.model.sharedModel, this.question);
    if (answer && !this.isDisposed) {
      this.title.caption = this._options.trans.__(
        'The agents for "%1" in %2, and their messages',
        shownCode(answer.question),
        context.localPath
      );
    }
  }

  private _content: MessagesWidget | undefined;
  private _loading: Promise<void> | undefined;
  private _picked: Picked | undefined;
}

/** Returns a function that opens the tab of a question. */
export function addMessagesTab(
  options: IMessagesTabOptions
): (panel: NotebookPanel, id: string, picked?: Picked) => void {
  const { app, tracker, restorer, palette, hasTabs, questionIn, trans } =
    options;
  const { commands, shell } = app;
  const tabs = new WidgetTracker<MessagesTab>({
    namespace: 'groundwork-messages'
  });

  const tabOf = async (
    panel: NotebookPanel,
    id: string
  ): Promise<MessagesTab> => {
    const known = tabs.find(
      each => each.notebook === panel && each.question === id
    );
    const tab = known ?? new MessagesTab(panel, id, options);
    tab.toggleClass('groundwork-talk-side', !hasTabs);
    // A page that restores its layout takes out the tabs that are not in it.
    if (!tab.isAttached && hasTabs) {
      shell.add(tab, 'main', {
        ref: panel.id,
        activate: false,
        type: 'Agents over Time'
      });
    } else if (!tab.isAttached) {
      shell.add(tab, 'right', { type: 'Agents over Time' });
    }
    if (!known) {
      panel.context.pathChanged.connect(() => void tabs.save(tab), tab);
      await tabs.add(tab);
    }
    return tab;
  };
  const open = async (
    panel: NotebookPanel,
    id: string,
    picked?: Picked
  ): Promise<void> => {
    const tab = await tabOf(panel, id);
    tab.pick(picked);
    shell.activateById(tab.id);
  };

  const inFront = (): string | null =>
    tracker.currentWidget && questionIn(tracker.currentWidget);
  commands.addCommand(SHOW_COMMAND, {
    label: trans.__('Show the Agents over Time'),
    caption: trans.__(
      'Show what the agents of this notebook do over time, and what they tell each other'
    ),
    icon: agentsIcon,
    describedBy: {
      args: {
        type: 'object',
        properties: {
          notebook: { type: 'string' },
          question_id: { type: 'string' }
        }
      }
    },
    isEnabled: ({ question_id }) =>
      question_id !== undefined || inFront() !== null,
    execute: async ({ notebook, question_id }) => {
      if (question_id === undefined) {
        return open(tracker.currentWidget!, inFront()!);
      }
      // The page does not open a notebook that the person closed.
      await tracker.restored;
      const panel = tracker.find(
        ({ context }) => context.localPath === notebook
      );
      if (!panel) {
        throw new Error(`${notebook} is not open.`);
      }
      await tabOf(panel, question_id as string);
    }
  });
  palette?.addItem({
    command: SHOW_COMMAND,
    category: trans.__('Notebook Operations')
  });
  void restorer?.restore(tabs, {
    command: SHOW_COMMAND,
    args: ({ notebook, question }) => ({
      notebook: notebook.context.localPath,
      question_id: question
    }),
    name: ({ notebook, question }) =>
      `${notebook.context.localPath}#${question}`
  });
  return (panel, id, picked) => void open(panel, id, picked);
}
