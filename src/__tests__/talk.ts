import { YNotebook } from '@jupyter/ydoc';

import type { IAnswer } from '../cells';
import { findAnswer } from '../cells';
import type { IMessage, ITasksOption, ITaskState } from '../format';
import type { IMessagesData } from '../messagesData';
import { messagesData } from '../messagesData';
import { writeSplit, writeTask } from '../tasks';

/** The time so many seconds after the start of the first agent. */
export const at = (seconds: number): string =>
  new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();

/** Italy and Spain used the message of Greece, and Spain made another choice. Peru did not use it. */
export class Talk {
  /** More tasks, whose agents did not use a message either. */
  constructor(others = 0) {
    const quiet = Array.from({ length: others }, (_, i) => `Region ${i + 1}`);
    const { id } = writeSplit(
      this.notebook,
      {
        question: 'Which years stay?',
        instructions: '',
        tasks: ['Greece', 'Italy', 'Spain', 'Peru', ...quiet],
        folder: 'years'
      },
      'years'
    );
    this.id = id;
    for (const name of quiet) {
      this.write(name, { started: at(5), at: at(50) });
    }
    this.write('Greece', { started: at(0), at: at(60) });
    this.write('Peru', { started: at(5), at: at(50) });
    this.write('Italy', { started: at(40), read_at: [at(40)], at: at(90) });
    this.write('Spain', {
      started: at(45),
      read_at: [at(45)],
      at: at(100),
      finding: 'Unlike Greece, 2015 goes.',
      follows: ['Greece']
    });
    this.say('Greece', 30, 'Keep 2015.');
    this.say('Italy', 70, '2015 stays, as in Greece.', {
      follows: ['Greece']
    });
    this.compare([
      { text: 'Keep the year', tasks: ['Greece', 'Italy', 'Peru'] },
      { text: 'Remove the year', tasks: ['Spain'] }
    ]);
  }

  readonly notebook = YNotebook.create() as YNotebook;
  readonly id: string;

  get answer(): IAnswer {
    return findAnswer(this.notebook, this.id)!;
  }

  get data(): IMessagesData {
    return messagesData(this.answer, [
      { path: 'years.ipynb', notebook: this.notebook }
    ]);
  }

  write(name: string, state: Partial<ITaskState>): void {
    writeTask(this.notebook, this.id, name, {
      state: 'done',
      finding: `The finding of ${name}.`,
      ...state
    });
  }

  say(
    task: string | undefined,
    seconds: number,
    text: string,
    more: Partial<IMessage> = {}
  ): void {
    const message = { text, at: at(seconds), ...(task ? { task } : {}) };
    this._set(`message:${seconds}`, { ...message, ...more });
  }

  forgetMessages(): void {
    const { cell } = this.answer;
    Object.keys(cell.getMetadata())
      .filter(key => key.startsWith('groundwork:message:'))
      .forEach(key => cell.deleteMetadata(key));
  }

  compare(options: ITasksOption[]): void {
    this._set(
      'differences',
      options.map(option => ({ at: at(200), ...option }))
    );
  }

  private _set(key: string, value: object): void {
    this.answer.cell.setMetadata(`groundwork:${key}`, value as any);
  }
}
