import type { ISharedCodeCell } from '@jupyter/ydoc';
import { YNotebook } from '@jupyter/ydoc';
import type { IOutput } from '@jupyterlab/nbformat';

import './silenceYjsWarning';
import type { IAnswerResult, WhenAssuming } from '../answers';
import { Answers, failureOf, lacksVariable, printedAnswer } from '../answers';
import type { IAnswer } from '../cells';
import {
  addDispute,
  codeRun,
  findAnswer,
  normalizeAnswers,
  questionRun,
  writeAnswer
} from '../cells';
import {
  decideTask,
  haltTasks,
  taskNamed,
  reopenTasks,
  stateOf,
  undoTask,
  writeOptions,
  writeTask,
  writeSplit
} from '../tasks';
import type { IAnswerRequest } from '../request';
import { StuckError } from '../stuck';
import type { Reports } from './fakes';
import {
  changeElsewhere,
  contentFor,
  failure,
  FakeExecutor,
  FakeKernel,
  FakePanel,
  FakeServerExecutor,
  FakeTasks,
  printed,
  unknownName,
  value
} from './fakes';

interface ISetup {
  executor?: FakeServerExecutor;
  outputs?: Record<string, IOutput[]>;
  open?: Record<string, FakePanel>;
  files?: Record<string, unknown>;
  tasks?: FakeTasks;
  marksRunsAbove?: boolean;
  whenAssuming?: WhenAssuming;
  /** The answers that the person asked to change before a reload of the page. */
  askedBefore?: Set<string>;
}

