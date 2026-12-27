import type { ISharedCodeCell } from '@jupyter/ydoc';
import { YNotebook } from '@jupyter/ydoc';
import type { IOutput } from '@jupyterlab/nbformat';

import './silenceYjsWarning';
import type { IAnswerResult } from '../answers';
import { Answers, failureOf, printedAnswer } from '../answers';
import type { IAnswer } from '../cells';
import {
  addDispute,
  codeRun,
  findAnswer,
  questionRun,
  readAnswers,
  writeAnswer
} from '../cells';
import { hashOf } from '../format';
import { TrustedCode } from '../hiddenCode';
import { languageOf } from '../kernel';
import {
  decideTask,
  haltTasks,
  taskNamed,
  reopenTasks,
  writeTask,
  writeSplit
} from '../tasks';
import type { IAnswerRequest } from '../request';
import {
  changeElsewhere,
  contentFor,
  failure,
  FakeExecutor,
  FakeKernel,
  FakePanel,
  FakeServerExecutor,
  FakeTasks,
  unknownName,
  value
} from './fakes';

const table: IOutput = value('a  b\n1  2');

interface ISetup {
  executor?: FakeServerExecutor;
  outputs?: Record<string, IOutput[]>;
  evidence?: Record<string, IOutput[]>;
  open?: Record<string, FakePanel>;
  files?: Record<string, unknown>;
  tasks?: FakeTasks;
  marksRunsAbove?: boolean;
  trusted?: TrustedCode;
  /** The answers that the person asked to change before a reload of the page. */
  askedBefore?: Set<string>;
}

function setup({
  executor: server,
  outputs,
  evidence,
  open,
  files,
  tasks,
  marksRunsAbove,
  trusted,
  askedBefore
}: ISetup = {}) {
  const executor = new FakeExecutor(outputs);
  const kernel = new FakeKernel(evidence);
  const panel = new FakePanel(kernel);
  let hasChat = false;
  const answers = new Answers({
    executor: (server ?? executor) as any,
    contents: {
      get: async (path: string, options?: object) => ({
        content: contentFor(options, files?.[path])
      })
    } as any,
    openNotebook: path => open?.[path]?.notebook,
    foldCode: () => true,
    marksRunsAbove:
      marksRunsAbove === undefined ? undefined : () => marksRunsAbove,
    openRequest: (_, id) =>
      hasChat && askedBefore?.has(id) ? { agent: 'Codex' } : undefined,
    loadChat: async () => {
      hasChat = true;
    },
    tasks,
    trusted
  });
  return { answers, executor, kernel, panel };
}

const findTask = (panel: FakePanel, id: string) =>
  taskNamed(panel.notebook, id, 'Chile')!;

const source = (panel: FakePanel, index = 0): string =>
  panel.notebook.cells[index].getSource();

describe('Answers.write', () => {
  it('runs the cells in their order', async () => {
    const { answers, executor, panel } = setup();
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['a = 1', 'a']
    });
    await answers.finished(panel.panel, id);
    expect(executor.ran).toEqual(['a = 1', 'a']);
  });

  it('trusts the file after a save, even without a tab', async () => {
    const trusted = new TrustedCode();
    const { answers, panel } = setup({ trusted });
    panel.notebook.addCell({ cell_type: 'code', source: 'x = 1' });
    panel.isVisible = false;
    trusted.noteFile(panel.notebook.toJSON() as any);
    const request = { question: 'How many?', cells: ['a'] };
    await answers.write(panel.panel, request);
    await panel.save();
    const next = new FakePanel(null);
    next.notebook.fromJSON(panel.notebook.toJSON());
    expect(trusted.isOwnFile(next.panel)).toBe(true);
  });

  it('stops at the cell that fails', async () => {
    const { answers, executor, panel } = setup({
      outputs: { a: [failure('NameError')] }
    });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['a', 'b']
    });
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect([executor.ran, result.status]).toEqual([['a'], 'error']);
  });

  it('opens the code that failed', async () => {
    const { answers, panel } = setup({
      outputs: { a: [failure('NameError')] }
    });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['a']
    });
    await answers.finished(panel.panel, id);
    expect(panel.hidden.get(panel.notebook.cells[1].id)).toBe(false);
  });

  it('marks an assumption when the data disagree', async () => {
    const { answers, panel } = setup({
      evidence: {
        'min(x)': [value('-4')],
        'min(x)\nmin(x) >= 0': [value('[1] FALSE')]
      }
    });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['x'],
      assumes: [
        {
          text: 'no wait is negative',
          evidence: 'min(x)',
          holds: 'min(x) >= 0'
        }
      ]
    });
    const { assumes } = (await answers.wait(panel.path, id, 1000))!;
    expect(assumes).toEqual([
      { text: 'no wait is negative', evidence: '-4', contradicted: true }
    ]);
    expect(source(panel)).toContain('(the data disagree: -4)');
  });

  it('tells the agent when a check gives no single value', async () => {
    const { answers, panel } = setup({
      evidence: {
        'min(x)': [value('-4')],
        'min(x)\nx >= 0': [value('0  True')]
      }
    });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['x'],
      assumes: [
        { text: 'no wait is negative', evidence: 'min(x)', holds: 'x >= 0' }
      ]
    });
    const { assumes } = (await answers.wait(panel.path, id, 1000))!;
    expect(assumes[0].error).toContain('one true or false value');
  });

  it('writes a fact after its assumption', async () => {
    const { answers, panel } = setup({
      evidence: { 'sum(x < 1)': [value('3')] }
    });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['x'],
      assumes: [
        {
          text: 'x is in minutes',
          evidence: 'sum(x < 1)',
          evidence_words: 'rows are below 1'
        }
      ]
    });
    await answers.finished(panel.panel, id);
    expect(source(panel)).toContain(
      '- x is in minutes <!-- fact --> (3 rows are below 1)\n'
    );
  });

  it('tells the agent that only the evidence defines a variable', async () => {
    const { answers, panel } = setup({
      outputs: { 'pd.x': [unknownName('pd')] }
    });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['pd.x'],
      assumes: [{ text: 'a', evidence: 'import pandas as pd\npd.y' }]
    });
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect(result.message).toBe(
      'The cells do not have the variables of the evidence. Import or define pd in the code.'
    );
  });

  it('gives a table to the agent and keeps it out of the text', async () => {
    const { answers, panel } = setup({ evidence: { describe: [table] } });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['x'],
      assumes: [{ text: 'x is in minutes', evidence: 'describe' }]
    });
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect(result.assumes).toEqual([
      { text: 'x is in minutes', evidence: 'a  b\n1  2' }
    ]);
    expect(source(panel)).toMatch(/- x is in minutes\n/);
  });

  it('keeps the name of an image out of the text', async () => {
    const image: IOutput = {
      output_type: 'display_data',
      metadata: {},
      data: { 'image/png': 'iVBO' }
    };
    const { answers, panel } = setup({ evidence: { plot: [image] } });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['x'],
      assumes: [{ text: 'x is in minutes', evidence: 'plot' }]
    });
    await answers.finished(panel.panel, id);
    expect(source(panel)).toMatch(/- x is in minutes\n/);
  });

  it('keeps the output of the evidence in the notebook', async () => {
    const { answers, panel } = setup({ evidence: { describe: [table] } });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['x'],
      assumes: [{ text: 'x is in minutes', evidence: 'describe' }]
    });
    await answers.finished(panel.panel, id);
    const [cell] = panel.notebook.cells;
    const key = `groundwork:evidence:${hashOf('describe')}`;
    expect(cell.getMetadata(key)).toEqual([table]);
  });

  it('tells the agent about the code of the person that stays', async () => {
    const { answers, panel } = setup();
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['1']
    });
    await answers.finished(panel.panel, id);
    panel.notebook.cells[1].setSource('1 + 1');
    await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['2'],
      replaces: id
    });
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect(result.message).toContain('or changed 1 of the cells');
  });

  it('runs evidence again after the cells when it failed before them', async () => {
    const { answers, kernel, panel } = setup({
      evidence: { 'n < 1': [failure('NameError')] }
    });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['n = 1'],
      assumes: [{ text: 'n is large', evidence: 'n < 1' }]
    });
    await answers.finished(panel.panel, id);
    expect(kernel.requests).toEqual(['n < 1', 'n < 1']);
  });

  it('keeps the ID and the place of an answer that it replaces', async () => {
    const { answers, panel } = setup();
    const id = await answers.write(panel.panel, {
      question: 'First?',
      cells: ['1']
    });
    await answers.write(panel.panel, { question: 'Second?', cells: ['2'] });
    const again = await answers.write(panel.panel, {
      question: 'First, corrected?',
      cells: ['3'],
      replaces: id
    });
    expect(again).toBe(id);
    expect(panel.notebook.cells.map(cell => cell.getSource())).toEqual([
      expect.stringContaining('### First, corrected?'),
      '3',
      expect.stringContaining('### Second?'),
      '2'
    ]);
  });

  it('refuses to build on an answer that is not there', async () => {
    const { answers, panel } = setup();
    await expect(
      answers.write(panel.panel, {
        question: 'How many?',
        cells: ['1'],
        builds_on: ['gone']
      })
    ).rejects.toThrow('No answer has the ID "gone".');
  });

  it('links to an answer in an open notebook that is not saved', async () => {
    const other = new FakePanel();
    const { answers, panel } = setup({ open: { 'data/other.ipynb': other } });
    const id = await answers.write(other.panel, {
      question: 'Which file?',
      cells: ['1']
    });
    await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['1'],
      builds_on: [`data/other.ipynb#${id}`]
    });
    expect(source(panel)).toContain(
      'Builds on: [Which file?](data/other.ipynb#Which-file?)'
    );
  });

  it('marks an answer that builds on a disputed one in a closed notebook', async () => {
    const other = new YNotebook();
    const record = { id: 'f1', assumes: [] };
    const text = { question: 'Which file?', cells: ['1'], fold: true };
    writeAnswer(other, { ...text, record });
    const dispute = { by: 'Codex', text: 'No', resolved: false };
    addDispute(other, 'f1', dispute);
    const file = {
      cells: other.cells.map(cell => cell.toJSON()),
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5
    };
    const { answers, panel } = setup({ files: { 'other.ipynb': file } });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['1'],
      builds_on: ['other.ipynb#f1']
    });
    await answers.finished(panel.panel, id);
    const answer = findAnswer(panel.notebook, id)!;
    // The first call reads the file.
    answers.outdated(panel.panel, answer, [answer]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(answers.outdated(panel.panel, answer, [answer])).toEqual({
      kind: 'disputed',
      questions: ['Which file?']
    });
  });

  it('links to an answer in a notebook that is closed', async () => {
    const cell = {
      cell_type: 'markdown',
      source: ['### Which file?\n', '\n', '<!-- answer f1 -->'],
      metadata: {}
    };
    const { answers, panel } = setup({
      files: {
        'other.ipynb': {
          cells: [cell],
          metadata: {},
          nbformat: 4,
          nbformat_minor: 5
        }
      }
    });
    await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['1'],
      builds_on: ['other.ipynb#f1']
    });
    expect(source(panel)).toContain('[Which file?](other.ipynb#');
  });
});

