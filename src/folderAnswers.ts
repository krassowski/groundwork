import type { ISharedNotebook } from '@jupyter/ydoc';
import { PathExt } from '@jupyterlab/coreutils';
import type { Contents } from '@jupyterlab/services';

import type { IAnswer } from './cells';
import {
  hasOpenDispute,
  dataDisagree,
  isUnchecked,
  outdated,
  questionRun,
  readAnswers,
  sourceState
} from './cells';
import { pathBeside, readNotebook } from './closedNotebooks';
import { usedOption } from './format';
import { errorOf } from './outputs';
import { needsLook, readTasks } from './tasks';
import { isPrompt } from './prompt';

const MAX_NOTEBOOKS = 60;

export interface ILoadedNotebook {
  path: string;
  notebook: ISharedNotebook;
}

export type Concern =
  | 'failed'
  | 'choose'
  | 'against'
  | 'unchecked'
  | 'disputed'
  | 'older'
  | 'uses disputed'
  | 'changed'
  | 'not run'
  /** Some tasks are not done. */
  | 'open'
  | 'tasks';

export const CONCERNS: Concern[] = [
  'failed',
  'choose',
  'against',
  'unchecked',
  'disputed',
  'uses disputed',
  'older',
  'changed',
  'not run',
  'open',
  'tasks'
];

export interface IFolderAnswer {
  key: string;
  path: string;
  answer: IAnswer;
  concerns: Concern[];
  uses: string[];
  /** The keys of all answers that build on it, directly or through others. */
  usedBy: string[];
}

export function keyOf(path: string, id: string): string {
  return `${path}#${id}`;
}

export function readFolderAnswers(
  notebooks: ILoadedNotebook[]
): IFolderAnswer[] {
  const all = new Map<string, IFolderAnswer>();
  for (const { path, notebook } of notebooks) {
    for (const answer of readAnswers(notebook)) {
      if (!isPrompt(answer) && !answer.record.task) {
        const key = keyOf(path, answer.id);
        const uses = (answer.record.builds_on ?? []).map(link =>
          keyOf(link.notebook ? pathBeside(path, link.notebook) : path, link.id)
        );
        all.set(key, { key, path, answer, uses, usedBy: [], concerns: [] });
      }
    }
  }
  const answers = [...all.values()];
  for (const each of answers) {
    each.concerns = concernsOf(each, all);
    each.usedBy = usersOf(each.key, answers);
  }
  return inOrder(answers);
}

function taskNotebooks({ path, notebook }: ILoadedNotebook): string[] {
  return readAnswers(notebook)
    .flatMap(readTasks)
    .flatMap(task => (task.notebook ? [pathBeside(path, task.notebook)] : []));
}

function concernsOf(
  { answer, path, uses }: IFolderAnswer,
  all: Map<string, IFolderAnswer>
): Concern[] {
  const inNotebook = [...all.values()]
    .filter(each => each.path === path)
    .map(each => each.answer);
  const reason = outdated(answer, inNotebook, (notebook, id) => {
    const source = all.get(keyOf(pathBeside(path, notebook), id));
    return source && sourceState(source.answer, [source.answer]);
  });
  const buildsOnDisputed = uses.some(key => {
    const source = all.get(key)?.answer;
    return source !== undefined && hasOpenDispute(source);
  });
  const tasks = readTasks(answer);
  const hasFailed = answer.code.some(cell => errorOf(cell.getOutputs()));
  const found: Record<Concern, boolean> = {
    failed: hasFailed || questionRun(answer).code_stopped !== undefined,
    choose: questionRun(answer).undecided !== undefined,
    against: dataDisagree(answer),
    unchecked: isUnchecked(answer),
    disputed: hasOpenDispute(answer),
    'uses disputed': buildsOnDisputed,
    older: reason?.kind === 'older',
    changed: reason?.kind === 'code changed',
    'not run': reason?.kind === 'not run' && !hasFailed,
    open: tasks.some(task => task.state !== 'done'),
    tasks: tasks.some(needsLook)
  };
  return CONCERNS.filter(each => found[each]);
}

