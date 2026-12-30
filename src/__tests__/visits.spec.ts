import './silenceYjsWarning';

import { Signal } from '@lumino/signaling';

import { showQuestion } from '../follow';
import type { IVisit } from '../visits';
import { Visits } from '../visits';
import { FakePanel } from './fakes';

jest.mock('../follow', () => ({ showQuestion: jest.fn() }));

describe('Visits', () => {
  let panel: any;
  let prompts: Record<'addAtEnd' | 'startFrom' | 'keepMessage', jest.Mock>;
  let openOrReveal: jest.Mock;
  let runCell: jest.Mock;

  /** Each page has its own objects, and all share the storage of the browser. */
  const openPage = (hasTabs: boolean): [Visits, () => Promise<void>] => {
    const widgetAdded = new Signal<any, any>({});
    const visits = new Visits({
      tracker: { widgetAdded },
      documents: { openOrReveal },
      notebooks: { isElsewhere: () => !hasTabs, open: async () => panel },
      hasTabs,
      baseUrl: 'http://localhost/',
      activate: jest.fn(),
      loadPrompts: async () => prompts,
      runCell
    });
    const showNotebook = async (): Promise<void> => {
      widgetAdded.emit(panel);
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    return [visits, showNotebook];
  };

  beforeEach(() => {
    localStorage.clear();
    jest.mocked(showQuestion).mockClear();
    panel = new FakePanel(null, 'visits.ipynb').panel;
    panel.isAttached = true;
    prompts = {
      addAtEnd: jest.fn(async () => 'new'),
      startFrom: jest.fn(),
      keepMessage: jest.fn()
    };
    openOrReveal = jest.fn();
    runCell = jest.fn();
  });

  afterEach(() => jest.restoreAllMocks());

  it('shows the answer in JupyterLab', async () => {
    const [visits] = openPage(true);
    await visits.visit('visits.ipynb', { answer: 'a1' });
    expect(showQuestion).toHaveBeenCalledWith(panel, 'a1');
  });

  it('runs the cell that reads the file in a new notebook', async () => {
    const [visits] = openPage(true);
    await visits.visit('visits.ipynb', {
      ask: { file: 'a.csv', isRead: true }
    });
    expect([runCell.mock.calls, prompts.startFrom.mock.calls]).toEqual([
      [[panel, 0]],
      []
    ]);
  });

  it('adds the code that reads the file to an existing notebook', async () => {
    const [visits] = openPage(true);
    await visits.visit('visits.ipynb', { ask: { file: 'a.csv' } });
    expect(prompts.startFrom).toHaveBeenCalledWith(panel, 'new', 'a.csv');
  });

  describe('in Jupyter Notebook', () => {
    const leave = async (visit: IVisit): Promise<void> => {
      const [visits] = openPage(false);
      await visits.visit('visits.ipynb', visit);
    };

    it('opens another page', async () => {
      await leave({ answer: 'a1' });
      expect(openOrReveal).toHaveBeenCalledWith('visits.ipynb', 'Notebook');
    });

    it('shows the answer in the new page', async () => {
      await leave({ answer: 'a1' });
      const [, showNotebook] = openPage(false);
      await showNotebook();
      expect(showQuestion).toHaveBeenCalledWith(panel, 'a1');
    });

    it('does not show the answer in the page that the person leaves', async () => {
      const [visits, showNotebook] = openPage(false);
      panel.isAttached = false;
      openOrReveal.mockImplementation(showNotebook);
      await visits.visit('visits.ipynb', { answer: 'a1' });
      await showNotebook();
      expect(showQuestion).not.toHaveBeenCalled();
    });

    it('does nothing after a reload of the new page', async () => {
      await leave({ answer: 'a1' });
      const [, showNotebook] = openPage(false);
      await showNotebook();
      const [, showAgain] = openPage(false);
      await showAgain();
      expect(showQuestion).toHaveBeenCalledTimes(1);
    });

    it('does nothing when the person opens the notebook much later', async () => {
      await leave({ ask: {} });
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_000);
      const [, showNotebook] = openPage(false);
      await showNotebook();
      expect(prompts.addAtEnd).not.toHaveBeenCalled();
    });

    it('opens the page when the browser does not store data', async () => {
      jest.spyOn(console, 'warn').mockImplementation();
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('The storage is off.');
      });
      await leave({ answer: 'a1' });
      expect(openOrReveal).toHaveBeenCalled();
    });
  });
});