describe('Answers.wait', () => {
  it('gives the state of code that still runs', async () => {
    const { answers, executor, panel } = setup();
    executor.runCell = () => new Promise(() => undefined);
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['1']
    });
    const result = (await answers.wait(panel.path, id, 10))!;
    expect(result.status).toBe('running');
  });

  it('tells the agent that the person interrupted the code', async () => {
    const { answers, panel } = setup({
      outputs: { loop: [failure('KeyboardInterrupt')] }
    });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['loop']
    });
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect(result.status).toBe('interrupted');
  });

  it('tells the agent when the kernel stopped before the end', async () => {
    const { answers, executor, panel } = setup();
    executor.runCell = () => Promise.reject(new Error('Canceled'));
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['1']
    });
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect(result.message).toContain('The kernel stopped');
  });

  it('tells the agent when the kernel stopped during the evidence', async () => {
    const { answers, kernel, panel } = setup();
    kernel.requestExecute = () => ({
      onIOPub: () => undefined,
      done: Promise.reject(new Error('Canceled'))
    });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['1'],
      assumes: [{ text: 'a', evidence: 'b' }]
    });
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect(result.message).toContain('The kernel stopped');
  });

  it('tells the agent when the notebook has no kernel', async () => {
    const { answers, panel } = setup();
    panel.kernel = null;
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['1']
    });
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect(result).toMatchObject({
      status: 'not run',
      message: expect.stringContaining('no kernel')
    });
  });
});

describe('Answers whose cells the server runs', () => {
  const printed: IOutput = value('42');

  async function written() {
    const executor = new FakeServerExecutor({ 'median(x)': [printed] });
    const { answers, kernel, panel } = setup({ executor });
    const cells = ['x = 1', 'median(x)'];
    const request = { question: 'How long?', cells };
    const id = await answers.write(panel.panel, request);
    await sent();
    kernel.status = 'busy';
    return { answers, executor, id, kernel, panel };
  }

  /** Until the executor has the next cell. */
  const sent = (): Promise<void> => new Promise(resolve => setTimeout(resolve));

  /** The page after a reload, when the document stays on the server. */
  async function nextPage() {
    const before = await written();
    before.executor.end();
    await sent();
    const kernel = new FakeKernel();
    kernel.status = 'busy';
    const { answers } = setup();
    const panel = new FakePanel(kernel);
    changeElsewhere(before.panel.notebook, theirs => {
      panel.notebook = theirs;
    });
    answers.watch(panel.panel);
    const [, , cell] = panel.notebook.cells as ISharedCodeCell[];
    /** The server writes the end of the last cell. */
    const end = (): void => {
      cell.setOutputs([printed]);
      cell.executionState = 'idle';
      cell.execution_count = 2;
      kernel.status = 'idle';
    };
    const { id } = before;
    const answer = (): IAnswer => findAnswer(panel.notebook, id)!;
    const wait = (milliseconds: number): Promise<IAnswerResult> =>
      answers.waitForServer(panel.notebook, panel.path, id, milliseconds);
    return { answer, answers, end, kernel, panel, wait };
  }

  it('wait for the end of each cell', async () => {
    const { answers, executor, id, panel } = await written();
    executor.end();
    await sent();
    executor.end();
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect([executor.ran, result.status]).toEqual([
      ['x = 1', 'median(x)'],
      'done'
    ]);
  });

  it('are still running after a reload of the page', async () => {
    const { wait } = await nextPage();
    expect((await wait(0)).status).toBe('running');
  });

  it('give their result to the agent after a reload', async () => {
    const { end, wait } = await nextPage();
    const result = wait(5000);
    end();
    expect(await result).toMatchObject({
      status: 'done',
      cells: [{}, { output: '42' }]
    });
  });

  it('are up to date when they ended while no page was open', async () => {
    const { answer, answers, end, panel } = await nextPage();
    end();
    expect(answers.outdated(panel.panel, answer(), [answer()])).toBeNull();
  });

  it('are interrupted when the person stops them after a reload', async () => {
    const { answer, answers, kernel, panel } = await nextPage();
    answers.stop(panel.panel, answer().id);
    expect(kernel.interrupt).toHaveBeenCalledTimes(1);
  });

  it('have not run when the server stopped before their end', async () => {
    const { answer, answers, kernel, panel } = await nextPage();
    kernel.status = 'idle';
    expect(answers.outdated(panel.panel, answer(), [answer()])).toEqual({
      kind: 'not run'
    });
    expect(answers.isRunning(panel.notebook, answer())).toBe(false);
  });
});

