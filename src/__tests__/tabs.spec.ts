import './silenceYjsWarning';

import { ServerConnection } from '@jupyterlab/services';
import { Signal } from '@lumino/signaling';

import { TabReporter } from '../tabs';
import { haltTasks, stopTask, writeSplit, writeTask } from '../tasks';
import { FakePanel } from './fakes';

describe('TabReporter', () => {
  let fake: FakePanel;
  let id: string;
  let reporter: TabReporter;
  let sent: any[];

  beforeEach(() => {
    sent = [];
    jest
      .spyOn(ServerConnection, 'makeRequest')
      .mockImplementation(async (_url, { body }) => {
        sent.push(JSON.parse(body as string));
        return { ok: true } as Response;
      });
    fake = new FakePanel(null, 'data/main.ipynb');
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      folder: 'checks'
    };
    ({ id } = writeSplit(fake.notebook, request, 'checks'));
    const app: any = {
      commands: { hasCommand: () => true, execute: async () => 'tab-1' },
      serviceManager: { serverSettings: { baseUrl: 'http://localhost/' } }
    };
    const tracker: any = {
      currentChanged: new Signal({}),
      widgetAdded: new Signal({}),
      forEach: (visit: (panel: unknown) => void) => visit(fake.panel)
    };
    const current: any = { changed: new Signal({}), path: 'data/main.ipynb' };
    reporter = new TabReporter(app, tracker, current);
  });

  afterEach(() => {
    reporter.dispose();
    jest.restoreAllMocks();
  });

  const reported = async (): Promise<any> => {
    const { length } = sent;
    reporter.report();
    while (sent.length === length) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    return sent[sent.length - 1];
  };

  it('gives the folder of each question', async () => {
    expect(await reported()).toMatchObject({
      split: { [id]: 'data/checks' },
      stopped: []
    });
  });

  it('gives the questions that the person stopped', async () => {
    haltTasks(fake.notebook, id);
    expect((await reported()).stopped).toEqual([id]);
  });

  it('gives a task that the person stopped, and not its question', async () => {
    writeTask(fake.notebook, id, 'Peru', { state: 'working' });
    stopTask(fake.notebook, id, 'Peru');
    expect((await reported()).stopped).toEqual([
      `${id}/Peru`,
      'data/checks/peru.ipynb'
    ]);
  });
});
