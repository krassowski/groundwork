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
  let prompts: { send: jest.Mock; addAtEnd: jest.Mock; startFrom: jest.Mock };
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
    prompts = {
      send: jest.fn(),
      addAtEnd: jest.fn(async () => 'new'),
      startFrom: jest.fn()
    };
    files = [];
    const contents = {
      localPath: (path: string) => path,
      get: async (_: string, options?: object) => ({
        content: contentFor(
          options,
          files.map(name => ({ name }))
        )
      }),
      save: async () => undefined
    };
    const selected = { name: 'visits.xlsx', path: 'visits.xlsx' };
    const browser = { selectedItems: () => [selected].values() };
    addEntryPoints({
      app: {
        commands,
        serviceManager: { contents },
        shell: { activateById: () => undefined }
      } as any,
      tracker: { currentWidget: panel } as any,
      load: async () => prompts as any,
      isAvailable: () => true,
      openNotebook: async () => panel.panel,
      runCell: () => undefined,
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

  it('adds the code that reads the file to an existing notebook', async () => {
    files = ['visits.ipynb'];
    await commands.execute(AskCommands.askFile);
    expect(prompts.startFrom).toHaveBeenCalledWith(panel, 'new', 'visits.xlsx');
  });

  it('does not read the file twice in a new notebook', async () => {
    await commands.execute(AskCommands.askFile);
    expect(prompts.startFrom).not.toHaveBeenCalled();
  });
});