describe('Answers.stop', () => {
  const MESSAGE = 'The person stopped it.';

  const write = (
    { answers, panel }: ReturnType<typeof setup>,
    cells: string[]
  ): Promise<string> =>
    answers.write(panel.panel, { question: 'How many?', cells });

  /** An answer that the person stops while its first cell runs. */
  async function stopped() {
    const all = setup({ outputs: { a: [failure('KeyboardInterrupt')] } });
    const { answers, executor, panel } = all;
    const id = await write(all, ['a', 'b']);
    executor.onRun = code =>
      code === 'a' && answers.stop(panel.panel, id, MESSAGE);
    const result = (await answers.wait(panel.path, id, 1000))!;
    return { ...all, result };
  }

  it('interrupts the kernel', async () => {
    const { kernel } = await stopped();
    expect(kernel.interrupt).toHaveBeenCalled();
  });

  it('starts no other cell of the answer', async () => {
    const { executor } = await stopped();
    expect(executor.ran).toEqual(['a']);
  });

  it('tells the agent what the person did', async () => {
    const { result } = await stopped();
    expect([result.status, result.message]).toEqual(['interrupted', MESSAGE]);
  });

  it('does not interrupt the code of another answer', async () => {
    const all = setup();
    const { answers, executor, kernel, panel } = all;
    await write(all, ['a']);
    const waits = await write(all, ['b']);
    executor.onRun = code => code === 'a' && answers.stop(panel.panel, waits);
    await answers.finished(panel.panel, waits);
    expect([kernel.interrupt.mock.calls.length, executor.ran]).toEqual([
      0,
      ['a']
    ]);
  });

  it('interrupts the code that an agent tries', async () => {
    const { answers, kernel, panel } = setup();
    const send = kernel.requestExecute.bind(kernel);
    kernel.requestExecute = content => {
      if (content.code) {
        answers.stop(panel.panel, 'q1', MESSAGE);
      }
      return send(content);
    };
    await expect(answers.tryCode(panel.panel, 'x')).rejects.toThrow(MESSAGE);
    expect(kernel.interrupt).toHaveBeenCalled();
  });
});

describe('Answers when the person changes the notebook', () => {
  /** An answer whose code runs until the test ends it. */
  async function running() {
    const { answers, executor, panel } = setup();
    let end: (value: boolean) => void = () => undefined;
    executor.runCell = () =>
      new Promise(resolve => {
        end = resolve;
      });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['1']
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    return { answers, end: () => end(false), id, panel };
  }

  it('tells the agent that the notebook was closed', async () => {
    const { answers, end, id, panel } = await running();
    panel.isDisposed = true;
    end();
    const result = await answers.wait(panel.path, id, 1000);
    expect(result!.message).toContain('closed the notebook');
  });

  it('tells the agent that the answer was removed', async () => {
    const { answers, end, id, panel } = await running();
    panel.notebook.deleteCellRange(0, 2);
    end();
    const result = await answers.wait(panel.path, id, 1000);
    expect(result!.message).toContain('removed the answer');
  });
});

describe('Answers in a new kernel', () => {
  const load = 'x = read()';
  const request = {
    question: 'How long?',
    cells: ['median(x)'],
    assumes: [
      {
        text: 'the typical wait is the median',
        evidence: 'describe(x)',
        other_options: [
          {
            text: 'the typical wait is the mean',
            edits: [{ find: 'median', replace: 'mean' }]
          }
        ]
      }
    ]
  };

  async function reopened(outputs?: Record<string, IOutput[]>) {
    const { answers, executor, kernel, panel } = setup({ outputs });
    panel.notebook.insertCell(0, { cell_type: 'code', source: load });
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    executor.ran = [];
    kernel.requests = [];
    kernel.count = 0;
    const answer = (): IAnswer => findAnswer(panel.notebook, id)!;
    return { answer, answers, executor, id, kernel, panel };
  }

  it('runs the cells above before another option', async () => {
    const { answers, executor, id, panel } = await reopened();
    answers.takeOption(panel.panel, id, 0, 1);
    await answers.finished(panel.panel, id);
    expect(executor.ran).toEqual([load, 'mean(x)']);
  });

  it('does not run an answer when a cell above fails', async () => {
    const { answer, answers, executor, id, panel } = await reopened({
      [load]: [failure('OSError')]
    });
    answers.runAgain(panel.panel, id);
    await answers.finished(panel.panel, id);
    expect(executor.ran).toEqual([load]);
    expect(answers.stopReason(answer())).toBe('cell above failed');
  });

  it('runs the cells above before the first run', async () => {
    const { answers, executor, kernel, panel } = await reopened();
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    expect(executor.ran.slice(0, 1)).toEqual([load]);
    expect(kernel.requests).toEqual(['describe(x)']);
  });

  it('runs the cells above again after one of them failed', async () => {
    const outputs = { [load]: [failure('OSError')] };
    const { answers, executor, id, kernel, panel } = await reopened(outputs);
    answers.runAgain(panel.panel, id);
    await answers.finished(panel.panel, id);
    kernel.count = 1;
    outputs[load] = [];
    answers.runAgain(panel.panel, id);
    await answers.finished(panel.panel, id);
    expect(executor.ran).toEqual([load, load, 'median(x)']);
  });

  it('keeps which cell failed', async () => {
    const { answer, answers, id, panel } = await reopened({
      [load]: [failure('OSError')]
    });
    answers.runAgain(panel.panel, id);
    await answers.finished(panel.panel, id);
    const [cell] = panel.notebook.cells;
    expect(questionRun(answer()).failed_cell).toBe(cell.id);
  });

  it('runs only the answer when the person wants it', async () => {
    const { answers, executor, id, panel } = await reopened({
      [load]: [failure('OSError')]
    });
    answers.runAgain(panel.panel, id);
    await answers.finished(panel.panel, id);
    executor.ran = [];
    answers.runAgain(panel.panel, id, false);
    await answers.finished(panel.panel, id);
    expect(executor.ran).toEqual(['median(x)']);
  });

  it('runs the cells above another option when their variable was missing', async () => {
    const { answer, answers, executor, id, kernel, panel } = await reopened();
    kernel.count = 1;
    answer().code[0].setOutputs([unknownName('x')]);
    answers.takeOption(panel.panel, id, 0, 1);
    await answers.finished(panel.panel, id);
    expect(executor.ran).toEqual([load, 'mean(x)']);
  });

  it('tells the agent to run the cells above that define a variable', async () => {
    const { answers, id, kernel, panel } = await reopened({
      'sum(x)': [unknownName('x')]
    });
    kernel.count = 1;
    await answers.write(panel.panel, {
      question: 'How long?',
      cells: ['sum(x)'],
      replaces: id
    });
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect(result.message).toContain('Call again with run_above=true.');
  });

  it('forgets why the code stopped once the person runs the answer', async () => {
    const { answer, answers, id, panel } = await reopened({
      [load]: [failure('OSError')]
    });
    answers.runAgain(panel.panel, id);
    await answers.finished(panel.panel, id);
    answers.ranByPerson(panel.panel, answer().code[0]);
    expect(answers.stopReason(answer())).toBeNull();
  });

  it('runs the cells above before evidence that has no output', async () => {
    const { answer, answers, executor, panel } = await reopened();
    await answers.showEvidence(panel.panel, answer(), 0);
    expect(executor.ran).toEqual([load]);
  });

  it('tells the agent that the cells above did not run', async () => {
    const { answers, id, kernel, panel } = await reopened({
      'sum(x)': [failure('NameError')]
    });
    kernel.count = 0;
    await answers.write(panel.panel, {
      question: 'How long?',
      cells: ['sum(x)'],
      replaces: id,
      run_above: false
    });
    const result = (await answers.wait(panel.path, id, 1000))!;
    expect(result.needs_cells_above).toBe(true);
  });

  it('runs the cells above when the agent asks for it', async () => {
    const { answers, executor, id, panel } = await reopened();
    await answers.write(panel.panel, {
      question: 'How long?',
      cells: ['sum(x)'],
      replaces: id,
      run_above: true
    });
    await answers.finished(panel.panel, id);
    expect(executor.ran).toEqual([load, 'sum(x)']);
  });
});

