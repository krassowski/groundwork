import type { NotebookPanel } from '@jupyterlab/notebook';
import { ReactWidget } from '@jupyterlab/ui-components';
import type { Message } from '@lumino/messaging';
import { Throttler } from '@lumino/polling';
import * as React from 'react';

import { readAnswers } from './cells';
import { Drawing } from './controls';
import type { Picked } from './messages';
import type { IMessagesData } from './messagesData';
import { messagesData } from './messagesData';
import type { IMessagesViewProps } from './messagesView';
import { MessagesView } from './messagesView';
import type { IViewOptions, IWantedTask } from './questionView';
import { TaskActions } from './taskActions';
import { isSilent, LOOK_AGAIN, outputsHere, withSilent } from './tasks';

export interface IMessagesWidgetOptions {
  /** The notebook with the question. */
  panel: NotebookPanel;
  /** The ID of the question. */
  id: string;
  options: IViewOptions;
  /** Goes to the question, and to a finding or to the findings that need a look. */
  showFinding: (wanted?: Pick<IWantedTask, 'name' | 'filter'>) => void;
  showAnswer: (notebook: string, id: string) => void;
  /** Shows the agents of all open notebooks, in the side bar. */
  showList: () => void;
}

/** The content of the tab of the agents. */
export class MessagesWidget extends ReactWidget {
  constructor(private _options: IMessagesWidgetOptions) {
    super();
    const { panel, id, options } = _options;
    this._actions = new TaskActions(panel, id, options);
    this._refresh = new Throttler(() => this._read(), {
      limit: 200,
      edge: 'trailing'
    });
    this.addClass('groundwork-talk-host');
    panel.content.modelContentChanged.connect(this._onChange, this);
    options.answers.changed.connect(this._onChange, this);
    options.prompts.changed.connect(this._onChange, this);
    options.autoStart.changed.connect(this._onChange, this);
    this._read();
  }

  dispose(): void {
    if (this.isDisposed) {
      return;
    }
    const { panel, options } = this._options;
    panel.content.modelContentChanged?.disconnect(this._onChange, this);
    options.answers.changed.disconnect(this._onChange, this);
    options.prompts.changed.disconnect(this._onChange, this);
    options.autoStart.changed.disconnect(this._onChange, this);
    window.clearTimeout(this._later);
    this._refresh.dispose();
    super.dispose();
  }

  /** Whether the notebook still has the question. */
  get hasQuestion(): boolean {
    return this._data !== null;
  }

  /** Shows a line or the messages of an agent, or all messages. */
  pick(picked?: Picked): void {
    this._wanted = { picked };
    this.update();
  }

  protected render(): JSX.Element {
    const { panel, id, options, showList } = this._options;
    const { loadTask, prompts, trans } = options;
    const load: IMessagesViewProps['load'] = async task =>
      task.notebook === null
        ? outputsHere(panel.content.model!.sharedModel, {
            question: id,
            name: task.name
          }).outputs
        : loadTask(panel, task);
    return (
      <Drawing
        fallback={
          <p className="groundwork-talk-empty">
            {trans.__('The page cannot show the agents of this notebook.')}
          </p>
        }
      >
        <MessagesView
          data={this._data}
          wanted={this._wanted}
          isVisible={this.isVisible}
          unasked={this._unasked}
          chat={prompts.chats.isAvailable}
          problem={this._problem}
          actions={this._actions}
          isAtWork={this._isAtWork}
          asked={this._asked}
          startsAt={this._startsAt}
          onPause={() =>
            options.autoStart.pause(panel.content.model!.sharedModel, id)
          }
          load={load}
          onShowQuestion={() => this._options.showFinding()}
          onShowFinding={name => this._options.showFinding({ name })}
          onShowLook={() => this._options.showFinding({ filter: 'open' })}
          onShowStuck={() => this._options.showFinding({ filter: 'stuck' })}
          onShowDependent={each =>
            this._options.showAnswer(each.notebook, each.id)
          }
          onShowList={options.settings().agentsPanel ? showList : null}
          rendermime={panel.content.rendermime}
          trans={trans}
        />
      </Drawing>
    );
  }

  protected onActivateRequest(msg: Message): void {
    super.onActivateRequest(msg);
    void this.renderPromise?.then(() =>
      this.node.querySelector<HTMLElement>('.groundwork-talk-page')?.focus()
    );
  }

  protected onAfterShow(msg: Message): void {
    super.onAfterShow(msg);
    this._read();
    this.update();
  }

  protected onAfterHide(msg: Message): void {
    super.onAfterHide(msg);
    this.update();
  }

  private _isAtWork = (name: string): boolean =>
    this._data?.tasks.find(each => each.name === name)?.state === 'working';

  private _onChange(): void {
    if (this.isVisible) {
      void this._refresh.invoke().catch(() => {
        // The throttler rejects the calls that wait when it is disposed.
      });
    }
  }

  /** Most changes of a notebook are not about these messages. */
  private _read(): void {
    const { panel, id, options } = this._options;
    const notebook = panel.content.model?.sharedModel;
    if (this.isDisposed || !notebook) {
      return;
    }
    const { openPanels, prompts } = options;
    const path = panel.context.localPath;
    const answer = readAnswers(notebook).find(
      ({ id: each, record }) => each === id && record.split
    );
    const others = openPanels()
      .filter(each => each !== panel)
      .map(({ content, context }) => ({
        path: context.localPath,
        notebook: content.model!.sharedModel
      }));
    const data = answer
      ? messagesData(answer, [{ path, notebook }, ...others])
      : null;
    window.clearTimeout(this._later);
    if (data) {
      data.tasks = withSilent(data.tasks, task =>
        isSilent(task, options.lastSign(notebook, id, task.name))
      );
      if (data.tasks.some(({ state }) => state === 'working')) {
        this._later = window.setTimeout(() => this._onChange(), LOOK_AGAIN);
      }
    }
    this._problem = prompts.problem(panel, id);
    this._unasked = answer ? prompts.unaskedTasks(panel, answer) : [];
    const { chats } = prompts;
    this._asked = chats.isAvailable && chats.state(id, path) !== null;
    this._startsAt = options.autoStart.startsAt(notebook, id);
    const key = JSON.stringify([
      data && { ...data, links: [] },
      this._unasked,
      this._problem,
      this._asked,
      this._startsAt,
      chats.isAvailable
    ]);
    if (key !== this._key) {
      this._key = key;
      this._data = data;
      this.update();
    }
  }

  private _actions: TaskActions;
  private _asked = false;
  private _data: IMessagesData | null = null;
  private _key = '';
  private _later?: number;
  private _unasked: string[] = [];
  private _problem: string | null = null;
  private _refresh: Throttler;
  private _startsAt: number | null = null;
  private _wanted: IMessagesViewProps['wanted'];
}
