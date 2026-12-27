import type { JupyterFrontEnd } from '@jupyterlab/application';
import { URLExt } from '@jupyterlab/coreutils';
import type { INotebookTracker } from '@jupyterlab/notebook';
import { ServerConnection } from '@jupyterlab/services';
import type { IDisposable } from '@lumino/disposable';
import { Poll } from '@lumino/polling';

import type { CurrentNotebook } from './current';
import { pathBeside } from './closedNotebooks';

/** Returns the ID that jupyterlab-commands-toolkit gives this tab. */
const CLIENT_ID_COMMAND = 'jupyterlab-commands-toolkit:get-web-client-id';

/** In milliseconds. The server forgets the tabs when it restarts. */
const REPORT_INTERVAL = 60_000;

/** The server needs the tab, because an answer must go to only one. */
export class TabReporter implements IDisposable {
  constructor(
    private _app: JupyterFrontEnd,
    private _tracker: INotebookTracker,
    private _current: CurrentNotebook
  ) {
    this._poll = new Poll({
      name: 'groundwork:tab',
      factory: () => this._report(),
      frequency: { interval: REPORT_INTERVAL, backoff: true },
      standby: 'never'
    });
    _tracker.currentChanged.connect(this._onChange, this);
    _tracker.widgetAdded.connect(this._onChange, this);
    _current.changed.connect(this._onChange, this);
    window.addEventListener('focus', this._onFocus);
    window.addEventListener('pagehide', this._onLeave);
  }

  get isDisposed(): boolean {
    return this._poll.isDisposed;
  }

  dispose(): void {
    if (this.isDisposed) {
      return;
    }
    this._poll.dispose();
    this._tracker.currentChanged.disconnect(this._onChange, this);
    this._tracker.widgetAdded.disconnect(this._onChange, this);
    this._current.changed.disconnect(this._onChange, this);
    window.removeEventListener('focus', this._onFocus);
    window.removeEventListener('pagehide', this._onLeave);
  }

  /** Without waiting for the next report, such as after a click on "Stop". */
  report(): void {
    void this._poll.refresh();
  }

  private _onChange(): void {
    this.report();
  }

  private _onFocus = (): void => this.report();

  /** Without this, an agent waits for pages that the person has closed. */
  private _onLeave = (): void => {
    if (this._id) {
      void this._request(this._id, { method: 'DELETE', keepalive: true }).catch(
        () => undefined
      );
    }
  };

  private _request(id: string, init: RequestInit): Promise<Response> {
    const settings = this._app.serviceManager.serverSettings;
    const url = URLExt.join(settings.baseUrl, 'whybook-groundwork', 'tabs', id);
    return ServerConnection.makeRequest(url, init, settings);
  }

  private async _report(): Promise<void> {
    const { commands } = this._app;
    if (!commands.hasCommand(CLIENT_ID_COMMAND)) {
      return;
    }
    const id = (await commands.execute(CLIENT_ID_COMMAND)) as string;
    const [{ readAnswers }, { workLimitsOf }] = await Promise.all([
      import('./cells'),
      import('./tasks')
    ]);
    const open: string[] = [];
    const split: Record<string, string> = {};
    const stopped: string[] = [];
    this._tracker.forEach(({ content: { model }, context }) => {
      open.push(context.localPath);
      for (const answer of model ? readAnswers(model.sharedModel) : []) {
        const { id, record } = answer;
        if (record.split) {
          split[id] = pathBeside(context.localPath, record.split.folder);
          if (workLimitsOf(answer).halted) {
            stopped.push(id);
          }
        }
      }
    });
    const current = this._current.path;
    if (current && !open.includes(current)) {
      open.push(current);
    }
    this._id = id;
    const response = await this._request(id, {
      method: 'PUT',
      body: JSON.stringify({
        open,
        split,
        stopped,
        current,
        focused: document.hasFocus()
      })
    });
    if (!response.ok) {
      throw new ServerConnection.ResponseError(response);
    }
  }

  private _id: string | null = null;
  private _poll: Poll;
}