describe('Answers.runToFinish', () => {
  it('runs each answer of the notebook of a task again, and saves it', async () => {
    const { answers, executor, panel } = setup();
    for (const code of ['a', 'b']) {
      const request = { question: `${code}?`, cells: [code] };
      const id = await answers.write(panel.panel, request);
      await answers.finished(panel.panel, id);
    }
    executor.ran.length = 0;
    const save = jest.spyOn(panel, 'save');
    await answers.runToFinish(panel.panel);
    expect([executor.ran, save.mock.calls.length]).toEqual([['a', 'b'], 1]);
  });

  it('throws an error when the page hides code of another person', async () => {
    const { answers, panel } = setup();
    const request = { question: 'a?', cells: ['a'] };
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    const metadata = { jupyter: { source_hidden: true } };
    const cell = { cell_type: 'code', source: 'remove(x)', metadata };
    panel.notebook.insertCell(0, cell);
    await expect(answers.runToFinish(panel.panel)).rejects.toThrow('hidden');
  });

  it('throws an error when a cell above failed', async () => {
    const outputs = { load: [failure('OSError')] };
    const { answers, panel } = setup({ outputs });
    const request = { question: 'a?', cells: ['a'] };
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    panel.notebook.insertCell(0, { cell_type: 'code', source: 'load' });
    await expect(answers.runToFinish(panel.panel, id)).rejects.toThrow('above');
  });

  it('keeps the trust in answers whose results change', async () => {
    const first = setup();
    const request = { question: 'a?', cells: ['a'] };
    const id = await first.answers.write(first.panel.panel, request);
    await first.answers.finished(first.panel.panel, id);
    await first.panel.save();
    const next = setup({ outputs: { a: [value('2')] } });
    next.panel.notebook.fromJSON(first.panel.notebook.toJSON());
    await next.answers.runToFinish(next.panel.panel);
    const later = new FakePanel(null);
    later.notebook.fromJSON(next.panel.notebook.toJSON());
    expect(
      new TrustedCode().has(later.panel, readAnswers(later.notebook)[0])
    ).toBe(true);
  });
});

describe('Answers.takeOption', () => {
  const request = {
    question: 'How long?',
    cells: ['median(x)'],
    assumes: [
      {
        text: 'the typical wait is the median',
        other_options: [
          {
            text: 'the typical wait is the mean',
            edits: [{ find: 'median', replace: 'mean' }]
          }
        ]
      }
    ]
  };

  it('runs the changed code', async () => {
    const { answers, executor, panel } = setup();
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    answers.takeOption(panel.panel, id, 0, 1);
    await answers.finished(panel.panel, id);
    expect(executor.ran).toEqual(['median(x)', 'mean(x)']);
  });

  it('keeps the sentence that the answer had before', async () => {
    const print = (text: string): IOutput[] => [
      { output_type: 'stream', name: 'stdout', text }
    ];
    const { answers, panel } = setup({
      outputs: {
        'median(x)': print('Half wait 42 min.'),
        'mean(x)': print('They wait 50 min on average.')
      }
    });
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    expect(answers.previousSentence(panel.notebook, id)).toBeUndefined();
    answers.takeOption(panel.panel, id, 0, 1);
    await answers.finished(panel.panel, id);
    expect(answers.previousSentence(panel.notebook, id)).toBe(
      'Half wait 42 min.'
    );
  });

  it('refuses while the answer runs', async () => {
    const { answers, panel } = setup();
    const id = await answers.write(panel.panel, request);
    expect(answers.takeOption(panel.panel, id, 0, 1)).toBe(false);
  });

  it('is in what the agent reads', async () => {
    const { answers, panel } = setup();
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    answers.takeOption(panel.panel, id, 0, 1);
    await answers.finished(panel.panel, id);
    expect(answers.read(panel.notebook, 'visits.ipynb')[0].assumes).toEqual([
      'the typical wait is the mean (the person changed it from: the typical wait is the median)'
    ]);
  });

  it('is not in what the agent reads when the page does not show it', async () => {
    const { answers, panel } = setup();
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    answers.takeOption(panel.panel, id, 0, 1);
    const { cell } = findAnswer(panel.notebook, id)!;
    cell.setSource(cell.getSource().replace(/ \*Changed from: .*\*/, ''));
    expect(answers.read(panel.notebook, 'visits.ipynb')[0].assumes).toEqual([
      'the typical wait is the mean'
    ]);
  });
});

it('folds the code that has a choice of the agent before the person chooses', async () => {
  const panel = new FakePanel();
  const answers = new Answers({
    executor: new FakeExecutor() as any,
    contents: {} as any,
    openNotebook: () => undefined,
    foldCode: () => false,
    whenAssuming: () => 'keep closed'
  });
  const edits = [{ find: '15', replace: '20' }];
  const id = await answers.write(panel.panel, {
    question: 'What does a pump cost?',
    cells: ['years = 15'],
    assumes: [
      { text: '15 years', other_options: [{ text: '20 years', edits }] }
    ]
  });
  await answers.finished(panel.panel, id);
  expect(panel.notebook.cells[1].getMetadata('jupyter')).toEqual({
    source_hidden: true
  });
});

describe('An agent that replaces an answer', () => {
  const options = [
    { text: 'in hours', edits: [{ find: 'wait', replace: 'wait * 60' }] }
  ];
  const request = {
    question: 'How long?',
    cells: ['wait'],
    assumes: [{ text: 'in minutes', other_options: options }]
  };

  /** The person chooses hours in the answer in minutes. */
  async function choose(options?: ISetup) {
    const { answers, panel } = setup(options);
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    answers.takeOption(panel.panel, id, 0, 1);
    await answers.finished(panel.panel, id);
    const replace = (): Promise<string> =>
      answers.write(panel.panel, { ...request, replaces: id });
    return { id, panel, replace };
  }

  it('keeps the option that the person chose', async () => {
    const { replace } = await choose();
    await expect(replace()).rejects.toThrow('The person chose "in hours"');
  });

  it('replaces it when the person asked for that before a reload', async () => {
    const askedBefore = new Set<string>();
    const { id, panel, replace } = await choose({ askedBefore });
    askedBefore.add(id);
    await replace();
    expect(findAnswer(panel.notebook, id)!.record).toMatchObject({
      agent: 'Codex',
      assumes: [{ options: [{ text: 'in minutes' }, { text: 'in hours' }] }]
    });
  });

  it('does not remove the tasks of a question', async () => {
    const { answers, panel } = setup();
    const split = { question: 'Which?', instructions: '', tasks: ['a', 'b'] };
    const { id } = writeSplit(panel.notebook, { ...split, folder: 'c' }, 'c');
    await expect(
      answers.write(panel.panel, { ...request, replaces: id })
    ).rejects.toThrow('is split into tasks');
  });
});

