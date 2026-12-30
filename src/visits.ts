import type { IDocumentManager } from '@jupyterlab/docmanager';
import type { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';

import type { IShownMessage } from './chat';
import type { Notebooks } from './notebooks';
import type { Prompts } from './prompts';

/** How long the new page can take to load, in milliseconds. */
const TIME_LIMIT = 120_000;

/** What the person wants to do in a notebook that may not be open. */
export interface IVisit {
  /** Shows the answer with this ID. */
  answer?: string;
  /** Adds a question at the end. */
  ask?: {
    /** The name of the file that the question is about. */
    file?: string;
    /** Whether the first cell reads the file. */
    isRead?: boolean;
  };
  /** Puts a message of the chat at the end. */
  message?: IShownMessage;
}

/**
 * Opens notebooks for the person. Jupyter Notebook opens each one in its own
 * page, so the page that the person leaves tells the new page what to do.
 */
export class Visits {
  constructor(private _options: Visits.IOptions) {
    if (!_options.hasTabs) {
      _options.tracker.widgetAdded.connect(
        (_, panel) => void this._arrive(panel)
      );
    }
  }

  async visit(path: string, visit: IVisit): Promise<void> {
    const { notebooks, documents, activate, baseUrl } = this._options;
    if (notebooks.isElsewhere(path)) {
      leaveNote(noteKey(baseUrl, path), visit);
      documents.openOrReveal(path, 'Notebook');
      return;
    }
    const panel = await notebooks.open(path);
    activate(panel);
    await this._carryOut(panel, visit);
  }

  private async _arrive(panel: NotebookPanel): Promise<void> {
    await Promise.all([panel.context.ready, panel.revealed]);
    // The page that the person leaves also creates a panel, and removes it.
    const key = noteKey(this._options.baseUrl, panel.context.localPath);
    const visit = panel.isAttached && takeNote(key);
    if (visit) {
      await this._carryOut(panel, visit);
    }
  }

  private async _carryOut(
    panel: NotebookPanel,
    { answer, ask, message }: IVisit
  ): Promise<void> {
    if (answer !== undefined) {
      const { showQuestion } = await import('./follow');
      await showQuestion(panel, answer);
    }
    if (message) {
      const prompts = await this._options.loadPrompts();
      await prompts.keepMessage(panel, message);
    }
    if (ask) {
      const prompts = await this._options.loadPrompts();
      const id = await prompts.addAtEnd(panel);
      if (ask.isRead) {
        this._options.runCell(panel, 0);
      } else if (ask.file !== undefined) {
        prompts.startFrom(panel, id, ask.file);
      }
    }
  }
}

export namespace Visits {
  export interface IOptions {
    tracker: Pick<INotebookTracker, 'widgetAdded'>;
    documents: Pick<IDocumentManager, 'openOrReveal'>;
    notebooks: Pick<Notebooks, 'isElsewhere' | 'open'>;
    hasTabs: boolean;
    /** The storage of the browser can hold notes for several servers. */
    baseUrl: string;
    activate: (panel: NotebookPanel) => void;
    loadPrompts: () => Promise<
      Pick<Prompts, 'addAtEnd' | 'startFrom' | 'keepMessage'>
    >;
    runCell: (panel: NotebookPanel, index: number) => void;
  }
}

/**
 * The note is not in the address of the page, because then a link from someone
 * else could run the first cell of a notebook.
 */
const noteKey = (baseUrl: string, path: string): string =>
  `groundwork:visit:${baseUrl}:${path}`;

function leaveNote(key: string, visit: IVisit): void {
  const until = Date.now() + TIME_LIMIT;
  try {
    localStorage.setItem(key, JSON.stringify({ visit, until }));
  } catch (reason) {
    // The new page still shows the notebook.
    console.warn('The browser does not store data for this page.', reason);
  }
}

function takeNote(key: string): IVisit | undefined {
  try {
    const note = localStorage.getItem(key);
    localStorage.removeItem(key);
    const { visit, until } = JSON.parse(note ?? '{}');
    return until > Date.now() ? visit : undefined;
  } catch {
    return undefined;
  }
}
