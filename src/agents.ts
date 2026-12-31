import type { ISharedNotebook } from '@jupyter/ydoc';

import type { IAnswer } from './cells';
import { readAnswers } from './cells';
import type { Chats } from './chat';
import type { IActivity } from './format';
import { answerKey } from './format';
import {
  isHalted,
  isSilent,
  levelOf,
  needsLook,
  readTasks,
  workLimitsOf
} from './tasks';
import { sentTo } from './prompt';
import { hasSuggestion, suggestionOf } from './suggest';

export type AgentState =
  | 'asks'
  | 'stuck'
  | 'working'
  | 'critical'
  | 'look'
  | 'stopped'
  | 'waiting'
  | 'done';

export const STATES: AgentState[] = [
  'asks',
  'stuck',
  'working',
  'critical',
  'look',
  'stopped',
  'waiting',
  'done'
];

export interface IAgentRow {
  key: string;
  /** The name of the task, or the question of the person. */
  title: string;
  state: AgentState;
  agent?: string;
  question?: string;
  notebook: string;
  id: string;
  task?: string;
  hasNotebook?: boolean;
  /** The ID of a cell that an agent suggests to change. */
  cell?: string;
  /** In milliseconds, like `ended`. */
  started?: number;
  ended?: number;
  last?: IActivity;
  /** Why its agent is stuck. */
  why?: string;
}

interface ISources {
  chats: Pick<Chats, 'state'>;
  activity: (
    notebook: ISharedNotebook,
    id: string,
    task: string
  ) => IActivity | undefined;
}

const time = (text: string | undefined): number | undefined =>
  text === undefined ? undefined : Date.parse(text);

export function agentRows(
  notebooks: { path: string; notebook: ISharedNotebook }[],
  sources: ISources
): IAgentRow[] {
  const rows = notebooks.flatMap(({ path, notebook }) => [
    ...readAnswers(notebook).flatMap(answer => [
      ...askedRow(answer, path, sources),
      ...taskRows(answer, path, notebook, sources)
    ]),
    ...suggestionRows(notebook, path)
  ]);
  return rows.sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state));
}

function suggestionRows(notebook: ISharedNotebook, path: string): IAgentRow[] {
  return notebook.cells.filter(hasSuggestion).map(cell => {
    const { by, why } = suggestionOf(cell)!;
    return {
      key: cell.id,
      title: why,
      state: 'asks',
      agent: by,
      notebook: path,
      id: cell.id,
      cell: cell.id
    };
  });
}

function askedRow(
  answer: IAnswer,
  notebook: string,
  { chats }: ISources
): IAgentRow[] {
  const sent = sentTo(answer);
  const kind = chats.state(answer.id, notebook)?.kind;
  // Subagents do this work, and the tasks show it.
  if (!kind || answer.record.split) {
    return [];
  }
  return [
    {
      key: answer.id,
      title: answer.question,
      state:
        kind === 'permission' ? 'asks' : kind === 'stopping' ? 'working' : kind,
      agent: sent?.agent ?? answer.record.agent,
      notebook,
      id: answer.id,
      started: time(sent?.at)
    }
  ];
}

function taskRows(
  answer: IAnswer,
  path: string,
  notebook: ISharedNotebook,
  { activity }: ISources
): IAgentRow[] {
  const { halted } = workLimitsOf(answer);
  return readTasks(answer).map(task => {
    const last = activity(notebook, answer.id, task.name);
    return {
      key: `${answer.id}/${task.name}`,
      title: task.name,
      state: needsLook(task)
        ? (levelOf(task) as 'critical' | 'look')
        : isSilent(task, last?.at)
          ? 'stuck'
          : isHalted(task, halted)
            ? 'stopped'
            : task.state,
      agent: task.agent,
      question: answer.question,
      notebook: path,
      id: answer.id,
      task: task.name,
      hasNotebook: task.notebook !== null,
      started: time(task.started),
      ended: time(task.at ?? task.stopped),
      last,
      why: task.why
    };
  });
}

/** The tasks of each question. The first question is the one of the first row. */
export function questionsOf(rows: IAgentRow[]): IAgentRow[][] {
  const questions = new Map<string, IAgentRow[]>();
  for (const row of rows) {
    if (row.task !== undefined) {
      const key = answerKey(row.notebook, row.id);
      questions.set(key, [...(questions.get(key) ?? []), row]);
    }
  }
  return [...questions.values()];
}

/** A length of time for people: `48 s`, `3 min`. */
export function duration(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  return seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}