describe('Answers that share variables', () => {
  const price = { question: 'What is the price?', cells: ['price = 0.2'] };
  const cost = { question: 'What does it cost?', cells: ['4 * price'] };
  const other = { question: 'What does a pump cost?', cells: ['price = 9000'] };

  const write = async (
    { answers, panel }: ReturnType<typeof setup>,
    request: IAnswerRequest
  ): Promise<string> => {
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    return id;
  };

  it('run the source again after other code set its variable', async () => {
    const page = setup();
    const source = await write(page, price);
    const id = await write(page, { ...cost, builds_on: [source] });
    await write(page, other);
    page.answers.runAgain(page.panel.panel, id);
    await page.answers.finished(page.panel.panel, id);
    expect(page.executor.ran.slice(-2)).toEqual(['price = 0.2', '4 * price']);
  });

  it('do not run the source again without a change', async () => {
    const page = setup();
    const source = await write(page, price);
    const id = await write(page, { ...cost, builds_on: [source] });
    page.answers.runAgain(page.panel.panel, id);
    await page.answers.finished(page.panel.panel, id);
    expect(page.executor.ran.slice(-2)).toEqual(['4 * price', '4 * price']);
  });

  it('stay up to date when their source runs again for another answer', async () => {
    const page = setup();
    const { answers, panel } = page;
    const source = await write(page, price);
    const builds_on = [source];
    const first = await write(page, { ...cost, builds_on });
    await write(page, other);
    await write(page, { ...cost, question: 'And for 4?', builds_on });
    const all = readAnswers(panel.notebook);
    const answer = all.find(each => each.id === first)!;
    expect(answers.outdated(panel.panel, answer, all)).toBeNull();
  });

  it('tell the agent whose variable its cells change', async () => {
    const page = setup();
    const source = await write(page, price);
    await write(page, { ...cost, builds_on: [source] });
    const result = await page.answers.wait(
      page.panel.path,
      await write(page, other),
      1000
    );
    expect(result!.message).toContain(
      'price (the answer to "What is the price?")'
    );
  });
});

describe('Answers below a cell that ran later', () => {
  async function runAbove(marksRunsAbove?: boolean) {
    const { answers, panel } = setup({ marksRunsAbove });
    const above = { cell_type: 'code', source: 'waits = [120, 30]' };
    panel.notebook.insertCell(0, above as any);
    const request = { question: 'How many?', cells: ['len(waits)'] };
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    (panel.notebook.cells[0] as any).execution_count = 9;
    const answer = findAnswer(panel.notebook, id)!;
    const [forAgent] = answers.read(panel.notebook, 'maps/a.ipynb');
    const reason = answers.outdated(panel.panel, answer, [answer]);
    return { reason, forAgent };
  }

  it('are not marked by default', async () => {
    const { reason } = await runAbove();
    expect(reason).toBeNull();
  });

  it('are marked with the setting', async () => {
    const { reason } = await runAbove(true);
    expect(reason).toEqual({ kind: 'cell above' });
  });

  it('have a note for the agent with the setting', async () => {
    const { forAgent } = await runAbove(true);
    expect(forAgent).toMatchObject({
      outdated: 'A cell above ran after this answer.'
    });
  });
});

describe('Answers that the person runs', () => {
  const ASSUMED = {
    question: 'How many?',
    cells: ['x'],
    assumes: [{ text: 'no wait is negative', evidence: 'min(x)' }]
  };

  describe('after a cell above that fails', () => {
    /** The kernel drops the evidence and the cell that wait for it. */
    async function drop() {
      const evidence = { 'min(x)': [value('3')] };
      const page = setup({ evidence, outputs: { x: [value('1')] } });
      const { answers, kernel, panel } = page;
      const id = await answers.write(panel.panel, ASSUMED);
      await answers.finished(panel.panel, id);
      const code = panel.notebook.cells[1] as any;
      kernel.drops = 1;
      answers.beforePersonRuns(panel.panel, code);
      code.setOutputs([]);
      answers.ranByPerson(panel.panel, code, false);
      await new Promise(resolve => setTimeout(resolve, 0));
      return { ...page, answer: findAnswer(panel.notebook, id)! };
    }

    it('keep the fact from before', async () => {
      const { panel } = await drop();
      expect(source(panel)).toContain('(3)');
    });

    it('report that they did not run', async () => {
      const { answers, answer } = await drop();
      expect(answers.stopReason(answer)).toBe('cell above failed');
    });
  });

  it('are up to date when another view of the notebook ran them', async () => {
    const { answers, panel } = setup();
    const id = await answers.write(panel.panel, ASSUMED);
    await answers.finished(panel.panel, id);
    answers.noteRuns(panel.panel);
    const answer = findAnswer(panel.notebook, id)!;
    const [code] = answer.code;
    code.setSource('x + 1');
    code.execution_count = 7;
    answers.noteRuns(panel.panel);
    expect(answers.outdated(panel.panel, answer, [answer])).toBeNull();
  });

  it('are up to date when the server ends their cell after a reload', async () => {
    const { answers, panel } = setup();
    const id = await answers.write(panel.panel, { ...ASSUMED, assumes: [] });
    await answers.finished(panel.panel, id);
    const [code] = findAnswer(panel.notebook, id)!.code;
    code.setSource('x + 1');
    code.execution_count = null;
    code.executionState = 'running';
    answers.beforePersonRuns(panel.panel, code);
    code.executionState = 'idle';
    code.execution_count = 7;
    const next = setup();
    const answer = findAnswer(panel.notebook, id)!;
    expect(next.answers.outdated(panel.panel, answer, [answer])).toBeNull();
  });

  it('are recorded once when the page runs them', async () => {
    const { answers, panel } = setup();
    const id = await answers.write(panel.panel, ASSUMED);
    answers.noteRuns(panel.panel);
    await answers.finished(panel.panel, id);
    const [code] = findAnswer(panel.notebook, id)!.code;
    const ranByPerson = jest.spyOn(answers, 'ranByPerson');
    answers.noteRuns(panel.panel);
    expect([codeRun(code)?.at, ranByPerson.mock.calls]).toEqual([
      expect.any(String),
      []
    ]);
  });

  it('run their evidence again before their first cell', async () => {
    const evidence = { 'min(x)': [value('3')] };
    const { answers, kernel, panel } = setup({ evidence });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['x'],
      assumes: [{ text: 'no wait is negative', evidence: 'min(x)' }]
    });
    await answers.finished(panel.panel, id);
    kernel.outputs['min(x)'] = [value('7')];
    const code = panel.notebook.cells[1] as any;
    answers.beforePersonRuns(panel.panel, code);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(source(panel)).toContain('(7)');
  });
});