function usersOf(key: string, answers: IFolderAnswer[]): string[] {
  const known = new Set([key]);
  let found = 0;
  while (found < known.size) {
    found = known.size;
    answers
      .filter(each => each.uses.some(used => known.has(used)))
      .forEach(each => known.add(each.key));
  }
  known.delete(key);
  return answers.map(each => each.key).filter(each => known.has(each));
}

/** Put each answer after the answers that it builds on. */
function inOrder(answers: IFolderAnswer[]): IFolderAnswer[] {
  const byKey = new Map(answers.map(each => [each.key, each]));
  const ordered = new Set<IFolderAnswer>();
  const add = (each: IFolderAnswer, above: Set<string>): void => {
    if (ordered.has(each) || above.has(each.key)) {
      return;
    }
    const path = new Set([...above, each.key]);
    each.uses.forEach(key => {
      const used = byKey.get(key);
      if (used) {
        add(used, path);
      }
    });
    ordered.add(each);
  };
  answers.forEach(each => add(each, new Set()));
  return [...ordered];
}

export interface ISharedChoice {
  options: { text: string; keys: string[] }[];
}

export function sharedChoices(answers: IFolderAnswer[]): ISharedChoice[] {
  const choices = new Map<string, ISharedChoice>();
  for (const { key, answer } of answers) {
    for (const assumption of answer.record.assumes) {
      const texts = assumption.options.map(option => option.text);
      if (texts.length < 2) {
        continue;
      }
      const words = texts
        .map(text => text.toLowerCase())
        .sort()
        .join('\n');
      const choice = choices.get(words) ?? {
        options: texts.map(text => ({ text, keys: [] }))
      };
      choices.set(words, choice);
      const used = texts[usedOption(assumption)].toLowerCase();
      choice.options
        .find(({ text }) => text.toLowerCase() === used)!
        .keys.push(key);
    }
  }
  return [...choices.values()].filter(
    ({ options }) => options.reduce((sum, { keys }) => sum + keys.length, 0) > 1
  );
}

/** Reads a notebook again only after its file has changed. */
export class FolderNotebooks {
  constructor(private _contents: Contents.IManager) {}

  /** Open notebooks have changes that their files lack. */
  async load(
    folder: string,
    open: ILoadedNotebook[]
  ): Promise<ILoadedNotebook[]> {
    const { content } = await this._contents.get(folder);
    const files = (content as Contents.IModel[])
      .filter(file => file.type === 'notebook')
      .slice(0, MAX_NOTEBOOKS);
    const loaded = await Promise.all(
      files.map(async ({ name, last_modified }) => {
        const path = PathExt.join(folder, name);
        return (
          open.find(each => each.path === path) ??
          this._read(path, last_modified)
        );
      })
    );
    const known = loaded.filter(
      (each): each is ILoadedNotebook => each !== null
    );
    // The question already has the findings of these notebooks.
    const tasks = new Set([...known, ...open].flatMap(taskNotebooks));
    const elsewhere = open.filter(
      ({ path }) => PathExt.dirname(path) !== folder && !tasks.has(path)
    );
    return [...known, ...elsewhere];
  }

  private async _read(
    path: string,
    modified: string
  ): Promise<ILoadedNotebook | null> {
    const known = this._files.get(path);
    if (known?.modified === modified) {
      return known.loaded;
    }
    let loaded: ILoadedNotebook | null = null;
    try {
      loaded = { path, notebook: await readNotebook(this._contents, path) };
    } catch (reason) {
      console.warn(`The answers of ${path} were not read.`, reason);
    }
    this._files.set(path, { modified, loaded });
    return loaded;
  }

  private _files = new Map<
    string,
    { modified: string; loaded: ILoadedNotebook | null }
  >();
}
