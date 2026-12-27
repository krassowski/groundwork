import type { Throttler } from '@lumino/polling';

import { throttled } from '../throttled';

describe('throttled', () => {
  let ends: (() => void)[];
  let calls: Throttler;

  const wait = (milliseconds: number): Promise<void> =>
    jest.advanceTimersByTimeAsync(milliseconds);

  beforeEach(() => {
    jest.useFakeTimers();
    ends = [];
    calls = throttled(
      () => new Promise<void>(resolve => ends.push(resolve)),
      1000
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('runs once for several calls', async () => {
    const work = jest.fn(async () => undefined);
    calls = throttled(work, 1000);
    void calls.invoke();
    await wait(500);
    void calls.invoke();
    await wait(500);
    expect(work).toHaveBeenCalledTimes(1);
  });

  describe('for a call while the work runs', () => {
    beforeEach(async () => {
      void calls.invoke();
      await wait(1000);
      void calls.invoke();
      await wait(1000);
    });

    it('does not run the work at the same time', () => {
      expect(ends).toHaveLength(1);
    });

    it('runs the work again after its end', async () => {
      ends[0]();
      await wait(0);
      expect(ends).toHaveLength(2);
    });
  });
});
