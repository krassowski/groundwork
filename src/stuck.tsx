/** Why the agent of a task cannot go on, in words that a person reads once. */

import type { TranslationBundle } from '@jupyterlab/translation';
import * as React from 'react';

import type { ITaskState } from './format';
import { SILENT_AFTER } from './tasks';

/** An error that an agent cannot solve with another call, such as a missing kernel. */
export class StuckError extends Error {}

/** With more reasons, the person opens the tasks to read them. */
const MAX_REASONS = 3;

/** The same words for each task that has the same problem. */
export function reasonFrom(message: string, notebook: string | null): string {
  const lines = message.trim().split('\n');
  // The last line of a traceback names the error.
  const words = [...new Set([lines[0], lines[lines.length - 1]])].join(' ');
  return notebook ? words.split(notebook).join("the task's notebook") : words;
}

/** Agents wrote or got the reason, and to them the reader is "the person". */
export function whyStuck(
  { why }: Pick<ITaskState, 'why'>,
  trans: TranslationBundle
): string {
  return why === undefined
    ? trans.__(
        'This page has seen no activity of the agent for more than %1 minutes.',
        SILENT_AFTER / 60_000
      )
    : why
        .replace(/\bAsk the person to\b/g, 'You have to')
        .replace(/\bThe person has\b/g, 'You have')
        .replace(/\bthe person has\b/g, 'you have');
}

/** Each reason once, with the number of its tasks. */
export function stuckReasons(
  tasks: Pick<ITaskState, 'why'>[],
  trans: TranslationBundle
): [string, number][] {
  const counts = new Map<string, number>();
  for (const why of tasks.map(task => whyStuck(task, trans))) {
    counts.set(why, (counts.get(why) ?? 0) + 1);
  }
  return counts.size > MAX_REASONS
    ? [[trans.__('Click a task to read why.'), tasks.length]]
    : [...counts];
}

export function StuckTasks(props: {
  tasks: Pick<ITaskState, 'why'>[];
  trans: TranslationBundle;
}): JSX.Element {
  const { tasks, trans } = props;
  return (
    <>
      {stuckReasons(tasks, trans).map(([why, count]) => (
        <React.Fragment key={why}>
          <span className="groundwork-stuck">
            {trans._n('%1 task is stuck.', '%1 tasks are stuck.', count)}
          </span>{' '}
          {why}{' '}
        </React.Fragment>
      ))}
    </>
  );
}