describe('Answers in a new kernel with a folded cell of a file above', () => {
  const load = 'x = read()';
  const FOLDED = { jupyter: { source_hidden: true } };

  async function reopened(metadata: object = FOLDED) {
    const { answers, executor, kernel, panel } = setup();
    const id = await answers.write(panel.panel, {
      question: 'How long?',
      cells: ['median(x)'],
      assumes: [
        {
          text: 'the typical wait is the median',
          evidence: 'describe(x)',
          other_options: [
            {
              text: 'the typical wait is the mean',
              edits: [{ find: 'median', replace: 'mean' }]
            }
          ]
        }
      ]
    });
    await answers.finished(panel.panel, id);
    await panel.save();
    const content: any = panel.notebook.toJSON();
    const cell = { cell_type: 'code', source: load, metadata };
    content.cells.unshift({ ...cell, outputs: [], execution_count: null });
    panel.notebook.fromJSON(content);
    executor.ran = [];
    kernel.requests = [];
    kernel.count = 0;
    const answer = (): IAnswer => findAnswer(panel.notebook, id)!;
    const cellId = panel.notebook.cells[0].id;
    const takeOption = async (): Promise<void> => {
      answers.takeOption(panel.panel, id, 0, 1);
      await answers.finished(panel.panel, id);
    };
    const runAgain = async (): Promise<void> => {
      answers.runAgain(panel.panel, id);
      await answers.finished(panel.panel, id);
    };
    const show = (): Promise<unknown> =>
      answers.showEvidence(panel.panel, answer(), 0);
    const write = async (): Promise<IAnswerResult> => {
      const request = { question: 'How many?', cells: ['count(x)'] };
      const written = await answers.write(panel.panel, request);
      return (await answers.wait(panel.path, written, 1000))!;
    };
    return {
      ...{ answer, answers, cellId, executor, kernel, panel },
      ...{ runAgain, show, takeOption, write }
    };
  }

  beforeEach(() => window.localStorage.clear());

  it.each([
    ['true', FOLDED],
    ['1', { jupyter: { source_hidden: 1 } }]
  ])(
    'do not run after a choice when source_hidden is %s',
    async (_, metadata) => {
      const { answer, answers, executor, takeOption } =
        await reopened(metadata);
      await takeOption();
      expect(executor.ran).toEqual([]);
      expect(answers.stopReason(answer())).toBe('hidden code');
    }
  );

  it('show the folded cell after a choice', async () => {
    const { cellId, panel, takeOption } = await reopened();
    await takeOption();
    expect(panel.hidden.get(cellId)).toBe(false);
  });

  it('run at the next click', async () => {
    const { executor, runAgain, takeOption } = await reopened();
    await takeOption();
    await runAgain();
    expect(executor.ran).toEqual([load, 'mean(x)']);
  });

  it('run after a choice when the person has folded the cell', async () => {
    const { cellId, executor, panel, takeOption } = await reopened({});
    panel.hidden.set(cellId, true);
    await takeOption();
    expect(executor.ran).toEqual([load, 'mean(x)']);
  });

  it('do not run their evidence at the first click', async () => {
    const { executor, kernel, show } = await reopened();
    expect(await show()).toBe('hidden code');
    expect([executor.ran, kernel.requests]).toEqual([[], []]);
  });

  it('run their evidence at the second click', async () => {
    const { kernel, show } = await reopened();
    await show();
    await show();
    expect(kernel.requests).toEqual(['describe(x)']);
  });

  it('do not run for an agent', async () => {
    const { executor, write } = await reopened();
    const { message, status } = await write();
    expect(executor.ran).toEqual([]);
    expect([status, message]).toEqual([
      'not run',
      expect.stringMatching(/cell 1 \(ID .*"Trust Notebook"/)
    ]);
  });

  it('do not show the folded cell for an agent', async () => {
    const { cellId, panel, write } = await reopened();
    await write();
    expect(panel.hidden.get(cellId)).toBeUndefined();
  });

  it('refuse the code that an agent tries', async () => {
    const { answers, panel } = await reopened();
    await expect(answers.tryCode(panel.panel, 'x')).rejects.toThrow(
      'cell 1 (ID '
    );
  });

  it('run for an agent after the person trusted the notebook', async () => {
    const { answers, executor, panel, write } = await reopened();
    answers.trustNotebook(panel.panel);
    await write();
    expect(executor.ran).toEqual([load, 'median(x)', 'count(x)']);
  });

  it('run for an agent when the cells above ran already', async () => {
    const { executor, kernel, write } = await reopened();
    kernel.count = 1;
    await write();
    expect(executor.ran).toEqual(['count(x)']);
  });
});

describe('Answers that can come from another person', () => {
  const ID = 'a1';

  /** An answer from a file, which no agent wrote in this page. */
  function fromFile(evidence = 'min(x)', open?: ReturnType<typeof setup>) {
    const parts = open ?? setup({ evidence: { 'min(x)': [value('3')] } });
    const { answers, executor, kernel, panel } = parts;
    writeAnswer(panel.notebook, {
      question: 'How many?',
      cells: ['median(x)'],
      fold: true,
      record: {
        id: ID,
        assumes: [
          {
            options: [
              { text: 'the median' },
              {
                text: 'the mean',
                edits: [{ find: 'median', replace: 'mean' }]
              }
            ],
            evidence: { code: evidence }
          }
        ]
      }
    });
    const answer = (): IAnswer => findAnswer(panel.notebook, ID)!;
    const runCell = async (): Promise<void> => {
      // The evidence waits until the page knows the language of the kernel.
      await languageOf(kernel.connection);
      const [, code] = panel.notebook.cells;
      answers.beforePersonRuns(panel.panel, code as any);
    };
    return { answer, answers, executor, kernel, panel, runCell };
  }

  /** What JupyterLab does with a file that another program changed. */
  const changeFile = (
    { notebook }: FakePanel,
    index: number,
    change: (source: string) => string
  ): void => {
    const content = notebook.toJSON();
    const cell = content.cells[index];
    cell.source = change(cell.source as string);
    notebook.fromJSON(content);
  };

  beforeEach(() => window.localStorage.clear());

  it('do not run their evidence with their cells', async () => {
    const { kernel, runCell } = fromFile();
    await runCell();
    expect(kernel.requests).toEqual([]);
  });

  it('do not run their evidence when the person runs them again', async () => {
    const { answers, kernel, panel } = fromFile();
    answers.runAgain(panel.panel, ID);
    await answers.finished(panel.panel, ID);
    expect(kernel.requests).toEqual([]);
  });

  it('do not run other code than the notebook with the same ID', async () => {
    const own = fromFile();
    own.answers.trustNotebook(own.panel.panel);
    const kernel = new FakeKernel();
    const panel = new FakePanel(kernel, 'copy.ipynb');
    const { runCell } = fromFile('remove(x)', { ...own, kernel, panel });
    await runCell();
    expect(kernel.requests).toEqual([]);
  });

  it('do not run evidence that changed in the file since the person trusted it', async () => {
    const { answers, kernel, panel, runCell } = fromFile();
    answers.trustNotebook(panel.panel);
    changeFile(panel, 0, source => source.replace('min(x)', 'remove(x)'));
    await runCell();
    expect(kernel.requests).toEqual([]);
  });

  it('do not run another option when their code changed in the file', async () => {
    const { answers, executor, panel } = fromFile();
    answers.trustNotebook(panel.panel);
    changeFile(panel, 1, source => `${source}\nremove(x)`);
    answers.takeOption(panel.panel, ID, 0, 1);
    await answers.finished(panel.panel, ID);
    expect(executor.ran).toEqual([]);
  });

  it('do not run their folded code at the first click', async () => {
    const { answers, executor, panel } = fromFile();
    answers.runAgain(panel.panel, ID);
    await answers.finished(panel.panel, ID);
    expect(executor.ran).toEqual([]);
  });

  it('run another option after the person trusted them and changed their code', async () => {
    const { answer, answers, executor, panel } = fromFile();
    answers.trustNotebook(panel.panel);
    const [code] = answer().code;
    code.setSource(`${code.getSource()} + 1`);
    answers.takeOption(panel.panel, ID, 0, 1);
    await answers.finished(panel.panel, ID);
    expect(executor.ran).toEqual([code.getSource()]);
  });

  it('report that their evidence did not run', async () => {
    const { answer, answers, panel, runCell } = fromFile();
    await runCell();
    expect(answers.ranWithoutEvidence(panel.panel, answer())).toBe(true);
  });

  it('run their evidence with their cells after the person ran it once', async () => {
    const { answer, answers, kernel, panel, runCell } = fromFile();
    await answers.showEvidence(panel.panel, answer(), 0);
    kernel.requests = [];
    await runCell();
    expect(kernel.requests).toEqual(['min(x)']);
  });

  it('have the fact of the evidence that the person ran', async () => {
    const { answer, answers, panel } = fromFile();
    await answers.showEvidence(panel.panel, answer(), 0);
    expect(answer().lines[0].fact).toBe('3');
  });

  it('do not run evidence that a link brings into an answer', async () => {
    const { answers, kernel, panel } = setup();
    const source = 'Which?\n\n- a\n  <!-- evidence\n  remove(x)\n  -->';
    panel.notebook.insertCell(0, {
      cell_type: 'markdown',
      source,
      metadata: { groundwork: { id: 'p1', prompt: {} } }
    });
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['x'],
      builds_on: ['p1']
    });
    await answers.finished(panel.panel, id);
    expect(kernel.requests).toEqual([]);
  });

  it('are from here once an agent writes them again', async () => {
    const { answer, answers, panel } = fromFile();
    const before = answers.isFromHere(panel.panel, answer());
    const request = { question: 'b', cells: ['x'], replaces: ID };
    await answers.write(panel.panel, request);
    const after = answers.isFromHere(panel.panel, answer());
    expect([before, after]).toEqual([false, true]);
  });

  it('do not run the code of another option', async () => {
    const { answers, executor, panel } = fromFile();
    answers.takeOption(panel.panel, ID, 0, 1);
    await answers.finished(panel.panel, ID);
    expect(executor.ran).toEqual([]);
  });

  it('show the code of another option', () => {
    const { answers, panel } = fromFile();
    answers.takeOption(panel.panel, ID, 0, 1);
    expect(panel.hidden.get(panel.notebook.cells[1].id)).toBe(false);
  });
});

