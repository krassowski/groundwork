import './silenceYjsWarning';

import { Context } from '@jupyterlab/docregistry';

import { BackgroundNotebooks } from '../background';
import { StuckError } from '../stuck';
import { FakePanel } from './fakes';

const mockContext = {
  initialize: async () => undefined,
  ready: Promise.resolve()
};

jest.mock('@jupyterlab/docregistry', () => ({
  ...jest.requireActual('@jupyterlab/docregistry'),
  Context: jest.fn(() => mockContext)
}));
jest.mock('@jupyterlab/notebook', () => ({
  ...jest.requireActual('@jupyterlab/notebook'),
  NotebookWidgetFactory: jest.fn(() => ({
    createNew: () => ({ dispose: () => undefined }),
    dispose: () => undefined
  }))
}));

describe('BackgroundNotebooks', () => {
  let connections: number;
  let shutdown: jest.Mock;
  let notebooks: BackgroundNotebooks;

  beforeEach(() => {
    connections = 1;
    shutdown = jest.fn(async () => undefined);
    const panel = new FakePanel().panel;
    const kernel = { id: 'k1' };
    const fake = {
      context: { ...panel.context, dispose: () => undefined },
      sessionContext: { session: { kernel }, shutdown },
      dispose: () => undefined
    };
    jest
      .spyOn(BackgroundNotebooks.prototype as any, '_load')
      .mockResolvedValue(fake);
    notebooks = new BackgroundNotebooks({
      manager: {
        kernels: {
          refreshRunning: async () => undefined,
          running: () => [{ id: 'k1', connections }].values()
        }
      },
      limit: () => 1,
      isInTab: () => false
    } as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const useAndClose = async (): Promise<void> => {
    await notebooks.use('a.ipynb', async () => undefined);
    await notebooks.close('a.ipynb');
  };

  it('shut down the kernel of a notebook that they close', async () => {
    await useAndClose();
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  describe('after the person stops the question', () => {
    let end: () => void;

    /** The first notebook uses the only kernel, and the second one waits. */
    beforeEach(() => {
      const first = new Promise<void>(resolve => {
        end = resolve;
      });
      void notebooks.use('a.ipynb', () => first);
    });

    it.each([
      ['use a kernel', 'a.ipynb'],
      ['wait for one', 'b.ipynb']
    ])('are busy while they %s', (_, path) => {
      notebooks.use('b.ipynb', async () => undefined).catch(() => undefined);
      expect(notebooks.isBusy(path)).toBe(true);
    });

    it('are not busy without any work', () => {
      expect(notebooks.isBusy('c.ipynb')).toBe(false);
    });

    it('refuse the work that waits for a kernel', async () => {
      const run = jest.fn();
      const waits = notebooks.use('b.ipynb', run);
      void notebooks.stop('b.ipynb', 'Stopped.', () => undefined);
      await expect(waits).rejects.toThrow('Stopped.');
      expect(run).not.toHaveBeenCalled();
    });

    it('shut the kernel down once its code has ended', async () => {
      await notebooks.stop('a.ipynb', 'Stopped.', () => end());
      expect(shutdown).toHaveBeenCalledTimes(1);
    });
  });

  it('leave a kernel that another page uses', async () => {
    connections = 2;
    await useAndClose();
    expect(shutdown).not.toHaveBeenCalled();
  });
});

it('BackgroundNotebooks read a notebook from the same place as a tab', async () => {
  const notebooks = new BackgroundNotebooks({
    registry: {
      getModelFactory: () => undefined,
      getWidgetFactory: () => ({ contentProviderId: 'rtc' })
    },
    limit: () => 1
  } as any);
  await notebooks.use('a.ipynb', async () => undefined);
  expect(Context).toHaveBeenCalledWith(
    expect.objectContaining({ contentProviderId: 'rtc' })
  );
});

it('A notebook that JupyterLab cannot read tells that its agent cannot go on', async () => {
  const context = {
    ready: new Promise(() => undefined),
    initialize: () => Promise.reject(new Error('Not JSON')),
    dispose: () => undefined
  };
  jest.mocked(Context).mockReturnValueOnce(context as any);
  const notebooks = new BackgroundNotebooks({
    registry: {
      getModelFactory: () => undefined,
      getWidgetFactory: () => undefined
    },
    limit: () => 1
  } as any);
  const used = notebooks.use('a.ipynb', async () => undefined);
  await expect(used).rejects.toThrow(StuckError);
});
