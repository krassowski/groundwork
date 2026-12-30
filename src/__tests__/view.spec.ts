import './silenceYjsWarning';

import {
  CodeMirrorEditorFactory,
  EditorLanguageRegistry
} from '@jupyterlab/codemirror';
import type { IOutput } from '@jupyterlab/nbformat';
import type { NotebookPanel } from '@jupyterlab/notebook';
import { NotebookActions } from '@jupyterlab/notebook';
import { nullTranslator } from '@jupyterlab/translation';
import { Signal } from '@lumino/signaling';
import { act } from 'react';

import { Answers } from '../answers';
import { AutoStart } from '../autoStart';
import type { IAnswer } from '../cells';
import { addDispute, findAnswer, readAnswers, writeUndecided } from '../cells';
import type { ITaskState } from '../format';
import type { IWantedTask } from '../questionView';
import type { ITask } from '../tasks';
import {
  taskNamed,
  workLimitsOf,
  writeMessage,
  writeSplit,
  writeTask
} from '../tasks';
import { suggest } from '../suggest';
import type { HeadingMark } from '../tableOfContents';
import { shownTask } from '../taskCells';
import { NotebookView } from '../view';
import {
  changeElsewhere,
  failure,
  FakeExecutor,
  FakePanel,
  printed,
  unknownName
} from './fakes';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The part of a Markdown cell that the view uses, rendered as in JupyterLab.
 */
class FakeMarkdownCell {
  constructor(public shared: any) {
    this.draw();
  }

  node = document.createElement('div');
  isDisposed = false;
  ready = Promise.resolve();

  stateChanged = new Signal<any, any>(this);

  get id(): string {
    return this.shared.id;
  }

  get model(): object {
    const { shared, stateChanged } = this;
    const mimeType = 'text/x-python';
    return { id: shared.id, mimeType, sharedModel: shared, stateChanged };
  }

  addClass(name: string): void {
    this.node.classList.add(name);
  }

  hasClass(name: string): boolean {
    return this.node.classList.contains(name);
  }

  removeClass(name: string): void {
    this.node.classList.remove(name);
  }

  toggleClass(name: string, force: boolean): void {
    this.node.classList.toggle(name, force);
  }

  setHidden(): void {
    // No test hides a cell.
  }

  draw(): void {
    const items = (this.shared.getSource() as string)
      .split('\n')
      .filter(line => line.startsWith('- '))
      .map(line => {
        const [words, before] = line
          .slice(2)
          .split(' *Changed from: ')
          .map(text => text.replace(/\\/g, ''));
        return before
          ? `${words} <em>Changed from: ${before.slice(0, -1)}</em>`
          : words;
      });
    const lines = (this.shared.getSource() as string).split('\n');
    const quotes = lines
      .filter(line => line.startsWith('> '))
      .map(line => `<blockquote><p>${line.slice(2)}</p></blockquote>`);
    const links = lines
      .filter(line => line.startsWith('Builds on: '))
      .map(line => `<p>${line.replace(/\[(.*?)\]\(.*\)/, '<a>$1</a>')}</p>`);
    const output = document.createElement('div');
    output.className = 'jp-MarkdownOutput';
    output.innerHTML =
      '<h3>How long?</h3>' +
      `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>` +
      links.join('') +
      quotes.join('');
    this.node.replaceChildren(output);
  }
}

