import { isNew, runIsolated, sendIsolated } from '../kernel';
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

  it('sends the code and the check to Python as separate requests', async () => {
    kernel.language = 'python';
    await runIsolated(kernel.connection, 'low = 1', 'low > 0');
    expect(kernel.requests.map(code => code.split('\n').pop())).toEqual([
      'get_ipython().groundwork_tasks.run_isolated_in_notebook("low = 1", True)',
      'get_ipython().groundwork_tasks.check_in_notebook("low > 0")'
    ]);
  });

  it('sends the code before the check to R again', async () => {
    await runIsolated(kernel.connection, 'low <- 1', 'low > 0');
    expect(kernel.requests).toEqual(['low <- 1', 'low <- 1\nlow > 0']);
  });

  it('separates the outputs of the check from those of the code', async () => {
    kernel.outputs = { 'low <- 1\nlow > 0': [value('TRUE')] };
    const { outputs, check } = await runIsolated(
      kernel.connection,
      'low <- 1',
      'low > 0'
    );
    expect([outputs, check]).toMatchObject([[], [value('TRUE')]]);
  });
});

describe('sendIsolated', () => {
  it('sends nothing while the language of the kernel is not known', () => {
    const kernel = new FakeKernel();
    expect([sendIsolated(kernel.connection, '1'), kernel.requests]).toEqual([
      null,
      []
    ]);
  });
});
