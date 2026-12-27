import type { ISharedNotebook } from '@jupyter/ydoc';
import { YNotebook } from '@jupyter/ydoc';
import { PathExt } from '@jupyterlab/coreutils';
import type { INotebookContent } from '@jupyterlab/nbformat';
import type { Contents } from '@jupyterlab/services';

import type { ISourceState } from './cells';
import { readAnswers, sourceState } from './cells';
import type { IAnswerLink } from './format';

export async function linkToClosedAnswer(
  contents: Contents.IManager,
  path: string,
  id: string
): Promise<IAnswerLink> {
  const notebook = await readNotebook(contents, path);
  const answer = readAnswers(notebook).find(each => each.id === id);
  if (!answer) {
    throw new Error(`No answer in ${path} has the ID "${id}".`);
  }
  return { id, question: answer.question };
}

export async function readNotebook(
  contents: Contents.IManager,
  path: string
): Promise<ISharedNotebook> {
  const file = await contents.get(path, { type: 'notebook', content: true });
  const notebook = YNotebook.create();
  notebook.fromJSON(file.content as INotebookContent);
  return notebook;
}

/** The state of the answers that open answers build on. */
export class ClosedNotebookAnswers {
  constructor(
    private _contents: Contents.IManager,
    private _onRead: () => void
  ) {
    _contents.fileChanged?.connect((_, { type, newValue }) => {
      const path = newValue?.path;
      if (type === 'save' && path && this._states.delete(path)) {
        this._onRead();
      }
    });
  }

  /** The state of an answer, or undefined until the file is read. */
  state(path: string, id: string): ISourceState | undefined {
    const known = this._states.get(path);
    if (!known) {
      this._states.set(path, new Map());
      void this._read(path);
    }
    return known?.get(id);
  }

  private async _read(path: string): Promise<void> {
    let states = new Map<string, ISourceState>();
    try {
      const notebook = await readNotebook(this._contents, path);
      const answers = readAnswers(notebook);
      states = new Map(
        answers.map(each => [each.id, sourceState(each, answers)])
      );
    } catch {
      // Without the file, the state of its answers is not known.
    }
    this._states.set(path, states);
    this._onRead();
  }

  private _states = new Map<string, Map<string, ISourceState>>();
}

/** `path` starts at the folder of the notebook. */
export function pathBeside(notebook: string, path: string): string {
  return PathExt.normalize(PathExt.join(PathExt.dirname(notebook), path));
}
