import './silenceYjsWarning';

import { AutoStart } from '../autoStart';
import { findAnswer } from '../cells';
import type { ITaskState } from '../format';
import { haltTasks, writeSplit, writeTask, writeWorkLimits } from '../tasks';
import { FakePanel } from './fakes';

const DONE: ITaskState = { state: 'done', finding: 'Yes' };

describe('AutoStart', () => {
  let fake: FakePanel;
  let id: string;
  let autoStart: AutoStart;
  let seconds: number;
  const start = jest.fn(async () => undefined as void);

  const update = (begin: typeof start | null = start): void =>
    autoStart.update(fake.notebook, findAnswer(fake.notebook, id)!, begin);
  const write = (name: string, state: ITaskState): void => {
    writeTask(fake.notebook, id, name, state);
    update();
  };
  const startsAt = (): number | null => autoStart.startsAt(fake.notebook, id);
  const doFirst = (): void => {
    write('Chile', { state: 'working' });
    write('Chile', DONE);
  };

  beforeEach(() => {
    jest.useFakeTimers();
    start.mockReset().mockResolvedValue(undefined);
    seconds = 30;
    fake = new FakePanel();
    const split = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru', 'Iran', 'Cuba'],
      folder: 'b'
    };
    ({ id } = writeSplit(fake.notebook, split, 'b', 1));
    autoStart = new AutoStart(() => seconds);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('starts the other tasks after the time', () => {
    doFirst();
    jest.advanceTimersByTime(30000);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('does not start them earlier', () => {
    doFirst();
    jest.advanceTimersByTime(29900);
    expect(start).not.toHaveBeenCalled();
  });

  it('keeps the time after another change', () => {
    doFirst();
    const at = startsAt();
    jest.advanceTimersByTime(10000);
    update();
    expect(startsAt()).toBe(at);
  });

  it('notes that the tasks started without a click', () => {
    doFirst();
    jest.advanceTimersByTime(30000);
    expect(autoStart.hasStarted(fake.notebook, id)).toBe(true);
  });

  it('waits until the first tasks are done', () => {
    write('Chile', { state: 'working' });
    expect(startsAt()).toBeNull();
  });

  it('never starts agents in a notebook where it saw no agent work', () => {
    write('Chile', DONE);
    expect(startsAt()).toBeNull();
  });

  it('does not start the tasks after a pause', () => {
    doFirst();
    autoStart.pause(fake.notebook, id);
    update();
    jest.advanceTimersByTime(60000);
    expect(start).not.toHaveBeenCalled();
  });

  it('does not count a pause before the countdown', () => {
    write('Chile', { state: 'working' });
    autoStart.pause(fake.notebook, id);
    write('Chile', DONE);
    expect(startsAt()).not.toBeNull();
  });

  it.each(['stuck', 'stopped'] as const)(
    'waits for the person when a task is %s',
    state => {
      write('Chile', { state: 'working' });
      write('Peru', DONE);
      write('Chile', { state });
      expect(startsAt()).toBeNull();
    }
  );

  it('waits for the person with 0 seconds', () => {
    seconds = 0;
    doFirst();
    expect(startsAt()).toBeNull();
  });

  it('waits for the person without a chat', () => {
    doFirst();
    update(null);
    expect(startsAt()).toBeNull();
  });

  it('does not start tasks that the person started just before', () => {
    doFirst();
    writeWorkLimits(fake.notebook, id, {});
    jest.advanceTimersByTime(30000);
    expect(start).not.toHaveBeenCalled();
  });

  it('does not start tasks that the person stopped just before', () => {
    doFirst();
    haltTasks(fake.notebook, id);
    jest.advanceTimersByTime(30000);
    expect(start).not.toHaveBeenCalled();
  });

  it('does not start tasks of a closed notebook', () => {
    doFirst();
    autoStart.forget(fake.notebook);
    jest.advanceTimersByTime(30000);
    expect(start).not.toHaveBeenCalled();
  });

  it('does not note a start that failed', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation();
    start.mockRejectedValue(new Error('No chat'));
    doFirst();
    await jest.advanceTimersByTimeAsync(30000);
    expect(autoStart.hasStarted(fake.notebook, id)).toBe(false);
    error.mockRestore();
  });
});
