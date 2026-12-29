import type { ISharedNotebook } from '@jupyter/ydoc';
import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import type { IAnswer } from './cells';
import { findAnswer } from './cells';
import { PerNotebook } from './perNotebook';
import type { ITask } from './tasks';
import { isHeld, readTasks, workLimitsOf } from './tasks';

interface ICountdown {
  /** An old notebook, or one from somebody else, never starts agents by itself. */
  sawWork: boolean;
  /** Stays until the person starts the other tasks. */
  isPaused: boolean;
  hasStarted: boolean;
  /** When the other tasks start, in milliseconds. */
  at?: number;
  timer?: number;
}

/** Starts the tasks that wait after the first findings, unless the person pauses them. */
export class AutoStart {
  /** With 0 seconds, the tasks wait for the person. */
  constructor(private _seconds: () => number) {}

  get changed(): ISignal<this, void> {
    return this._changed;
  }

  get seconds(): number {
    return this._seconds();
  }

  /** Null when there is no countdown. */
  startsAt(notebook: ISharedNotebook, id: string): number | null {
    return this._of(notebook, id).at ?? null;
  }

  /** Whether the other tasks started without a click. */
  hasStarted(notebook: ISharedNotebook, id: string): boolean {
    return this._of(notebook, id).hasStarted;
  }

  /** Call this after each change. `start` is null when the page cannot ask an agent. */
  update(
    notebook: ISharedNotebook,
    question: IAnswer,
    start: (() => Promise<void>) | null
  ): void {
    const countdown = this._of(notebook, question.id);
    const tasks = readTasks(question);
    countdown.sawWork ||= tasks.some(({ state }) => state === 'working');
    const { halted } = workLimitsOf(question);
    if (halted) {
      countdown.hasStarted = false;
    }
    const canCount =
      start !== null &&
      this.seconds > 0 &&
      countdown.sawWork &&
      !countdown.isPaused &&
      waitsForPerson(question);
    if (!canCount) {
      this._clear(countdown);
    } else if (countdown.at === undefined) {
      const time = this.seconds * 1000;
      countdown.at = Date.now() + time;
      countdown.timer = window.setTimeout(() => {
        const now = findAnswer(notebook, question.id);
        this._clear(countdown);
        // The page can be late to notice a click or another page's change.
        if (now && waitsForPerson(now)) {
          this._start(countdown, start);
        }
      }, time);
      this._changed.emit();
    }
  }

  /** The tasks then wait until the person starts them. */
  pause(notebook: ISharedNotebook, id: string): void {
    const countdown = this._of(notebook, id);
    if (countdown.at !== undefined) {
      countdown.isPaused = true;
      this._clear(countdown);
    }
  }

  /** Without the page of the notebook, nobody could pause its tasks. */
  forget(notebook: ISharedNotebook): void {
    const countdowns = this._countdowns.of(notebook);
    countdowns.forEach(countdown => window.clearTimeout(countdown.timer));
    countdowns.clear();
  }

  private _start(countdown: ICountdown, start: () => Promise<void>): void {
    countdown.hasStarted = true;
    this._changed.emit();
    start().catch(reason => {
      console.error('The other tasks did not start.', reason);
      countdown.hasStarted = false;
      this._changed.emit();
    });
  }

  private _clear(countdown: ICountdown): void {
    if (countdown.at !== undefined) {
      window.clearTimeout(countdown.timer);
      countdown.at = undefined;
      this._changed.emit();
    }
  }

  private _of(notebook: ISharedNotebook, id: string): ICountdown {
    const countdowns = this._countdowns.of(notebook);
    let countdown = countdowns.get(id);
    if (!countdown) {
      countdown = { sawWork: false, isPaused: false, hasStarted: false };
      countdowns.set(id, countdown);
    }
    return countdown;
  }

  private _changed = new Signal<this, void>(this);
  private _countdowns = new PerNotebook(() => new Map<string, ICountdown>());
}

/** Whether the first findings are there and the other tasks wait only for the person. */
function waitsForPerson(question: IAnswer): boolean {
  return (
    !workLimitsOf(question).halted &&
    isHeld(question) &&
    areFirstDone(readTasks(question))
  );
}

/** A task that is stuck or stopped needs the person before the others start. */
function areFirstDone(tasks: ITask[]): boolean {
  const states = tasks.map(({ state }) => state);
  return (
    states.includes('done') &&
    states.every(state => state === 'done' || state === 'waiting') &&
    // The person asked for these again, and their agents have not started.
    !tasks.some(({ state, wanted }) => state === 'waiting' && wanted)
  );
}
