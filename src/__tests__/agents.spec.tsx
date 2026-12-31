import './silenceYjsWarning';

import { YNotebook } from '@jupyter/ydoc';
import { nullTranslator } from '@jupyterlab/translation';
import { Signal } from '@lumino/signaling';
import { Widget } from '@lumino/widgets';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import type { IAgentRow } from '../agents';
import { agentRows, duration, questionsOf } from '../agents';
import type { IAgentsPanelOptions } from '../agentsPanel';
import { AgentsList, AgentsPanel } from '../agentsPanel';
import type { SentState } from '../chat';
import type { IActivity } from '../format';
import { haltTasks, writeLevels, writeTask, writeSplit } from '../tasks';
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
  onShowOverTime: () => undefined,
  onShowAnswer: () => undefined,
  onUseOption: async () => undefined,
  onWriteSummary: async () => undefined,
  trans: nullTranslator.load('whybook_groundwork')
};

describe('agentRows', () => {
  let notebook: YNotebook;
  let chat: SentState | null;
  let last: IActivity;

  const rows = (): IAgentRow[] =>
    agentRows([{ path: 'a.ipynb', notebook }], {
      chats: { state: () => chat },
      activity: () => last
    });

  beforeEach(() => {
    notebook = new YNotebook();
    chat = null;
    last = { what: 'wrote', at: Date.now() };
  });

  it('has critical findings before those that need a look', () => {
    const tasks = ['Chile', 'Peru', 'Iran'];
    const request = {
      question: 'Which?',
      instructions: '',
      tasks,
      folder: 'b'
    };
    const { id } = writeSplit(notebook, request, 'b');
    tasks.forEach(name =>
      writeTask(notebook, id, name, { state: 'done', finding: 'x', look: true })
    );
    const levels = { Chile: 'note', Peru: 'look', Iran: 'critical' } as const;
    writeLevels(notebook, id, levels, 'a');
    expect(rows().map(row => [row.title, row.state])).toEqual([
      ['Iran', 'critical'],
      ['Peru', 'look'],
      ['Chile', 'done']
    ]);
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

  it('has a silent agent among those that are stuck', () => {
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
    last = { what: 'wrote', at: Date.parse(started) };
    expect(rows()[0].state).toBe('stuck');
  });

  it('has the time of a stopped agent', () => {
    const [started, stopped] = ['2020-01-01T00:00:00Z', '2020-01-01T00:01:00Z'];
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      folder: 'b'
    };
    const { id } = writeSplit(notebook, request, 'b');
    writeTask(notebook, id, 'Peru', { state: 'stopped', started, stopped });
    const [{ state, ended }] = rows();
    expect([state, ended]).toEqual(['stopped', Date.parse(stopped)]);
  });

  it('has an agent that stopped with all others among those that are stopped', () => {
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      folder: 'b'
    };
    const { id } = writeSplit(notebook, request, 'b');
    writeTask(notebook, id, 'Peru', { state: 'working' });
    haltTasks(notebook, id);
    expect(rows().map(row => [row.title, row.state])).toEqual([
      ['Peru', 'stopped'],
      ['Chile', 'waiting']
    ]);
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

  it('has a question with an agent at work before one that is done', () => {
    const tasks = ['Chile', 'Peru'];
    const [done, atWork] = ['Which?', 'Why?'].map(question => {
      const request = { question, instructions: '', tasks, folder: 'b' };
      return writeSplit(notebook, request, 'b').id;
    });
    tasks.forEach(task =>
      writeTask(notebook, done, task, { state: 'done', finding: 'x' })
    );
    writeTask(notebook, atWork, 'Chile', { state: 'working' });
    const questions = questionsOf(rows());
    expect(questions.map(([{ id }]) => id)).toEqual([atWork, done]);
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

  it('shows the agents again after the person looked at the answers', async () => {
    const panel = new AgentsPanel(options);
    await act(async () => {
      Widget.attach(panel, document.body);
      await panel.renderPromise;
    });
    const [agents, answers] = panel.node.querySelectorAll('button');
    await act(async () => answers.click());
    await act(async () => panel.showAgents());
    expect(agents.getAttribute('aria-selected')).toBe('true');
    act(() => panel.dispose());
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

  it('has the reason of several stuck tasks once', () => {
    const rows = ['Iran', 'Chile'].map(title => ({
      ...row(title, 'stuck'),
      why: 'No kernel.'
    }));
    const [section] = draw({ rows: () => rows }).querySelectorAll('section');
    const reasons = [...section.querySelectorAll('p')];
    expect(reasons.map(each => each.textContent)).toEqual(['No kernel.']);
  });

  describe('with the tasks of questions', () => {
    const task = (
      title: string,
      state: IAgentRow['state'],
      more: Partial<IAgentRow> = {}
    ): IAgentRow => ({
      ...row(title, state),
      task: title,
      question: 'Which?',
      ...more
    });

    const links = (rows: IAgentRow[]): HTMLElement[] => [
      ...draw({ rows: () => rows }).querySelectorAll<HTMLElement>(
        '.groundwork-progress'
      )
    ];

    it('has a row for each question', () => {
      const rows = [
        task('Iran', 'working'),
        task('Chile', 'working'),
        task('Peru', 'working', { id: 'q2' })
      ];
      expect(links(rows)).toHaveLength(2);
    });

    it('has a row for the question in a copy of its notebook', () => {
      const copy = task('Iran', 'working', { notebook: 'work/b.ipynb' });
      const names = links([task('Iran', 'working'), copy]).map(
        link =>
          link.querySelector('.groundwork-progress-about > *')!.textContent
      );
      expect(names).toEqual(['a.ipynb', 'b.ipynb']);
    });

    it('has the question and the path of its notebook in the tooltip', () => {
      const rows = [task('Iran', 'working', { notebook: 'work/a.ipynb' })];
      expect(links(rows)[0].title).toBe(
        'Show the agents for "Which?" in work/a.ipynb over time'
      );
    });

    it('has no row for a question that the agent of the chat works on', () => {
      expect(links([row('How long?', 'working')])).toEqual([]);
    });

    it('counts the findings that need a look among those that are done', () => {
      const rows = [
        task('Iran', 'working'),
        task('Peru', 'look'),
        task('Chile', 'critical')
      ];
      expect(links(rows)[0].textContent).toContain('2 of 3 done');
    });

    it('tells how many agents of a question are stuck', () => {
      const rows = [task('Iran', 'stuck'), task('Chile', 'working')];
      expect(links(rows)[0].textContent).toContain('1 stuck');
    });

    it('does not name stuck agents when none is stuck', () => {
      const [{ textContent }] = links([task('Iran', 'working')]);
      expect(textContent).not.toContain('stuck');
    });

    it('has a part of the bar for each state, as wide as its tasks', () => {
      const rows = [
        task('Iran', 'stuck'),
        task('Chile', 'working'),
        task('Peru', 'working'),
        task('Spain', 'stopped'),
        task('Italy', 'done')
      ];
      const parts = links(rows)[0].querySelectorAll<HTMLElement>(
        '.groundwork-progress-bar > *'
      );
      expect(
        [...parts].map(({ dataset, style }) => [dataset.state, style.flexGrow])
      ).toEqual([
        ['done', '1'],
        ['working', '2'],
        ['stuck', '1'],
        ['stopped', '1']
      ]);
    });

    it('shows the hidden characters of a question', () => {
      const hidden = String.fromCodePoint(0x202e);
      const rows = [task('Iran', 'working', { question: `Which${hidden}?` })];
      expect(links(rows)[0].textContent).toContain('202e');
    });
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
