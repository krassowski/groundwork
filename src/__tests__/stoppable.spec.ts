import { StoppableWork } from '../stoppable';

describe('StoppableWork', () => {
  let work: StoppableWork;
  let signals: Map<string, AbortSignal>;
  let interrupts: string[];
  let ends: Map<string, () => void>;

  const start = (id: string): Promise<void> =>
    work.do(
      id,
      signal => {
        signals.set(id, signal);
        return new Promise(resolve => ends.set(id, resolve));
      },
      () => {
        interrupts.push(id);
      }
    );

  beforeEach(() => {
    jest.useFakeTimers();
    work = new StoppableWork();
    signals = new Map();
    interrupts = [];
    ends = new Map();
    void start('a');
    void start('b');
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gets the reason that the person stopped it', () => {
    const reason = new Error('Stopped');
    void work.stop(id => id === 'a', reason);
    expect(signals.get('a')!.reason).toBe(reason);
  });

  it('is there until it ends', async () => {
    const isThere = (): boolean => work.has(id => id === 'a');
    const before = isThere();
    ends.get('a')!();
    await jest.advanceTimersByTimeAsync(0);
    expect([before, isThere()]).toEqual([true, false]);
  });

  it('goes on when the person stops other work', () => {
    void work.stop(id => id === 'a', new Error('Stopped'));
    expect([signals.get('b')!.aborted, interrupts]).toEqual([false, ['a']]);
  });

  it('is interrupted until it ends', async () => {
    void work.stop(id => id === 'a', new Error('Stopped'));
    await jest.advanceTimersByTimeAsync(2500);
    ends.get('a')!();
    await jest.advanceTimersByTimeAsync(5000);
    expect(interrupts).toEqual(['a', 'a', 'a']);
  });

  it('is not interrupted when it ended before', async () => {
    ends.get('a')!();
    await jest.advanceTimersByTimeAsync(0);
    void work.stop(() => true, new Error('Stopped'));
    expect(interrupts).toEqual(['b']);
  });
});