describe('NotebookView', () => {
  const panel = new FakePanel();
  // The view then waits for the shortest time for another page.
  panel.notebook.ydoc.clientID = 2000;
  let answers: Answers;
  let cell: FakeMarkdownCell;
  let shownCode: FakeMarkdownCell;
  let view: NotebookView;
  let viewed: NotebookPanel;
  let id: string;
  let marked: Map<string, HeadingMark>;
  let ran: number[];
  let shownTasks: object[];
  let stoppedTasks: string[];
  let tasksRunAgain: string[];
  let outputs: Record<string, IOutput[]>;
  let chats: { isAvailable: boolean };
  /** Whether the task that the person stops runs code. */
  let isBusy: boolean;
  let lastSign: number;
  let prompts: object;

  /** Let the mutation observer and React do their work. */
  const settle = (): Promise<void> =>
    act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

  /** The view waits a moment before it draws a change. */
  const redraw = async (): Promise<void> => {
    view.refresh();
    await act(() => new Promise(resolve => setTimeout(resolve, 250)));
  };

  const items = (): HTMLElement[] => [...cell.node.querySelectorAll('li')];

  beforeEach(async () => {
    isBusy = false;
    lastSign = Date.now();
    ran = [];
    shownTasks = [];
    stoppedTasks = [];
    tasksRunAgain = [];
    outputs = {};
    chats = {
      isAvailable: false,
      state: () => null,
      agentOf: () => 'Codex'
    } as any;
    prompts = {
      changed: new Signal({}),
      chats,
      follow: jest.fn(),
      noteChange: () => undefined,
      openRequest: () => undefined,
      problem: () => null,
      reply: () => undefined,
      ownWords: () => undefined,
      unaskedTasks: () => []
    };
    answers = new Answers({
      executor: new FakeExecutor(outputs) as any,
      contents: {} as any,
      openNotebook: () => undefined,
      foldCode: () => true
    });
    panel.notebook.deleteCellRange(0, panel.notebook.cells.length);
    id = await answers.write(panel.panel, {
      question: 'How long?',
      cells: ['median(x)'],
      assumes: [
        {
          text: 'the *typical* wait is the median',
          icon: 'average',
          other_options: [
            {
              text: 'the typical wait is the mean',
              edits: [{ find: 'median', replace: 'mean' }]
            }
          ]
        },
        { text: 'one row is one child' }
      ]
    });
    await answers.finished(panel.panel, id);
    cell = new FakeMarkdownCell(panel.notebook.cells[0]);
    document.body.append(cell.node);
    shownCode = new FakeMarkdownCell(panel.notebook.cells[1]);
    const content = {
      ...panel.content,
      contentFactory: {
        editorFactory: new CodeMirrorEditorFactory().newInlineEditor
      },
      editorConfig: {},
      widgets: [cell, shownCode]
    };
    await act(async () => {
      const { context, sessionContext } = panel;
      const shown = {
        content,
        context,
        isVisible: true,
        sessionContext,
        node: document.body
      };
      viewed = shown as any;
      view = new NotebookView(viewed, {
        answers,
        autoStart: new AutoStart(() => 0),
        openLink: () => undefined,
        showMessages: () => undefined,
        copy: async () => undefined,
        loadTask: async () => [],
        openTask: () => undefined,
        openTable: () => undefined,
        stopTask: (_panel, _question, task) => {
          stoppedTasks.push(task.name);
          return isBusy;
        },
        runTasks: async (_panel, _question, tasks) => {
          tasksRunAgain.push(...tasks.map(task => task.name));
          return tasksRunAgain;
        },
        showTask: task => {
          shownTasks.push(task);
        },
        goTo: () => undefined,
        taskWanted: new Signal<object, IWantedTask>({}),
        openPanels: () => [],
        lastSign: () => lastSign,
        onStop: () => undefined,
        saveFindings: () => undefined,
        markTableOfContents: (_, marks) => {
          marked = marks;
        },
        runCell: (_, index) => {
          ran.push(index);
        },
        languages: new EditorLanguageRegistry(),
        prompts: prompts as any,
        settings: () => ({
          agentsPanel: true,
          tasksView: 'tiles'
        }),
        settingsChanged: new Signal<object, void>({}),
        trans: nullTranslator.load('whybook_groundwork')
      });
    });
  });

  afterEach(() => {
    act(() => view.dispose());
    cell.node.remove();
  });

  it('draws an icon only at the assumption that has one', () => {
    expect(
      items().map(item => item.querySelector('[title] > svg') !== null)
    ).toEqual([true, false]);
  });

  it('puts the other options after the assumption that has them', () => {
    expect(items().map(item => item.textContent)).toEqual([
      'the *typical* wait is the medianChange',
      'one row is one child'
    ]);
  });

  describe('with a copy of an answer that another page pasted', () => {
    const ids = (): string[] =>
      readAnswers(panel.notebook).map(answer => answer.id);
    const wait = (milliseconds: number): Promise<void> =>
      act(() => jest.advanceTimersByTimeAsync(milliseconds));

    beforeEach(() => {
      jest.useFakeTimers();
      changeElsewhere(panel.notebook, theirs => {
        theirs.insertCell(2, {
          ...theirs.cells[0].toJSON(),
          id: 'copy'
        } as any);
      });
      view.refresh();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('leaves the ID to that page for a second', async () => {
      await wait(900);
      expect(ids()).toEqual([id, id]);
    });

    it('gives it an ID when that page did not', async () => {
      await wait(4000);
      expect(ids()).toEqual([id, expect.not.stringMatching(id)]);
    });
  });

  it('adds the controls again after JupyterLab renders the text again', async () => {
    cell.draw();
    await settle();
    expect(items()[0].textContent).toContain('Change');
  });

  it('renders an undone change of the text together with the numbers beside it', async () => {
    Object.assign(cell, { rendered: true, update: () => cell.draw() });
    const { shared } = cell;
    shared.setSource(shared.getSource().replace('one child', 'one visit'));
    await redraw();
    expect(items()[1].textContent).toBe('one row is one visit');
  });

  it('keeps the options open when JupyterLab renders the text again', async () => {
    await act(async () => cell.node.querySelector('button')!.click());
    cell.draw();
    await settle();
    expect(cell.node.querySelectorAll('[role="radio"]')).toHaveLength(2);
  });

  describe('after the person chooses another option', () => {
    const change = (): HTMLElement => cell.node.querySelector('button')!;

    /** JupyterLab renders the text about a second after it changes. */
    const draw = async (): Promise<void> => {
      cell.draw();
      await settle();
    };

    const undo = (ctrlKey = true): void => {
      const init = { key: 'z', ctrlKey, bubbles: true };
      const event = new KeyboardEvent('keydown', init);
      act(() => void document.activeElement!.dispatchEvent(event));
    };

    beforeEach(async () => {
      jest
        .spyOn(NotebookActions, 'undo')
        .mockImplementation(() => panel.notebook.undo());
      panel.notebook.clearUndoHistory();
      await act(async () => change().click());
      const other =
        cell.node.querySelectorAll<HTMLElement>('[role="radio"]')[1];
      other.focus();
      await act(async () => other.click());
    });

    it('moves the focus to "Change" before the text is rendered', () => {
      expect(document.activeElement).toBe(change());
    });

    it('keeps the focus each time the text is rendered', async () => {
      await draw();
      await draw();
      expect(document.activeElement).toBe(change());
    });

    it('takes the choice back with Ctrl+Z before the text is rendered', () => {
      undo();
      expect(cell.shared.getSource()).toMatch(/^- the \*typical\* wait/m);
    });

    it('takes the choice back with Z alone', () => {
      undo(false);
      expect(cell.shared.getSource()).toMatch(/^- the \*typical\* wait/m);
    });

    it('leaves Z in a text field to the text', async () => {
      chats.isAvailable = true;
      view.refresh();
      await act(() => new Promise(resolve => setTimeout(resolve, 250)));
      await act(async () => change().click());
      cell.node.querySelector('input')!.focus();
      undo(false);
      expect(cell.shared.getSource()).toMatch(
        /^- the typical wait is the mean/m
      );
    });

    it('keeps the focus on "Change" after an undo', async () => {
      await draw();
      undo();
      await draw();
      expect(document.activeElement).toBe(change());
    });

    it('leaves the focus in another cell', async () => {
      const editor = document.createElement('textarea');
      document.body.append(editor);
      editor.focus();
      await draw();
      expect(document.activeElement).toBe(editor);
      editor.remove();
    });
  });

  it('puts the controls before the option that the answer had first', async () => {
    answers.takeOption(panel.panel, id, 0, 1);
    await answers.finished(panel.panel, id);
    cell.draw();
    await settle();
    expect(items()[0].textContent).toMatch(
      /^the typical wait is the mean Change.*Changed from: the \*typical\* wait is the median$/s
    );
  });

  it('tells why the answer did not run', async () => {
    const { kernel } = panel;
    panel.kernel = null;
    answers.takeOption(panel.panel, id, 0, 1);
    await answers.finished(panel.panel, id);
    panel.kernel = kernel;
    cell.draw();
    await settle();
    expect(cell.node.querySelector('[role="status"]')!.textContent).toBe(
      'The notebook has no kernel. This answer did not run. Run again'
    );
  });

  describe('when the code failed', () => {
    const status = (): HTMLElement | null =>
      cell.node.querySelector('[role="status"]');

    /** The view waits between two updates. */
    const update = async (): Promise<void> => {
      view.refresh();
      await act(() => new Promise(resolve => setTimeout(resolve, 250)));
    };

    beforeEach(async () => {
      outputs['median(x)'] = [failure('KeyError')];
      answers.runAgain(panel.panel, id);
      await answers.finished(panel.panel, id);
      await update();
    });

    it('offers to run it again without a chat', () => {
      expect(status()!.textContent).toBe('The code failed. Run again');
    });

    it('offers to run the cells above when a variable is missing', async () => {
      panel.notebook.insertCell(0, { cell_type: 'code', source: 'x = 1' });
      outputs['median(x)'] = [unknownName('x')];
      answers.runAgain(panel.panel, id, false);
      await answers.finished(panel.panel, id);
      await update();
      const runAgain = jest.spyOn(answers, 'runAgain').mockReturnValue();
      const [, runAbove] = status()!.querySelectorAll('button');
      runAbove.click();
      expect(runAgain).toHaveBeenCalledWith(viewed, id, true);
    });

    it('has buttons to continue after a cell above failed', async () => {
      panel.notebook.insertCell(0, { cell_type: 'code', source: 'load()' });
      outputs['load()'] = [failure('OSError')];
      answers.runAgain(panel.panel, id, true);
      await answers.finished(panel.panel, id);
      await update();
      const names = [...status()!.querySelectorAll('button')].map(
        each => each.textContent
      );
      expect(names).toEqual([
        'Run again',
        'Run only this answer',
        'Show the cell that failed'
      ]);
    });

    it('no longer shows it after the code ran without an error', async () => {
      outputs['median(x)'] = [];
      answers.runAgain(panel.panel, id);
      await answers.finished(panel.panel, id);
      await update();
      expect(status()).toBeNull();
    });

    it('sends the code and its error to the agent of the chat', async () => {
      const sendAbout = jest.fn(async () => undefined);
      chats.isAvailable = true;
      Object.assign(prompts, { sendAbout });
      await update();
      const button = status()!.querySelector('button')!;
      await act(async () => button.click());
      expect([button.textContent, sendAbout.mock.calls]).toEqual([
        'Ask Codex to correct it',
        [
          [
            expect.anything(),
            id,
            expect.stringMatching(/median\(x\)[^]*KeyError/),
            undefined
          ]
        ]
      ]);
    });
  });

  describe('with a chat', () => {
    const update = (): Promise<void> =>
      act(async () => {
        view.refresh();
        await new Promise(resolve => setTimeout(resolve, 250));
      });

    const object = (text: string): boolean =>
      addDispute(panel.notebook, id, { by: 'Pi', text, resolved: false });

    beforeEach(() => {
      chats.isAvailable = true;
    });

    it('asks about all disputes in one request', async () => {
      const sendAbout = jest.fn(async () => undefined);
      Object.assign(prompts, { sendAbout });
      object('Rows are missing.');
      object('The unit is wrong.');
      await update();
      cell.draw();
      await settle();
      const asks = [...cell.node.querySelectorAll('button')].filter(
        each => each.textContent === 'Ask Codex to check them'
      );
      await act(async () => asks[0].click());
      expect([asks.length, sendAbout.mock.calls]).toEqual([
        1,
        [
          [
            expect.anything(),
            id,
            expect.stringMatching(/Rows are missing[^]*The unit is wrong/),
            undefined
          ]
        ]
      ]);
    });

    it('has no button for a dispute while the agent works', async () => {
      object('Rows are missing.');
      Object.assign(chats, { state: () => ({ kind: 'working' }) });
      await update();
      cell.draw();
      await settle();
      expect(cell.node.textContent).not.toContain('to check it');
    });

    it('looks for a request from before a reload', async () => {
      await update();
      expect((prompts as any).follow.mock.calls).toEqual([[viewed, id]]);
    });

    it('names the agent that has the request', async () => {
      Object.assign(chats, { state: () => ({ kind: 'working' }) });
      Object.assign(prompts, { openRequest: () => ({ agent: 'Pi' }) });
      await update();
      expect(cell.node.textContent).toContain('Pi is working on this.');
    });

    it('shows what the person asked while the agent works', async () => {
      Object.assign(chats, { state: () => ({ kind: 'working' }) });
      Object.assign(prompts, { ownWords: () => ({ words: 'In hours?' }) });
      await update();
      expect(cell.node.textContent).toContain('Asked: In hours?');
    });

    describe('after "Stop" beside "Codex is working on this."', () => {
      const stop = async (words = 'Stop'): Promise<void> => {
        Object.assign(chats, { state: () => ({ kind: 'working' }) });
        Object.assign(prompts, { stop: () => stopsAgent() });
        await update();
        const request = cell.node.querySelector('.groundwork-request')!;
        const link = [...request.querySelectorAll('button')].find(
          each => each.textContent === words
        );
        await act(async () => link!.click());
      };
      const stopsAgent = jest.fn();

      it('stops the agent', async () => {
        await stop();
        expect(stopsAgent).toHaveBeenCalled();
      });

      it('stops the subagents', async () => {
        const request = {
          question: 'How long?',
          instructions: '',
          tasks: ['Chile', 'Peru'],
          where: 'cells' as const,
          folder: 'c'
        };
        const split = writeSplit(panel.notebook, request, 'c');
        const source = split.cell.getSource();
        panel.notebook.deleteCell(split.index);
        await act(async () => cell.shared.setSource(source));
        writeTask(panel.notebook, split.id, 'Peru', { state: 'working' });
        await stop('Stop all agents');
        expect(stoppedTasks).toEqual(['Peru']);
      });
    });

    describe('with an agent that works on a task', () => {
      let question: string;
      const askForAgents = jest.fn(async () => undefined);

      const link = (words: string): HTMLElement | undefined =>
        [...cell.node.querySelectorAll('button')].find(
          each => each.textContent === words
        );
      const task = (): ITask => taskNamed(panel.notebook, question, 'Peru')!;

      beforeEach(async () => {
        askForAgents.mockClear();
        Object.assign(prompts, { askForAgents });
        const request = {
          question: 'How long?',
          instructions: '',
          tasks: ['Chile', 'Peru'],
          where: 'cells' as const,
          folder: 'c'
        };
        const split = writeSplit(panel.notebook, request, 'c');
        question = split.id;
        const source = split.cell.getSource();
        panel.notebook.deleteCell(split.index);
        await act(async () => cell.shared.setSource(source));
        writeTask(panel.notebook, question, 'Peru', { state: 'working' });
        await redraw();
        const [, tile] =
          cell.node.querySelectorAll<HTMLElement>('.groundwork-tile');
        await act(async () => tile.click());
      });

      it('stops the code of the task', async () => {
        await act(async () => link('Stop this agent')!.click());
        expect(stoppedTasks).toEqual(['Peru']);
      });

      it.each([true, false])(
        'knows whether the agent got the message with its code (%s)',
        async busy => {
          isBusy = busy;
          await act(async () => link('Stop this agent')!.click());
          expect(task()).toMatchObject({
            state: 'stopped',
            ...(busy ? { told: true } : {})
          });
        }
      );

      it('starts no agent when the first one goes on', async () => {
        await act(async () => link('Stop this agent')!.click());
        await redraw();
        await act(async () => link('Resume')!.click());
        expect(task().state).toBe('working');
        expect(askForAgents).not.toHaveBeenCalled();
      });

      it('asks again for a task that no agent has a request for', async () => {
        writeTask(panel.notebook, question, 'Peru', { state: 'waiting' });
        Object.assign(prompts, { unaskedTasks: () => ['Peru'] });
        await redraw();
        await act(async () => link('Ask again')!.click());
        expect(askForAgents.mock.calls).toEqual([
          [expect.anything(), question, ['Peru']]
        ]);
      });

      it('asks for another agent once the first one ended its turn', async () => {
        isBusy = true;
        await act(async () => link('Stop this agent')!.click());
        await redraw();
        await act(async () => link('Resume')!.click());
        expect(askForAgents.mock.calls).toEqual([
          [expect.anything(), question, ['Peru']]
        ]);
      });
    });

    describe('with findings to double-check', () => {
      let question: string;

      const link = (words: string): HTMLElement | undefined =>
        [...cell.node.querySelectorAll('button')].find(
          each => each.textContent === words
        );

      beforeEach(async () => {
        const request = {
          question: 'How long?',
          instructions: '',
          tasks: ['Chile', 'Peru', 'Kenya'],
          where: 'cells' as const,
          folder: 'c'
        };
        const split = writeSplit(panel.notebook, request, 'c');
        question = split.id;
        const source = split.cell.getSource();
        panel.notebook.deleteCell(split.index);
        await act(async () => cell.shared.setSource(source));
        for (const name of ['Chile', 'Peru']) {
          const state = { state: 'done' as const, finding: 'Yes' };
          writeTask(panel.notebook, question, name, state);
        }
        await update();
      });

      it('sends one request to the agent of the chat', async () => {
        const sendAbout = jest.fn(async () => true);
        Object.assign(prompts, { sendAbout });
        act(() =>
          cell.node.querySelector<HTMLElement>('.groundwork-more')!.click()
        );
        const menu = document.querySelector('.groundwork-menu')!;
        await act(async () => {
          for (const keyCode of [40, 13]) {
            menu.dispatchEvent(new KeyboardEvent('keydown', { keyCode }));
          }
        });
        expect(sendAbout.mock.calls).toEqual([
          [
            expect.anything(),
            question,
            expect.stringContaining('Double-check the 2 findings of'),
            { doubleChecks: 2 }
          ]
        ]);
      });

      describe('while the agent works', () => {
        beforeEach(async () => {
          Object.assign(chats, { state: () => ({ kind: 'working' }) });
          const request = { agent: 'Codex', double_checks: 2 };
          Object.assign(prompts, {
            openRequest: () => request,
            stop: jest.fn()
          });
          await update();
        });

        it('tells what the agent does', () => {
          expect(cell.node.textContent).toContain(
            'Codex is double-checking 2 findings.'
          );
        });

        it('leaves the tasks that wait as they are after "Stop"', async () => {
          await act(async () => link('Stop')!.click());
          const { halted } = workLimitsOf(
            findAnswer(panel.notebook, question)!
          );
          expect(halted).toBeUndefined();
        });
      });
    });

    it('opens the question with the words that gave no new answer', async () => {
      Object.assign(prompts, { ownWords: () => ({ words: 'In hours?' }) });
      await update();
      const edit = [...cell.node.querySelectorAll('button')].find(
        each => each.textContent === 'Edit the question'
      );
      await act(async () => edit!.click());
      expect(cell.node.querySelector('input')!.value).toBe('In hours?');
    });

    it('keeps the words of a question that no agent got', async () => {
      Object.assign(prompts, {
        ownWords: () => ({ words: 'In hours?' }),
        sendAbout: async () => false
      });
      await update();
      const click = async (label: string): Promise<void> => {
        const button = [...cell.node.querySelectorAll('button')].find(
          each => each.textContent === label
        );
        await act(async () => button!.click());
      };
      await click('Edit the question');
      await click('Send');
      expect(cell.node.querySelector('input')?.value).toBe('In hours?');
    });
  });

  it('shows all tasks when a file has damaged differences', async () => {
    const request = {
      question: 'How long?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      where: 'cells' as const,
      folder: 'c'
    };
    const split = writeSplit(panel.notebook, request, 'c');
    const source = split.cell.getSource();
    panel.notebook.deleteCell(split.index);
    const report = jest.spyOn(console, 'error').mockReturnValue();
    cell.shared.setMetadata('groundwork:differences', 5);
    cell.shared.setSource(source);
    await redraw();
    report.mockRestore();
    expect(shownTask(viewed, split.id)).toBe(true);
  });

  describe('with a task that is older than an answer that it uses', () => {
    beforeEach(async () => {
      const request = {
        question: 'How long?',
        instructions: '',
        tasks: ['Chile', 'Peru'],
        where: 'cells' as const,
        folder: 'c'
      };
      const split = writeSplit(panel.notebook, request, 'c');
      const source = split.cell.getSource();
      panel.notebook.deleteCell(split.index);
      jest.spyOn(answers, 'outdated').mockReturnValue({
        kind: 'tasks older',
        questions: ['How many?'],
        tasks: ['Peru']
      });
      cell.shared.setSource(source);
      await redraw();
      const button = [...cell.node.querySelectorAll('button')].find(
        each => each.textContent === 'Run its code again'
      );
      await act(async () => button!.click());
    });

    it('runs the code of the task without an agent', () => {
      expect(tasksRunAgain).toEqual(['Peru']);
    });

    it('names a task whose code did not run', () => {
      expect(cell.node.textContent).toContain('This code did not run: Peru.');
    });
  });

  it('shows a decision with the finding that it opens', async () => {
    const request = {
      question: 'How long?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      where: 'cells' as const,
      folder: 'c'
    };
    const split = writeSplit(panel.notebook, request, 'c');
    const source = split.cell.getSource();
    panel.notebook.deleteCell(split.index);
    await act(async () => cell.shared.setSource(source));
    for (const name of request.tasks) {
      const finding = { finding: 'Yes', look: true };
      writeTask(panel.notebook, split.id, name, { state: 'done', ...finding });
    }
    await redraw();
    const tile = (name: string): HTMLElement =>
      [...cell.node.querySelectorAll<HTMLElement>('.groundwork-tile')].find(
        each => each.textContent!.includes(name)
      )!;
    await act(async () => tile('Chile').click());
    const right = [...cell.node.querySelectorAll('button')].find(
      each => each.textContent === 'It is right'
    );
    await act(async () => right!.click());
    expect([
      tile('Chile').dataset.state,
      tile('Peru').getAttribute('aria-pressed')
    ]).toEqual(['checked', 'true']);
  });

  it('counts the findings above instead of the question again', async () => {
    const split = writeSplit(
      panel.notebook,
      {
        question: 'How long?',
        instructions: '',
        tasks: ['Chile', 'Peru'],
        where: 'cells',
        folder: 'c'
      },
      'c'
    );
    const link = `[How long?](#How-long?)<!-- from ${split.id} -->`;
    const { shared } = cell;
    shared.setSource(`${shared.getSource()}\n\nBuilds on: ${link}`);
    await act(async () => {
      view.refresh();
      await new Promise(resolve => setTimeout(resolve, 250));
    });
    cell.draw();
    await settle();
    expect(cell.node.querySelector('p:has(a)')!.textContent).toBe(
      'Answer from the 2 findings above'
    );
  });

  it('hides the choice of the agent until the person has chosen', async () => {
    const refresh = (): Promise<void> =>
      act(async () => {
        view.refresh();
        await new Promise(resolve => setTimeout(resolve, 250));
      });
    const hidden = (): string | undefined =>
      cell.node.querySelector('li > [hidden]')?.textContent ?? undefined;
    const isCodeMarked = (): boolean =>
      shownCode.hasClass('groundwork-not-chosen');
    writeUndecided(panel.notebook, id, ['the *typical* wait is the median']);
    await refresh();
    const before = [hidden(), isCodeMarked()];
    writeUndecided(panel.notebook, id, undefined);
    await refresh();
    expect([before, [hidden(), isCodeMarked()]]).toEqual([
      ['the *typical* wait is the median', true],
      [undefined, false]
    ]);
  });

  it('opens a task whose finding has a link', async () => {
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      where: 'cells' as const,
      folder: 'c'
    };
    const question = writeSplit(panel.notebook, request, 'c').id;
    const findings = shownCode;
    findings.shared = panel.notebook.cells[panel.notebook.cells.length - 1];
    findings.addClass('groundwork-findings');
    findings.node.innerHTML = '<a href="#Peru">Peru</a>';
    document.body.append(findings.node);
    findings.node.querySelector('a')!.click();
    findings.node.remove();
    expect(shownTasks).toEqual([
      { notebook: 'visits.ipynb', id: question, name: 'Peru' }
    ]);
  });

  describe('gives the question whose messages the person wants', () => {
    /** Adds a question that agents work on, and returns its ID. */
    const split = (question: string, folder: string): string => {
      const tasks = ['Chile', 'Peru'];
      const request = { question, instructions: '', tasks, folder };
      return writeSplit(panel.notebook, request, folder).id;
    };

    it('is the one of the active cell', () => {
      const first = split('Which?', 'a');
      split('And then?', 'b');
      const { cell: own } = findAnswer(panel.notebook, first)!;
      const activeCell = { model: { id: own.id } };
      Object.assign(viewed.content, { activeCell });
      expect(view.splitQuestion).toBe(first);
    });

    it('is the last one with messages in another cell', () => {
      const first = split('Which?', 'a');
      split('And then?', 'b');
      writeMessage(panel.notebook, first, {
        task: 'Chile',
        text: 'Check 2015'
      });
      expect(view.splitQuestion).toBe(first);
    });

    it('is none without agents', () => {
      expect(view.splitQuestion).toBeNull();
    });
  });

  describe('when the data disagree', () => {
    const show = async (outputs: IOutput[]): Promise<void> => {
      findAnswer(panel.notebook, id)!.code[0].setOutputs(outputs);
      await redraw();
    };

    beforeEach(() => show([printed('one row is one child: False (3 rows)')]));

    it('has the numbers of the output beside the assumption', () => {
      expect(items()[1].textContent).toMatch(
        /^one row is one child \(the data disagree: 3 rows\)Keep it anyway/
      );
    });

    it('marks the question in the table of contents', () => {
      expect(marked).toEqual(new Map([[panel.notebook.cells[0].id, 'look']]));
    });

    it('keeps the numbers while the code runs again', async () => {
      jest.spyOn(answers, 'isRunning').mockReturnValue(true);
      await show([]);
      expect(items()[1].textContent).toContain('3 rows');
    });

    it('has no numbers after the person cleared the output', async () => {
      await show([]);
      expect(items()[1].textContent).not.toContain('3 rows');
    });
  });

  describe('with a question that is split among agents', () => {
    let question: IAnswer;
    const work = (state: Partial<ITaskState>): void =>
      writeTask(panel.notebook, question.id, 'Chile', {
        state: 'working',
        started: new Date().toISOString(),
        ...state
      });

    beforeEach(() => {
      const request = {
        question: 'How long?',
        instructions: '',
        tasks: ['Chile', 'Peru'],
        folder: 'c'
      };
      question = writeSplit(panel.notebook, request, 'c');
    });

    it('marks it in the table of contents when a task is stuck', async () => {
      work({ state: 'stuck', why: 'No kernel.' });
      await redraw();
      expect(marked).toEqual(new Map([[question.cell.id, 'stuck']]));
    });

    it('marks it once an agent has been silent for 5 minutes', async () => {
      jest.useFakeTimers();
      const wait = (milliseconds: number): Promise<void> =>
        act(() => jest.advanceTimersByTimeAsync(milliseconds));
      work({});
      lastSign = Date.now();
      view.refresh();
      await wait(4 * 60_000);
      const before = marked;
      await wait(2 * 60_000);
      jest.useRealTimers();
      expect([before, marked]).toEqual([
        new Map(),
        new Map([[question.cell.id, 'stuck']])
      ]);
    });
  });

  it('leaves the editor while the person types in the cell', async () => {
    const field = document.createElement('input');
    const editor = document.createElement('div');
    editor.className = 'jp-InputArea-editor';
    editor.append(field);
    const area = document.createElement('div');
    area.className = 'jp-InputArea';
    area.append(editor);
    shownCode.node.replaceChildren(area);
    document.body.append(shownCode.node);
    field.focus();
    const code = { by: 'Codex', why: 'Faster', code: 'mean(x)' };
    suggest(panel.notebook, panel.notebook.cells[1].id, code);
    panel.modelContentChanged.emit();
    await act(() => new Promise(resolve => setTimeout(resolve, 250)));
    const before = shownCode.node.className;
    await act(async () => field.blur());
    shownCode.node.remove();
    expect([before, shownCode.node.className]).toEqual([
      expect.not.stringContaining('groundwork-suggested'),
      expect.stringContaining('groundwork-suggested')
    ]);
  });

  it('leaves the editor when it cannot draw the change', async () => {
    const editorFactory = (): never => {
      throw new Error('No editor');
    };
    Object.assign(viewed.content, { contentFactory: { editorFactory } });
    const code = { by: 'Codex', why: 'Faster', code: 'mean(x)' };
    suggest(panel.notebook, panel.notebook.cells[1].id, code);
    await expect(redraw()).rejects.toThrow('No editor');
    expect(shownCode.node.className).not.toContain('groundwork-suggested');
  });

  it('runs a cell with the code that the person took', async () => {
    const code = { by: 'Codex', why: 'Faster', code: 'mean(x)' };
    suggest(panel.notebook, panel.notebook.cells[1].id, code);
    const area = document.createElement('div');
    area.className = 'jp-InputArea';
    shownCode.node.replaceChildren(area);
    panel.modelContentChanged.emit();
    await act(() => new Promise(resolve => setTimeout(resolve, 250)));
    const accept = area.querySelector<HTMLElement>('.jp-mod-accept')!;
    await act(async () => accept.click());
    expect([panel.notebook.cells[1].getSource(), ran]).toEqual([
      'mean(x)',
      [1]
    ]);
  });

  it('leaves the text as JupyterLab rendered it once it is disposed', () => {
    act(() => view.dispose());
    expect(items()[0].textContent).toBe('the *typical* wait is the median');
  });
});
