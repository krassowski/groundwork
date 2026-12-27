import type { ISessionContext } from '@jupyterlab/apputils';
import { Signal } from '@lumino/signaling';

import { isNew, kernelOf, runIsolated } from '../kernel';
import { FakeKernel, value } from './fakes';

describe('isNew', () => {
  it.each([
    ['ipython', 0, true],
    ['ipython', 1, false],
    ['xeus-r', 0, true],
    ['IRkernel', 1, true],
    ['IRkernel', 2, false]
  ])('of %s with the count %i is %s', async (implementation, count, isIt) => {
    const kernel = new FakeKernel();
    kernel.implementation = implementation;
    kernel.count = count;
    expect(await isNew(kernel.connection)).toBe(isIt);
  });
});

describe('runIsolated', () => {
  let kernel: FakeKernel;

  beforeEach(() => {
    kernel = new FakeKernel();
  });

  it('gives Python code to the tasks of the kernel', async () => {
    kernel.language = 'python';
    await runIsolated(kernel.connection, 'low = 1');
    expect(kernel.requests.map(code => code.split('\n').pop())).toEqual([
      'get_ipython().groundwork_tasks.run_isolated("", "low = 1")'
    ]);
  });

  it('returns the outputs of R code', async () => {
    kernel.outputs = { 'low > 0': [value('TRUE')] };
    expect(await runIsolated(kernel.connection, 'low > 0')).toMatchObject([
      value('TRUE')
    ]);
  });

  it('sends code again when the kernel drops it', async () => {
    kernel.drops = 1;
    await runIsolated(kernel.connection, 'low');
    expect(kernel.requests).toEqual(['low', 'low']);
  });
});

describe('A kernel that exits while it starts', () => {
  const kernel = {
    info: new Promise(() => undefined),
    disposed: new Signal<object, void>({}),
    isDisposed: false
  };

  const found = (kernel: object): ReturnType<typeof kernelOf> => {
    const context = { ready: Promise.resolve(), session: { kernel } };
    return kernelOf(context as unknown as ISessionContext);
  };

  it('counts as no kernel for a call that waits for it', async () => {
    const waiting = found(kernel);
    await new Promise(resolve => setTimeout(resolve, 5));
    kernel.disposed.emit();
    expect(await waiting).toBe('no kernel');
  });

  it('counts as no kernel for a later call', async () => {
    expect(await found({ ...kernel, isDisposed: true })).toBe('no kernel');
  });
});