function setup({
  executor: server,
  outputs,
  open,
  files,
  tasks,
  marksRunsAbove,
  whenAssuming,
  askedBefore
}: ISetup = {}) {
  const executor = new FakeExecutor(outputs);
  const kernel = new FakeKernel();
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
    whenAssuming: whenAssuming && (() => whenAssuming),
    openRequest: (_, id) =>
      hasChat && askedBefore?.has(id) ? { agent: 'Codex' } : undefined,
    loadChat: async () => {
      hasChat = true;
    },
    tasks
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

  describe('with evidence', () => {
    const text = 'no wait is negative';
    const CHECK = `print('${text}:', end=' ')\ncheck`;
    const edits = [{ find: 'x', replace: 'abs(x)' }];
    const other_options = [{ text: 'the sign is a typing error', edits }];
    const request = {
      question: 'How many?',
      cells: ['x'],
      assumes: [{ text, evidence: 'check', other_options }]
    };

    async function written(check: IOutput, whenAssuming?: WhenAssuming) {
      const page = setup({ outputs: { [CHECK]: [check] }, whenAssuming });
      const { answers, panel } = page;
      const id = await answers.write(panel.panel, request);
      const result = (await answers.wait(panel.path, id, 1000))!;
      return { ...page, id, result };
    }

    it('runs it before the cells of the answer', async () => {
      const { executor } = await written(printed(`${text}: True`));
      expect(executor.ran).toEqual([CHECK, 'x']);
    });

    it('tells the agent what the person sees beside the assumption', async () => {
      const { result } = await written(printed(`${text}: False (-4)`));
      expect(result.assumes).toEqual([
        { text, evidence: '-4', contradicted: true }
      ]);
    });

    it('tells the agent when the output has no line for the assumption', async () => {
      const { result } = await written(printed('-4'));
      expect(result.message).toContain(`numbers right after "${text}:"`);
    });

    it('has no message for the agent when the output has the line', async () => {
      const { result } = await written(printed(`${text}: True`));
      expect(result.message).toBeUndefined();
    });

    it('does not run the cells after evidence that failed', async () => {
      const { executor } = await written(failure('NameError'));
      expect(executor.ran).toEqual([CHECK]);
    });

    it('tells the agent why evidence cannot use a variable of its cells', async () => {
      const { result } = await written(failure('NameError'));
      expect(result.message).toContain('runs before your cells');
    });

    it('marks its cell for the agent that reads the answer', async () => {
      const { answers, panel } = await written(printed(`${text}: True`));
      const [{ cells }] = answers.read(panel.notebook, panel.path);
      expect(cells.map(({ evidence, code }) => [evidence, code])).toEqual([
        [true, CHECK],
        [undefined, 'x']
      ]);
    });

    it('runs it again with another option', async () => {
      const page = await written(printed(`${text}: True`));
      const { answers, executor, id, panel } = page;
      executor.ran = [];
      answers.takeOption(panel.panel, id, 0, 1);
      await answers.finished(panel.panel, id);
      expect(executor.ran).toEqual([CHECK, 'abs(x)']);
    });

    describe('that the person sees before the answer runs', () => {
      const ask = (check: IOutput) => written(check, 'ask first');

      it('is the only code that runs', async () => {
        const { executor } = await ask(printed(`${text}: True`));
        expect(executor.ran).toEqual([CHECK]);
      });

      it('lets the agent end its turn', async () => {
        const { result } = await ask(printed(`${text}: True`));
        expect(result.message).toContain('End your turn now');
      });

      it('has to be corrected before the agent ends its turn', async () => {
        const { result } = await ask(printed('-4'));
        expect(result.message).not.toContain('End your turn now');
      });

      it('runs again with the answer', async () => {
        const page = await ask(printed(`${text}: True`));
        const { answers, executor, id, panel } = page;
        answers.runChosen(panel.panel, id);
        await answers.finished(panel.panel, id);
        expect(executor.ran).toEqual([CHECK, CHECK, 'x']);
      });
    });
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

describe('Answers.ran', () => {
  it('is an error when only the person can let the code run', async () => {
    const { answers, panel } = setup();
    panel.kernel = null;
    const request = { question: 'How many?', cells: ['1'] };
    const id = await answers.write(panel.panel, request);
    await expect(answers.ran(panel.panel, id)).rejects.toThrow(StuckError);
  });

  it('is no error when the agent can run the code again', async () => {
    const { answers, executor, panel } = setup();
    executor.runCell = () => Promise.reject(new Error('Canceled'));
    const request = { question: 'How many?', cells: ['1'] };
    const id = await answers.write(panel.panel, request);
    await expect(answers.ran(panel.panel, id)).resolves.toBeUndefined();
  });
});

describe.each<Reports>([
  'when the cell has finished, after its reply',
  'when the server has the cell',
  'when the cell has finished, with its reply'
])('Answers whose cells the server runs, reported %s,', reports => {
  const printed: IOutput = value('42');

  async function written() {
    const outputs = { 'median(x)': [printed] };
    const executor = new FakeServerExecutor(outputs, reports);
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
    before.executor.finish();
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
    executor.finish();
    await sent();
    executor.finish();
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
    const { answers, executor, panel } = await reopened();
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    expect(executor.ran[0]).toBe(load);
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

  it('tells the agent how to run the cells above when a variable is missing', async () => {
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
    expect(result.message).toContain('run_above=true');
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

describe('Answers.write with a Markdown cell', () => {
  const text = { cell_type: 'markdown' as const, source: 'The *median*.' };

  it('runs only the code', async () => {
    const { answers, executor, panel } = setup();
    const cells = ['wait.median()', text];
    const id = await answers.write(panel.panel, { question: 'How?', cells });
    await answers.finished(panel.panel, id);
    expect(executor.ran).toEqual(['wait.median()']);
  });

  it('gives its text to an agent that reads the answer', async () => {
    const { answers, panel } = setup();
    const cells = ['wait.median()', text];
    await answers.write(panel.panel, { question: 'How?', cells });
    const [{ explanations }] = answers.read(panel.notebook, panel.path);
    expect(explanations).toEqual(['The *median*.']);
  });

  it('refuses an answer without code', async () => {
    const { answers, panel } = setup();
    await expect(
      answers.write(panel.panel, { question: 'How?', cells: [text] })
    ).rejects.toThrow('at least one code cell');
  });
});

describe('Answers.runAgain', () => {
  it('runs no other answer, even when one set a variable again', async () => {
    const { answers, executor, panel } = setup();
    const write = async (code: string, on: string[] = []): Promise<string> => {
      const request = { question: `${code}?`, cells: [code], builds_on: on };
      const id = await answers.write(panel.panel, request);
      await answers.finished(panel.panel, id);
      return id;
    };
    const cost = await write('4 * price', [await write('price = 0.2')]);
    await write('price = 9000');
    executor.ran = [];
    answers.runAgain(panel.panel, cost);
    await answers.finished(panel.panel, cost);
    expect(executor.ran).toEqual(['4 * price']);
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

  it('throws an error when a cell above failed', async () => {
    const outputs = { load: [failure('OSError')] };
    const { answers, panel } = setup({ outputs });
    const request = { question: 'a?', cells: ['a'] };
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    panel.notebook.insertCell(0, { cell_type: 'code', source: 'load' });
    await expect(answers.runToFinish(panel.panel, id)).rejects.toThrow('above');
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
    const { answers, panel } = setup({
      outputs: {
        'median(x)': [printed('Half wait 42 min.')],
        'mean(x)': [printed('They wait 50 min on average.')]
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
  const REQUEST = { question: 'How many?', cells: ['x'] };

  it('report that they did not run after a cell above that fails', async () => {
    const { answers, panel } = setup({ outputs: { x: [value('1')] } });
    const id = await answers.write(panel.panel, REQUEST);
    await answers.finished(panel.panel, id);
    const code = panel.notebook.cells[1] as any;
    answers.beforePersonRuns(panel.panel, code);
    // The kernel drops the cell, so it has no output.
    code.setOutputs([]);
    answers.ranByPerson(panel.panel, code, false);
    const answer = findAnswer(panel.notebook, id)!;
    expect(answers.stopReason(answer)).toBe('cell above failed');
  });

  it('are up to date when another view of the notebook ran them', async () => {
    const { answers, panel } = setup();
    const id = await answers.write(panel.panel, REQUEST);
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
    const id = await answers.write(panel.panel, REQUEST);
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
    const id = await answers.write(panel.panel, REQUEST);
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
});

describe('Answers in a copy of the notebook', () => {
  async function copied() {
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

  describe('below a cell that fails in a new kernel', () => {
    const stopped = async (
      run: (made: Awaited<ReturnType<typeof split>>) => Promise<unknown>
    ): Promise<void> => {
      const made = await split();
      const { executor, kernel, panel } = made;
      kernel.count = 0;
      executor.runCell = async () => false;
      panel.notebook.insertCell(0, { cell_type: 'code', source: 'load()' });
      await expect(run(made)).rejects.toThrow(StuckError);
    };

    it('shows that its agent cannot go on', () =>
      stopped(async ({ answers, panel, write }) =>
        answers.ran(panel.panel, await write(['x']))
      ));

    it('shows it for code that the agent tries', () =>
      stopped(({ answers, id, panel }) =>
        answers.tryInTask(panel.panel, `${id}/Peru`, 'y')
      ));
  });

  describe('with a setup that fails', () => {
    const outputs = { [SETUP]: [failure('KeyError')] };

    it('shows that its agent cannot go on', async () => {
      const { answers, panel, write } = await split(outputs);
      const ran = answers.ran(panel.panel, await write(['x']));
      await expect(ran).rejects.toThrow(StuckError);
    });

    it('shows it for code that the agent tries', async () => {
      const { answers, id, panel } = await split(outputs);
      const tried = answers.tryInTask(panel.panel, `${id}/Chile`, 'x');
      await expect(tried).rejects.toThrow(StuckError);
    });
  });

  it('gives no advice about the cells above when a variable is missing', async () => {
    const { answers, panel, write } = await split({ x: [unknownName('a')] });
    panel.notebook.insertCell(0, { cell_type: 'code', source: 'a = 1' });
    const result = await answers.wait(panel.path, await write(['x']), 1000);
    expect(result!.message).toBeUndefined();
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

  it('writes no cells for a task that the person took back from the agent', async () => {
    const { id, panel, write } = await split();
    writeTask(panel.notebook, id, 'Chile', { state: 'done', finding: 'Yes' });
    reopenTasks(panel.notebook, id, ['Chile'], 'Again');
    const asked = stateOf(panel.notebook, id, 'Chile')!;
    writeTask(panel.notebook, id, 'Chile', { ...asked, state: 'working' });
    undoTask(panel.notebook, id, 'Chile');
    await expect(write(['x'])).rejects.toThrow('took back the request');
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

  it('is busy only with the task whose code runs', async () => {
    const { answers, id, panel, tasks, write } = await split();
    const busy: boolean[] = [];
    tasks.onRun = () => {
      const isBusy = (name: string): boolean =>
        answers.isBusy(panel.panel, `${id}/${name}`);
      busy.push(isBusy('Chile'), isBusy('Peru'));
    };
    await write(['x']);
    expect(busy.slice(0, 2)).toEqual([true, false]);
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
    expect(tasks.ran.map(([, code]) => code)).toEqual([
      SETUP,
      "print('no gap:', end=' ')\ngaps(x)",
      'x'
    ]);
  });

  it('is not a separate answer for the agent of the question', async () => {
    const { answers, id, panel, write } = await split();
    await write(['x']);
    expect(
      answers.read(panel.notebook, 'visits.ipynb').map(each => each.answer_id)
    ).toEqual([id]);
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

  it('tells the agent of the question why a task is stuck', () => {
    const { answers, panel } = setup();
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      folder: 'c'
    };
    const { id } = writeSplit(panel.notebook, request, 'c');
    const state = { state: 'stuck', why: 'No kernel.' } as const;
    writeTask(panel.notebook, id, 'Chile', state);
    const [{ tasks }] = answers.read(panel.notebook, panel.path);
    expect(tasks![0]).toMatchObject(state);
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

  it('gives the options of the tasks without the time of the comparison', () => {
    const { answers, panel } = setup();
    const request = {
      question: 'Which?',
      instructions: '',
      tasks: ['Chile', 'Peru'],
      folder: 'c'
    };
    const { id } = writeSplit(panel.notebook, request, 'c');
    const options = [
      { text: 'mean', tasks: ['Chile'] },
      { text: 'median', tasks: ['Peru'] }
    ];
    writeOptions(panel.notebook, id, { options });
    const [answer] = answers.read(panel.notebook, panel.path);
    expect(answer.options).toEqual(options);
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

describe('lacksVariable', () => {
  /** For an answer below this code, whose own code gives this output. */
  async function lacks(output: IOutput, above = 'x = 1'): Promise<boolean> {
    const { answers, panel } = setup({ outputs: { 'sum(x)': [output] } });
    panel.notebook.insertCell(0, { cell_type: 'code', source: above });
    const id = await answers.write(panel.panel, {
      question: 'How long?',
      cells: ['sum(x)']
    });
    await answers.finished(panel.panel, id);
    return lacksVariable(panel.notebook, findAnswer(panel.notebook, id)!);
  }

  it.each([
    ['Python', unknownName('x')],
    ['R', failure("Error: object 'x' not found")]
  ])('reads the error of %s', async (_, output) => {
    expect(await lacks(output)).toBe(true);
  });

  it('is false for another error', async () => {
    expect(await lacks(failure('KeyError'))).toBe(false);
  });

  it('is false without code above', async () => {
    expect(await lacks(unknownName('x'), '')).toBe(false);
  });
});

describe('printedAnswer', () => {
  async function sentence(
    cells: string[],
    outputs: Record<string, IOutput[]>,
    assumes: IAnswerRequest['assumes'] = []
  ): Promise<string> {
    const { answers, panel } = setup({ outputs });
    const request = { question: 'How long?', cells, assumes };
    const id = await answers.write(panel.panel, request);
    await answers.finished(panel.panel, id);
    return printedAnswer(findAnswer(panel.notebook, id)!)!.sentence;
  }

  it('takes the first sentence, before the caption of a table', async () => {
    const plot = [printed('Each clinic on its own.'), value('a  b\n1  2')];
    const answer = [printed('Children wait 42 minutes.')];
    expect(await sentence(['load', 'answer', 'plot'], { answer, plot })).toBe(
      'Children wait 42 minutes.'
    );
  });

  it('does not take the evidence for the answer', async () => {
    const check = [printed('Rows for each child:\none row is one child: True')];
    const answer = [printed('Children wait 42 minutes.')];
    const assumes = [{ text: 'one row is one child', evidence: 'check' }];
    const code = "print('one row is one child:', end=' ')\ncheck";
    expect(await sentence(['answer'], { [code]: check, answer }, assumes)).toBe(
      'Children wait 42 minutes.'
    );
  });

  it('does not take the evidence that a person typed for the answer', () => {
    const notebook = new YNotebook();
    const cell = (source: string, line: string) => ({
      cell_type: 'code' as const,
      source,
      outputs: [printed(line)]
    });
    const source =
      '### How long?\n\n<!-- answer a1 -->\n\n- one row is one child';
    notebook.insertCells(0, [
      { cell_type: 'markdown', source },
      cell('check', 'One row is one child: True'),
      cell('answer', 'Children wait 42 minutes.')
    ]);
    normalizeAnswers(notebook);
    expect(printedAnswer(findAnswer(notebook, 'a1')!)!.sentence).toBe(
      'Children wait 42 minutes.'
    );
  });
});
