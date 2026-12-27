import './silenceYjsWarning';

import { YNotebook } from '@jupyter/ydoc';
import { nullTranslator } from '@jupyterlab/translation';
import { Signal } from '@lumino/signaling';
import { Widget } from '@lumino/widgets';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import type { IAgentRow } from '../agents';
import { agentRows, duration } from '../agents';
import type { IAgentsPanelOptions } from '../agentsPanel';
import { AgentsList, AgentsPanel } from '../agentsPanel';
import type { SentState } from '../chat';
import { writeTask, writeSplit } from '../tasks';
import { insertPrompt, markSent } from '../prompt';
import { suggest } from '../suggest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const options: IAgentsPanelOptions = {
  isChatMissing: () => false,
  rows: () => [],
  changed: new Signal<object, void>({}),
  loadAnswers: async () => [],
  onShow: () => undefined,
  onOpen: () => undefined,
  onShowAnswer: () => undefined,
  onUseOption: async () => undefined,
  onWriteSummary: async () => undefined,
  trans: nullTranslator.load('whybook_groundwork')
};

describe('agentRows', () => {
  let notebook: YNotebook;
  let chat: SentState | null;

  const rows = (): IAgentRow[] =>
    agentRows([{ path: 'a.ipynb', notebook }], {
      chats: { state: () => chat },
      activity: () => undefined
    });

  beforeEach(() => {
    notebook = new YNotebook();
    chat = null;
  });

  it('has the tasks that need the person before those that are done', () => {
    const tasks = ['Chile', 'Peru', 'Iran'];
    const request = {
      question: 'Which?',
      instructions: '',
      tasks,
      folder: 'b'
    };
    const { id } = writeSplit(notebook, request, 'b');
    writeTask(notebook, id, 'Chile', { state: 'done', finding: 'x' });
    writeTask(notebook, id, 'Iran', { state: 'working', agent: 'Codex' });
    writeTask(notebook, id, 'Peru', {
      state: 'done',
      finding: 'x',
      look: true
    });
    expect(rows().map(row => [row.title, row.state])).toEqual([
      ['Iran', 'working'],
      ['Peru', 'look'],
      ['Chile', 'done']
    ]);
  });

  it('separates a silent agent from those that work', () => {
    const tasks = ['Chile', 'Peru'];
    const request = {
      question: 'Which?',
      instructions: '',
      tasks,
      folder: 'b'
    };
    const { id } = writeSplit(notebook, request, 'b');
    const started = '2020-01-01T00:00:00Z';
    writeTask(notebook, id, 'Chile', { state: 'working', started });
    expect(rows()[0].state).toBe('silent');
  });

  it('has no notebook for a task whose cells are below the question', () => {
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      where: 'cells' as const,
      folder: 'b'
    };
    writeSplit(notebook, request, 'b');
    expect(rows().map(row => row.hasNotebook)).toEqual([false, false]);
  });

  it('has a question that the agent in the chat works on', () => {
    const id = insertPrompt(notebook, 0, {}, 'How long?');
    markSent(notebook, id, 'Claude');
    chat = { kind: 'working' };
    expect(rows()).toMatchObject([
      { title: 'How long?', state: 'working', agent: 'Claude' }
    ]);
  });

  it('has a change of a cell that waits for the person', () => {
    notebook.insertCell(0, { cell_type: 'code', source: 'mean(x)' });
    const change = { by: 'Codex', why: 'Outliers', code: 'median(x)' };
    suggest(notebook, notebook.cells[0].id, change);
    expect(rows()).toMatchObject([{ title: 'Outliers', state: 'asks' }]);
  });

  it('leaves out a question that nobody works on', () => {
    markSent(notebook, insertPrompt(notebook, 0, {}, 'How long?'), 'Claude');
    expect(rows()).toEqual([]);
  });
});

describe('duration', () => {
  it.each([
    [4_200, '4 s'],
    [89_000, '89 s'],
    [150_000, '3 min']
  ])('writes %i ms as %s', (milliseconds, text) => {
    expect(duration(milliseconds)).toBe(text);
  });
});

describe('AgentsPanel', () => {
  const wait = (milliseconds: number): Promise<void> =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(milliseconds);
    });

  it('reads the answers again when one changes while it reads them', async () => {
    jest.useFakeTimers();
    const changed = new Signal<object, void>({});
    const ends: (() => void)[] = [];
    const panel = new AgentsPanel({
      ...options,
      changed,
      loadAnswers: () => new Promise(resolve => ends.push(() => resolve([])))
    });
    await act(async () => {
      Widget.attach(panel, document.body);
      await jest.advanceTimersByTimeAsync(100);
    });
    const [, answers] = panel.node.querySelectorAll('button');
    await act(async () => answers.click());
    changed.emit();
    await wait(1000);
    changed.emit();
    ends.forEach(end => end());
    await wait(1000);
    act(() => panel.dispose());
    jest.useRealTimers();
    expect(ends).toHaveLength(3);
  });
});

describe('AgentsList', () => {
  const row = (title: string, state: IAgentRow['state']): IAgentRow => ({
    key: title,
    title,
    state,
    notebook: 'a.ipynb',
    id: 'q'
  });

  const draw = (props: Partial<IAgentsPanelOptions>): HTMLElement => {
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(<AgentsList {...options} {...props} />));
    const drawn = host.cloneNode(true) as HTMLElement;
    act(() => root.unmount());
    return drawn;
  };

  it('hides the agents that are done at first', () => {
    const rows = [row('Iran', 'working'), row('Chile', 'done')];
    const drawn = draw({ rows: () => rows });
    const names = [...drawn.querySelectorAll('.groundwork-agent-name')];
    expect(names.map(each => each.textContent)).toEqual(['Iran']);
  });

  it.each([true, false])(
    'names the package of Jupyter AI only when it is missing (%s)',
    isMissing => {
      const { textContent } = draw({ isChatMissing: () => isMissing });
      const command = 'pip install "whybook-groundwork[chat]"';
      expect(textContent!.includes(command)).toBe(isMissing);
    }
  );
});
