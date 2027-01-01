import './silenceYjsWarning';

import { NotebookActions } from '@jupyterlab/notebook';
import { nullTranslator } from '@jupyterlab/translation';
import { CommandRegistry } from '@lumino/commands';

import { addEntryPoints, AskCommands } from '../entry';
import { insertPrompt } from '../prompt';
import { contentFor, FakePanel } from './fakes';

describe('addEntryPoints', () => {
  let panel: FakePanel;
  let commands: CommandRegistry;
  let prompts: { add: jest.Mock; send: jest.Mock };
  /** What the person right-clicks. */
  let target: HTMLElement | undefined;
  let visit: jest.Mock;
  let save: jest.Mock;
  let files: string[];
  let id: string;

  const addRunCommand = (command: string): void => {
    commands.addCommand(command, {
      execute: () => {
        const notebook = panel.content;
        const [cell] = notebook.widgets;
        const run = { notebook, cell, success: true };
        (NotebookActions.executed as any).emit(run);
      }
    });
  };

  beforeEach(() => {
    panel = new FakePanel();
    id = insertPrompt(panel.notebook, 0, {}, 'How long?');
    commands = new CommandRegistry();
    prompts = { add: jest.fn(), send: jest.fn() };
    target = undefined;
    visit = jest.fn();
    save = jest.fn();
    files = [];
    const contents = {
      localPath: (path: string) => path,
      get: async (_: string, options?: object) => ({
        content: contentFor(
          options,
          files.map(name => ({ name }))
        )
      }),
      newUntitled: async () => ({ path: 'Untitled.ipynb' }),
      save
    };
    const python = { name: 'python3', display_name: 'Python 3' };
    const kernelspecs = {
      ready: Promise.resolve(),
      specs: {
        default: 'python3',
        kernelspecs: { python3: { ...python, language: 'python' } }
      }
    };
    const selected = { name: 'visits.xlsx', path: 'visits.xlsx' };
    const browser = { selectedItems: () => [selected].values() };
    addEntryPoints({
      app: {
        commands,
        contextMenuHitTest: (isIt: (node: HTMLElement) => boolean) =>
          target && isIt(target) ? target : undefined,
        serviceManager: { contents, kernelspecs },
        shell: { activateById: () => undefined }
      } as any,
      tracker: {
        currentWidget: panel,
        get activeCell() {
          return panel.content.activeCell;
        }
      } as any,
      load: async () => prompts as any,
      isAvailable: () => true,
      visit,
      shownMessage: () => null,
      showsTile: () => false,
      launcher: null,
      browser: { tracker: { currentWidget: browser } } as any,
      palette: null,
      trans: nullTranslator.load('whybook_groundwork')
    });
  });

  it('sends a question that the person runs', async () => {
    addRunCommand('notebook:run-cell-and-select-next');
    await commands.execute('notebook:run-cell-and-select-next');
    await Promise.resolve();
    expect(prompts.send).toHaveBeenCalledWith(panel, id);
  });

  it('does not send a question that runs with all cells', async () => {
    addRunCommand('notebook:run-all-cells');
    addRunCommand('notebook:run-cell');
    await commands.execute('notebook:run-all-cells');
    panel.notebook.deleteCell(0);
    panel.notebook.addCell({ cell_type: 'code', source: '1' });
    await commands.execute('notebook:run-cell');
    await Promise.resolve();
    expect(prompts.send).not.toHaveBeenCalled();
  });

  describe('for a cell', () => {
    beforeEach(() => {
      panel.notebook.addCell({ cell_type: 'code', source: '1' });
      panel.activeCellIndex = 0;
      target = document.createElement('div');
      target.className = 'jp-Cell';
      Object.assign(panel.content.widgets[1], { node: target });
    });

    it.each([
      ['the active cell from the toolbar', {}, 0],
      ['the cell that the person right-clicks', { clicked: true }, 1]
    ])('asks about %s', async (_, args, index) => {
      await commands.execute(AskCommands.askCell, args);
      const cell = panel.notebook.cells[index].id;
      expect(prompts.add).toHaveBeenCalledWith(panel, { cell });
    });
  });

  it('asks about the file in an existing notebook', async () => {
    files = ['visits.ipynb'];
    await commands.execute(AskCommands.askFile);
    expect([visit.mock.calls, save.mock.calls]).toEqual([
      [['visits.ipynb', { ask: { file: 'visits.xlsx', isRead: false } }]],
      []
    ]);
  });

  it('tells that the first cell of a new notebook reads the file', async () => {
    await commands.execute(AskCommands.askFile);
    expect(visit).toHaveBeenCalledWith('visits.ipynb', {
      ask: { file: 'visits.xlsx', isRead: true }
    });
  });

  it.each([
    [AskCommands.askFile, 'visits.ipynb'],
    [AskCommands.askNew, 'Untitled.ipynb']
  ])('gives a new notebook the default kernel: %s', async (command, path) => {
    await commands.execute(command);
    const { metadata } = save.mock.lastCall[1].content;
    expect([save.mock.lastCall[0], metadata.kernelspec.name]).toEqual([
      path,
      'python3'
    ]);
  });
});