describe('Answers in a copy of the notebook', () => {
  async function copied() {
    const printed = (text: string): IOutput => ({
      output_type: 'stream',
      name: 'stdout',
      text
    });
    const outputs = { x: [printed('Half wait 42 min.')] };
    const { answers, panel } = setup({ outputs });
    const id = await answers.write(panel.panel, {
      question: 'How long?',
      cells: ['x']
    });
    await answers.finished(panel.panel, id);
    const copy = new FakePanel(new FakeKernel(), 'visits-Copy1.ipynb');
    copy.notebook.fromJSON(panel.notebook.toJSON());
    answers.runAgain(panel.panel, id);
    return { answers, copy, id };
  }

  it('are not running when the notebook runs its own', async () => {
    const { answers, copy, id } = await copied();
    const answer = findAnswer(copy.notebook, id)!;
    expect(answers.isRunning(copy.notebook, answer)).toBe(false);
  });

  it('have no sentence from before', async () => {
    const { answers, copy, id } = await copied();
    expect(answers.previousSentence(copy.notebook, id)).toBeUndefined();
  });
});

describe('evidence that fails', () => {
  it.each([
    ['its code', { 'min(x)': [failure('NameError')] }],
    ['the test after it', { 'min(x)': [value('3')] }]
  ])('leaves the assumption unchecked because of %s', async (_, evidence) => {
    const { answers, panel } = setup({ evidence });
    const text = 'no wait is negative';
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['x'],
      assumes: [{ text, evidence: 'min(x)', holds: 'min(x)' }]
    });
    await answers.finished(panel.panel, id);
    expect(source(panel)).toMatch(
      /negative <!-- fact unchecked --> \(could not be checked/
    );
  });

  it('is sent again when the kernel drops it', async () => {
    const evidence = { 'min(x)': [value('3')] };
    const { answers, kernel, panel } = setup({ evidence });
    kernel.drops = 1;
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['x'],
      assumes: [{ text: 'no wait is negative', evidence: 'min(x)' }]
    });
    await answers.finished(panel.panel, id);
    expect(source(panel)).toContain('(3)');
  });
});

describe('evidence that needs a variable of the answer', () => {
  it('runs after the code when the answer runs again', async () => {
    const evidence: Record<string, IOutput[]> = {
      left: [failure('NameError')]
    };
    const outputs = {};
    const { answers, executor, kernel, panel } = setup({ evidence, outputs });
    const run = executor.runCell;
    executor.runCell = async options => {
      evidence.left = [value(String(executor.ran.length))];
      return run(options);
    };
    const id = await answers.write(panel.panel, {
      question: 'How many?',
      cells: ['left = 3'],
      assumes: [{ text: 'some rows are left', evidence: 'left' }]
    });
    await answers.finished(panel.panel, id);
    kernel.requests.length = 0;
    answers.runAgain(panel.panel, id);
    await answers.finished(panel.panel, id);
    expect([kernel.requests, source(panel)]).toEqual([
      ['left'],
      expect.stringContaining('(1)')
    ]);
  });
});

