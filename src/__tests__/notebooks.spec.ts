import './silenceYjsWarning';

import { Notebooks } from '../notebooks';
import { FakePanel } from './fakes';

describe('Notebooks', () => {
  const shown = new FakePanel(null, 'shown.ipynb');
  const closed = new FakePanel(null, 'closed.ipynb');
  let current: { path: string | null };
  let openOrReveal: jest.Mock;
  let background: { use: jest.Mock };
  let readFile: jest.Mock;

  const create = (hasTabs = true): Notebooks =>
    new Notebooks({
      tracker: {
        find: accept => (accept(shown.panel) ? shown.panel : undefined)
      },
      documents: { openOrReveal },
      current,
      hasTabs,
      readFile,
      background: async () => background
    });
  const pathOf = (panel: any): string => panel.context.localPath;

  beforeEach(() => {
    current = { path: null };
    shown.ready = Promise.resolve();
    openOrReveal = jest.fn(() => closed.panel);
    readFile = jest.fn(async () => closed.notebook);
    background = { use: jest.fn((_, run) => run(closed.panel)) };
  });

  it('opens a notebook that no tab shows', async () => {
    const panel = await create().openOrCurrent('closed.ipynb');
    expect([pathOf(panel), openOrReveal.mock.calls.length]).toEqual([
      'closed.ipynb',
      1
    ]);
  });

  it('reads a closed notebook without a tab', async () => {
    const { notebook } = await create().read('closed.ipynb');
    expect([notebook, openOrReveal.mock.calls]).toEqual([closed.notebook, []]);
  });

  it('reads an open notebook as it is now', async () => {
    const { notebook } = await create().read('shown.ipynb');
    expect([notebook, readFile.mock.calls]).toEqual([shown.notebook, []]);
  });

  it('reads an open notebook once JupyterLab has loaded it', async () => {
    let load = (): void => undefined;
    shown.ready = new Promise(resolve => {
      load = resolve;
    });
    const reading = create().read('shown.ipynb');
    const soon = new Promise(resolve => setTimeout(resolve, 0));
    expect(await Promise.race([reading, soon])).toBeUndefined();
    load();
    expect((await reading).notebook).toBe(shown.notebook);
  });

  it('takes the notebook that the person looks at without a name', async () => {
    current.path = 'shown.ipynb';
    expect(pathOf(await create().openOrCurrent(undefined))).toBe('shown.ipynb');
  });

  it('tells the agent that no notebook is open', async () => {
    await expect(create().openOrCurrent(undefined)).rejects.toThrow(
      'No notebook'
    );
  });

  describe('in Jupyter Notebook', () => {
    it('uses the notebook of the page', async () => {
      const path = await create(false).use('shown.ipynb', pathOf);
      expect([path, background.use.mock.calls.length]).toEqual([
        'shown.ipynb',
        0
      ]);
    });

    it('uses a notebook that no page shows without opening a page', async () => {
      const path = await create(false).use('closed.ipynb', pathOf);
      expect([path, openOrReveal.mock.calls.length]).toEqual([
        'closed.ipynb',
        0
      ]);
    });

    it('tells the agent when a page has to show the notebook', async () => {
      await expect(create(false).openOrCurrent('closed.ipynb')).rejects.toThrow(
        'No page shows closed.ipynb'
      );
    });
  });
});
