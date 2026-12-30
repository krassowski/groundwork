import './silenceYjsWarning';

import { nullTranslator } from '@jupyterlab/translation';
import { CommandRegistry } from '@lumino/commands';
import { Signal } from '@lumino/signaling';
import { Widget } from '@lumino/widgets';

import schema from '../../schema/plugin.json';
import { addSidePanel } from '../sidePanel';
import { writeSplit, writeTask } from '../tasks';
import { FakePanel } from './fakes';

const SHOW = 'groundwork:show-agents';
const SHOW_PANEL = 'groundwork:show-panel';

describe('the side bar', () => {
  let commands: CommandRegistry;
  let shell: { add: jest.Mock; activateById: jest.Mock };
  let isShown: boolean;
  let update: () => void;
  let id: string;
  let fake: FakePanel;
  const showMessages = jest.fn();

  /** Lets the page load the panel and draw it. */
  const settle = (): Promise<void> =>
    new Promise(resolve => setTimeout(resolve, 20));
  const panels = (): Widget[] => shell.add.mock.calls.map(([panel]) => panel);

  beforeEach(async () => {
    showMessages.mockClear();
    commands = new CommandRegistry();
    shell = { add: jest.fn(), activateById: jest.fn() };
    isShown = true;
    fake = new FakePanel(null, 'work/a.ipynb');
    const split = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      folder: 'b'
    };
    ({ id } = writeSplit(fake.notebook, split, 'b'));
    writeTask(fake.notebook, id, 'Chile', { state: 'working' });
    update = addSidePanel({
      app: { commands, shell, serviceManager: {} } as any,
      tracker: {
        currentWidget: fake.panel,
        currentChanged: new Signal<object, void>({}),
        widgetAdded: new Signal<object, void>({}),
        forEach: (each: (panel: unknown) => void) => each(fake.panel)
      } as any,
      chats: {
        changed: new Signal<object, void>({}),
        state: () => null
      } as any,
      load: async () =>
        ({
          coordinator: {
            activity: () => undefined,
            activityChanged: new Signal<object, void>({})
          }
        }) as any,
      openNotebook: async () => fake.panel,
      changeAnswer: async () => undefined,
      showAnswer: async () => undefined,
      openTask: () => undefined,
      showTask: () => undefined,
      showMessages,
      isShown: () => isShown,
      openText: () => undefined,
      palette: null,
      trans: nullTranslator.load('whybook_groundwork')
    });
    update();
    await settle();
  });

  afterEach(() => panels().forEach(panel => panel.dispose()));

  it('opens with the list of the agents', async () => {
    await commands.execute(SHOW);
    expect(shell.activateById).toHaveBeenCalledWith(panels()[0].id);
  });

  it('opens from the View menu', async () => {
    const [{ items }] = schema['jupyter.lab.menus'].main;
    await commands.execute(items[0].command);
    expect(shell.activateById).toHaveBeenCalledWith(panels()[0].id);
  });

  it('is not in the View menu when the person turned it off', () => {
    isShown = false;
    update();
    expect(commands.isVisible(SHOW_PANEL)).toBe(false);
  });

  it('has no command for the list when the person turned it off', () => {
    isShown = false;
    update();
    expect(commands.isVisible(SHOW)).toBe(false);
  });

  it('shows the agents of a question over time', async () => {
    const [panel] = panels();
    Widget.attach(panel, document.body);
    await settle();
    panel.node.querySelector<HTMLElement>('.groundwork-progress')!.click();
    await settle();
    expect(showMessages).toHaveBeenCalledWith(fake.panel, id);
  });
});