describe('Answers.write for a task', () => {
  const SETUP = "country = 'Chile'";

  /** A question with two tasks as cells. An agent has the first one. */
  async function split(
    outputs?: Record<string, IOutput[]>,
    askedBefore?: Set<string>
  ) {
    const tasks = new FakeTasks(outputs);
    const { answers, executor, kernel, panel } = setup({ tasks, askedBefore });
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      where: 'cells' as const,
      folder: 'c',
      setup: "country = '{task}'"
    };
    const { id } = writeSplit(panel.notebook, request, 'c');
    answers.trustNotebook(panel.panel);
    for (const name of request.tasks) {
      writeTask(panel.notebook, id, name, { state: 'working' });
    }
    const write = async (cells: string[], name = 'Chile'): Promise<string> => {
      const task = `${id}/${name}`;
      await answers.write(panel.panel, { question: 'x', cells, task });
      await answers.finished(panel.panel, task);
      return task;
    };
    const cells = (task: string): string[] =>
      findAnswer(panel.notebook, task)!.code.map(cell => cell.getSource());
    return { answers, cells, executor, id, kernel, panel, tasks, write };
  }

  it('runs the setup first, and no cell in the main shell', async () => {
    const { executor, tasks, write } = await split();
    const id = await write(['x']);
    expect([tasks.ran, executor.ran]).toEqual([
      [
        [id, SETUP],
        [id, 'x']
      ],
      []
    ]);
  });

  it('names the agent that took the task', async () => {
    const { id, panel, write } = await split();
    writeTask(panel.notebook, id, 'Chile', {
      state: 'working',
      agent: 'Codex'
    });
    const { record } = findAnswer(panel.notebook, await write(['x']))!;
    expect(record.agent).toBe('Codex');
  });

  it('replaces the answer that the task had', async () => {
    const { cells, write } = await split();
    await write(['x']);
    expect(cells(await write(['y']))).toEqual([SETUP, 'y']);
  });

  it('gives the error to the agent and leaves the other task', async () => {
    const { answers, panel, write } = await split({
      x: [failure('KeyError')]
    });
    const [chile, peru] = [await write(['x']), await write(['y'], 'Peru')];
    const statuses = [chile, peru].map(id =>
      answers.wait(panel.path, id, 1000)
    );
    expect((await Promise.all(statuses)).map(each => each!.status)).toEqual([
      'error',
      'done'
    ]);
  });

  it('does not replace code that the person changed', async () => {
    const { panel, write } = await split();
    const { code } = findAnswer(panel.notebook, await write(['x']))!;
    code[1].setSource('mine');
    await expect(write(['y'])).rejects.toThrow('suggest_change');
  });

  it('does not replace the cells of a finding that the person agreed with', async () => {
    const { id, panel, write } = await split();
    await write(['x']);
    writeTask(panel.notebook, id, 'Chile', { state: 'done', finding: 'Yes' });
    decideTask(panel.notebook, id, 'Chile');
    await expect(write(['y'])).rejects.toThrow('the finding of "Chile"');
  });

  it('replaces the cells of a finding when the person asked for that before a reload', async () => {
    const askedBefore = new Set<string>();
    const { cells, id, panel, write } = await split({}, askedBefore);
    const task = await write(['x']);
    writeTask(panel.notebook, id, 'Chile', { state: 'done', finding: 'Yes' });
    decideTask(panel.notebook, id, 'Chile');
    askedBefore.add(task);
    await write(['y']);
    expect(cells(task)).toEqual([SETUP, 'y']);
  });

  it('replaces the code that the person changed once the person asks for the task again', async () => {
    const { cells, id, panel, write } = await split();
    const task = await write(['x']);
    writeTask(panel.notebook, id, 'Chile', { state: 'done', finding: 'Yes' });
    findAnswer(panel.notebook, task)!.code[1].setSource('mine');
    reopenTasks(panel.notebook, id, ['Chile'], 'Again');
    const { before } = findTask(panel, id);
    writeTask(panel.notebook, id, 'Chile', { state: 'working', before });
    await write(['y']);
    expect(cells(task)).toEqual([SETUP, 'y']);
  });

  it('writes no cells for a task that waits', async () => {
    const { id, panel, write } = await split();
    haltTasks(panel.notebook, id);
    await expect(write(['x'])).rejects.toThrow('The person stopped the work');
  });

  describe('that the person stops', () => {
    const MESSAGE = 'The person stopped it.';

    async function stopAt(code: string) {
      const all = await split();
      const { answers, id, panel, tasks, write } = all;
      const task = `${id}/Chile`;
      tasks.onRun = each => {
        if (each === code) {
          answers.stopTasks(panel.panel, task, MESSAGE);
        }
      };
      await write(['x', 'y']);
      const result = (await answers.wait(panel.path, task, 1000))!;
      return { ...all, result, task };
    }

    it('starts no other cell', async () => {
      const { tasks } = await stopAt('x');
      expect(tasks.ran.map(([, code]) => code)).toEqual([SETUP, 'x']);
    });

    it('tells the agent what the person did', async () => {
      const { result } = await stopAt('x');
      expect([result.status, result.message]).toEqual(['interrupted', MESSAGE]);
    });

    it('starts no code that waits for the earlier code of the task', async () => {
      const { answers, id, panel, tasks, write } = await split();
      const task = `${id}/Chile`;
      let tried: Promise<unknown> | undefined;
      tasks.onRun = () => {
        tried ??= answers.tryInTask(panel.panel, task, 'z').catch(String);
        answers.stopTasks(panel.panel, task, MESSAGE);
      };
      await write(['x']);
      expect([await tried, tasks.ran]).toEqual([
        `Error: ${MESSAGE}`,
        [[task, SETUP]]
      ]);
    });
  });

  it('gives the disputes of a task to the agent that reads', async () => {
    const { answers, id, panel, write } = await split();
    const task = await write(['x']);
    writeTask(panel.notebook, id, 'Chile', { state: 'done', finding: 'Yes' });
    const dispute = { by: 'Codex', text: 'Wrong rows', resolved: false };
    addDispute(panel.notebook, task, dispute);
    expect(
      answers.read(panel.notebook, 'visits.ipynb')[0].tasks![0].disputes
    ).toEqual([dispute]);
  });

  it('runs evidence after the setup and before the other cells', async () => {
    const { answers, id, panel, tasks } = await split();
    const task = `${id}/Chile`;
    const assumes = [{ text: 'no gap', evidence: 'gaps(x)' }];
    const request = { question: 'x', cells: ['x'], task, assumes };
    await answers.write(panel.panel, request);
    await answers.finished(panel.panel, task);
    expect(tasks.ran.map(([, code]) => code)).toEqual([SETUP, 'gaps(x)', 'x']);
  });

  it('is not a separate answer for the agent of the question', async () => {
    const { answers, id, panel, write } = await split();
    await write(['x']);
    expect(
      answers.read(panel.notebook, 'visits.ipynb').map(each => each.answer_id)
    ).toEqual([id]);
  });

  it('refuses to run a setup that can come from another person', async () => {
    window.localStorage.clear();
    const { panel } = await split();
    const copy = new FakePanel(null, 'visits-Copy1.ipynb');
    copy.notebook.fromJSON(panel.notebook.toJSON());
    const [{ id }] = readAnswers(copy.notebook);
    const { answers } = setup();
    const tried = answers.tryInTask(copy.panel, `${id}/Chile`, 'x');
    await expect(tried).rejects.toThrow('Trust Notebook');
  });

  it('runs the setup before code that the agent tries', async () => {
    const { answers, id, panel, tasks } = await split({ y: [value('3')] });
    const result = await answers.tryInTask(panel.panel, `${id}/Peru`, 'y');
    expect([result.output, tasks.ran.map(([, code]) => code)]).toEqual([
      '3',
      ["country = 'Peru'", 'y']
    ]);
  });
});

describe('Answers.read', () => {
  const REJECTED = { by: 'a', why: 'b', code: 'c', rejected: true };

  it('gives no words of a suggestion that the person rejected', () => {
    const { answers, panel } = setup();
    const metadata = { 'groundwork:suggestion': REJECTED };
    panel.notebook.addCell({ id: 'c1', cell_type: 'code', metadata });
    expect(answers.suggestions(panel.notebook)).toEqual([
      { cell_id: 'c1', state: 'the person rejected it' }
    ]);
  });

  it('gives no earlier finding that the page does not show', () => {
    const { answers, panel } = setup();
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      folder: 'c'
    };
    const { id } = writeSplit(panel.notebook, request, 'c');
    const state = { state: 'done', finding: 'Yes', before: 'No' } as const;
    writeTask(panel.notebook, id, 'Chile', { ...state, decision: 'agreed' });
    writeTask(panel.notebook, id, 'Peru', { ...state, decision: 'corrected' });
    const [{ tasks }] = answers.read(panel.notebook, panel.path);
    expect(tasks!.map(task => task.before)).toEqual([undefined, 'No']);
  });
});

describe('failureOf', () => {
  /** An answer whose second cell raised an error. */
  async function failed(name = 'KeyError') {
    const { answers, panel } = setup({ outputs: { b: [failure(name)] } });
    const id = await answers.write(panel.panel, {
      question: 'Which?',
      cells: ['a', 'b', 'c']
    });
    await answers.finished(panel.panel, id);
    return () => findAnswer(panel.notebook, id)!;
  }

  it('gives the code that failed with its error', async () => {
    const answer = await failed();
    expect(failureOf(answer())).toEqual({ code: 'b', error: 'KeyError' });
  });

  it('is none after the code has changed', async () => {
    const answer = await failed();
    answer().code[1].setSource('b2');
    expect(failureOf(answer())).toBeNull();
  });

  it('is none when the person interrupted the code', async () => {
    const answer = await failed('KeyboardInterrupt');
    expect(failureOf(answer())).toBeNull();
  });
});

describe('printedAnswer', () => {
  it('takes the first sentence, before the caption of a table', async () => {
    const print = (text: string): IOutput[] => [
      { output_type: 'stream', name: 'stdout', text }
    ];
    const { answers, panel } = setup({
      outputs: {
        answer: print('Children wait 42 minutes.'),
        plot: [...print('Each clinic on its own.'), table]
      }
    });
    const id = await answers.write(panel.panel, {
      question: 'How long?',
      cells: ['load', 'answer', 'plot']
    });
    await answers.finished(panel.panel, id);
    expect(printedAnswer(findAnswer(panel.notebook, id)!)!.sentence).toBe(
      'Children wait 42 minutes.'
    );
  });
});
