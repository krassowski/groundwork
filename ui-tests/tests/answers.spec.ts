import type { IJupyterLabPageFixture } from '@jupyterlab/galata';
import { expect, test } from '@jupyterlab/galata';
import type { Locator } from '@playwright/test';
import { execFile } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';

const LOAD = 'waits = [120, 30, 0.5, 0.2]';

const TYPED = `### How long do children wait?

<!-- answer typed-1 -->

- the typical wait matters
  <!-- or: the longest wait matters
  - sum(waits) / len(waits)
  + max(waits)
  -->`;

const REQUEST = {
  question: 'How long do children wait?',
  cells: ['sum(waits) / len(waits)'],
  assumes: [
    {
      text: 'waits are in minutes',
      evidence: 'sum(wait < 1 for wait in waits)',
      evidence_words: 'waits are below 1',
      other_options: [
        {
          text: 'waits below 1 are in hours',
          edits: [
            {
              find: 'sum(waits)',
              replace: 'sum(wait * 60 if wait < 1 else wait for wait in waits)'
            }
          ]
        },
        { text: 'each clinic has its own unit' }
      ]
    },
    { text: 'no wait is missing', evidence: 'print("a\\nb")' }
  ]
};

/** Tests run at the same time, and Galata's `createNew` uses the folder that they share. */
async function newNotebook(
  page: IJupyterLabPageFixture,
  cwd: string
): Promise<void> {
  await page.evaluate(async cwd => {
    const { context } = await window.jupyterapp.commands.execute(
      'notebook:create-new',
      { cwd, kernelName: 'python3' }
    );
    await context.ready;
  }, cwd);
}

async function answer(
  page: IJupyterLabPageFixture,
  request: object
): Promise<string> {
  return page.evaluate(async request => {
    const { commands } = window.jupyterapp;
    const { answer_id, notebook } = await commands.execute(
      'groundwork:write',
      request as any
    );
    await commands.execute('groundwork:wait', {
      answer_id,
      notebook,
      milliseconds: 9000
    });
    return answer_id;
  }, request);
}

/** What an agent in a terminal does with the notebook of the page. */
async function callTool(
  page: IJupyterLabPageFixture,
  tool: string,
  args: object
): Promise<any> {
  const agent = path.resolve(__dirname, '..', 'agent.py');
  const notebook = await page.evaluate(
    () => (window.jupyterapp.shell.currentWidget as any).context.path
  );
  const request = JSON.stringify({ ...args, notebook });
  const { stdout } = await promisify(execFile)('python', [
    agent,
    tool,
    request
  ]);
  return JSON.parse(stdout);
}

/** The code cell of the answer comes after the first cell and the question. */
const code = (page: IJupyterLabPageFixture): Promise<string> =>
  page.evaluate(() =>
    (window.jupyterapp.shell.currentWidget as any).content.model.sharedModel
      .getCell(2)
      .getSource()
  );

test.describe('An answer in a notebook', () => {
  test.beforeEach(async ({ page, tmpPath }) => {
    await newNotebook(page, tmpPath);
    await page.notebook.setCell(0, 'code', LOAD);
    await page.notebook.run();
  });

  test('shows what it assumes with a count from the data', async ({ page }) => {
    await answer(page, REQUEST);
    await expect(
      page.getByRole('listitem').filter({ hasText: 'waits are in minutes' })
    ).toContainText('(2 waits are below 1)');
  });

  test('runs again when the person chooses another option', async ({
    page
  }) => {
    await answer(page, REQUEST);
    await page
      .getByRole('button', {
        name: 'Change the assumption: waits are in minutes'
      })
      .click();
    await page
      .getByRole('radio', { name: 'waits below 1 are in hours' })
      .click();
    const output = page.locator('.jp-Cell[data-windowed-list-index="2"]');
    await expect(output.locator('.jp-OutputArea-output')).toHaveText('48.0');
  });

  test('has its first code again after one undo', async ({ page }) => {
    await answer(page, REQUEST);
    const before = await code(page);
    // Yjs joins changes within 500 ms into one undo step.
    await page.waitForTimeout(600);
    await page
      .getByRole('button', {
        name: 'Change the assumption: waits are in minutes'
      })
      .click();
    await page
      .getByRole('radio', { name: 'waits below 1 are in hours' })
      .click();
    await expect.poll(() => code(page)).not.toBe(before);
    await page.evaluate(() =>
      window.jupyterapp.commands.execute('notebook:undo-cell-action')
    );
    await expect.poll(() => code(page)).toBe(before);
  });

  test('shows evidence that does not fit in the line', async ({ page }) => {
    await answer(page, REQUEST);
    await page
      .getByRole('button', { name: 'Evidence: no wait is missing' })
      .click();
    await expect(page.locator('.groundwork-evidence')).toHaveText(/a\s+b/);
  });

  test('shows evidence after a cell that ends with a semicolon', async ({
    page
  }) => {
    await answer(page, {
      ...REQUEST,
      cells: ['sum(waits);'],
      assumes: [
        { text: 'no wait is missing', evidence: 'waits + ["x\\ny"] * 9' }
      ]
    });
    await page
      .getByRole('button', { name: 'Evidence: no wait is missing' })
      .click();
    await expect(page.locator('.groundwork-evidence')).toContainText('120');
  });

  test('keeps an assumption when the data disagree', async ({ page }) => {
    const evidence = 'low = min(waits)\nlow';
    const negative = {
      text: 'no wait is below 1',
      evidence,
      holds: 'low >= 1'
    };
    await answer(page, { ...REQUEST, assumes: [negative] });
    const line = page.getByRole('listitem').filter({ hasText: 'below 1' });
    await expect(line).toContainText('(the data disagree: 0.2)');
    await line.getByRole('button', { name: /^Keep it anyway/ }).click();
    await expect(line).toContainText('You kept this');
  });

  test('changes a cell only when the person accepts', async ({ page }) => {
    const cell_id = await page.evaluate(
      () =>
        (window.jupyterapp.shell.currentWidget as any).content.model.sharedModel
          .cells[0].id
    );
    await page.evaluate(
      args => window.jupyterapp.commands.execute('groundwork:suggest', args),
      { cell_id, code: 'waits = [1]\nwaits', why: 'One is enough' }
    );
    const first = page.locator('.jp-Cell[data-windowed-list-index="0"]');
    await expect(first).toContainText('One is enough');
    await page.getByRole('button', { name: 'Accept and run' }).click();
    await expect(first.locator('.jp-OutputArea-output')).toHaveText('[1]');
  });

  test('tells that the code has changed since it ran', async ({ page }) => {
    await answer(page, REQUEST);
    await page.evaluate(() =>
      (window.jupyterapp.shell.currentWidget as any).content.model.sharedModel
        .getCell(2)
        .setSource('max(waits)')
    );
    await page.getByRole('button', { name: 'Run again' }).click();
    const output = page.locator('.jp-Cell[data-windowed-list-index="2"]');
    await expect(output.locator('.jp-OutputArea-output')).toHaveText('120');
  });

  test('breaks a long printed line between its words', async ({ page }) => {
    const line = 'every clinic scored each of its waits by the same rule and ';
    await answer(page, {
      question: 'How were the waits scored?',
      cells: [`print("""${line.repeat(8)}\nThe second line.""")`]
    });
    const output = page.locator('.groundwork-code .jp-OutputArea-output pre');
    const tops = await output.evaluate(pre => {
      const text = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
      const node = text.nextNode()!;
      return [...node.textContent!.matchAll(/\S+/g)].map(
        ({ 0: word, index }) => {
          const range = document.createRange();
          range.setStart(node, index!);
          range.setEnd(node, index! + word.length);
          return [...range.getClientRects()].map(each => Math.round(each.top));
        }
      );
    });
    const isWhole = (word: number[]): boolean => new Set(word).size === 1;
    expect([tops.every(isWhole), new Set(tops.flat()).size > 2]).toEqual([
      true,
      true
    ]);
  });

  test('lets the person save directly after it', async ({ page }) => {
    const save = (): Promise<any> =>
      page.evaluate(() =>
        (window.jupyterapp.shell.currentWidget as any).context.save()
      );
    for (let i = 0; i < 4; i++) {
      await answer(page, { question: `Question ${i}?`, cells: [`${i}`] });
      await save();
    }
    await expect(page.locator('.jp-Dialog')).toHaveCount(0);
  });

  test('comes from an agent in a terminal', async ({ page }) => {
    const { status } = await callTool(page, 'answer_in_notebook', REQUEST);
    expect(status).toBe('done');
    await expect(
      page.getByRole('heading', { name: REQUEST.question })
    ).toBeVisible();
  });
});

test('An answer without metadata has the same choices', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  await page.evaluate(
    ([question, code]) => {
      const { content } = window.jupyterapp.shell.currentWidget as any;
      content.model.sharedModel.insertCells(0, [
        { cell_type: 'markdown', source: question },
        { cell_type: 'code', source: code }
      ]);
    },
    [TYPED, `${LOAD}\nsum(waits) / len(waits)`]
  );
  await page.notebook.run();
  await page
    .getByRole('button', { name: 'Change the assumption: the typical wait' })
    .click();
  await page.getByRole('radio', { name: 'the longest wait' }).click();
  const code = page.locator('.jp-Cell[data-windowed-list-index="1"]');
  await expect(code.locator('.jp-InputArea')).toContainText('max(waits)');
  // The browser cannot know who typed this answer, so the person runs the code.
  await page.notebook.runCell(1);
  await expect(code.locator('.jp-OutputArea-output')).toHaveText('120');
});

test.describe('An answer after a restart', () => {
  // Galata answers a restart with a status that JupyterLab does not accept.
  test.use({ kernels: null });

  test('runs the cells above first in a new kernel', async ({
    page,
    tmpPath
  }) => {
    await newNotebook(page, tmpPath);
    await page.notebook.setCell(0, 'code', LOAD);
    await page.notebook.run();
    await answer(page, REQUEST);
    await page.evaluate(() =>
      (
        window.jupyterapp.shell.currentWidget as any
      ).sessionContext.restartKernel()
    );
    await page
      .getByRole('button', {
        name: 'Change the assumption: waits are in minutes'
      })
      .click();
    await expect(page.getByText('together with the cells above')).toBeVisible();
    await page
      .getByRole('radio', { name: 'waits below 1 are in hours' })
      .click();
    const output = page.locator('.jp-Cell[data-windowed-list-index="2"]');
    await expect(output.locator('.jp-OutputArea-output')).toHaveText('48.0');
  });

  test('shows the code below a closed heading before it runs', async ({
    page,
    tmpPath
  }) => {
    const metadata = { 'jp-MarkdownHeadingCollapsed': true };
    const heading = { cell_type: 'markdown', source: '# Load', metadata };
    const next = { cell_type: 'markdown', source: '# Results', metadata: {} };
    const load = {
      cell_type: 'code',
      source: LOAD,
      metadata: { jupyter: { source_hidden: true } },
      outputs: [],
      execution_count: null
    };
    const file = `${tmpPath}/hidden.ipynb`;
    const content = {
      cells: [heading, load, next],
      metadata: { kernelspec: { name: 'python3', display_name: 'Python 3' } },
      nbformat: 4,
      nbformat_minor: 5
    };
    await page.contents.uploadContent(JSON.stringify(content), 'text', file);
    await page.notebook.openByPath(file);
    await page.notebook.activate('hidden.ipynb');
    await answer(page, { ...REQUEST, assumes: [] });
    const code = page.locator('.jp-CodeCell').first();
    await expect(code).toBeHidden();
    await page.getByRole('button', { name: 'Show the code' }).click();
    await expect(code).toContainText('waits = [120');
    await page.getByRole('button', { name: 'Run again' }).click();
    const output = page.locator('.jp-CodeCell').last();
    await expect(output.locator('.jp-OutputArea-output')).toHaveText('37.675');
  });
});

const run = (
  page: IJupyterLabPageFixture,
  command: string,
  args: object
): Promise<any> =>
  page.evaluate(
    ([command, args]) =>
      window.jupyterapp.commands.execute(command as string, args as any),
    [command, args]
  );

test.describe('A split question', () => {
  let findings: string;
  let question_id: string;

  test.beforeEach(async ({ page, tmpPath }) => {
    await newNotebook(page, tmpPath);
    ({ findings, question_id } = await run(page, 'groundwork:split', {
      question: 'Which numbers are even?',
      instructions: 'Is {task} even?',
      tasks: ['1', '2', '3'],
      folder: 'numbers',
      setup: 'number = {task}'
    }));
  });

  test('has a tile for each task', async ({ page }) => {
    await expect(page.getByRole('button', { name: /waiting for/ })).toHaveCount(
      3
    );
  });

  test('shows what an agent found in the notebook of a task', async ({
    page
  }) => {
    const { task, notebook } = await run(page, 'groundwork:next-task', {
      question_id
    });
    const { answer_id } = await run(page, 'groundwork:write', {
      notebook,
      question: 'Is it even?',
      cells: ['number % 2 == 0']
    });
    const wait = { answer_id, notebook, milliseconds: 20_000 };
    await run(page, 'groundwork:wait', wait);
    await run(page, 'groundwork:finish-task', {
      question_id,
      task,
      finding: '1 is odd',
      needs_look: true
    });
    await page.getByRole('button', { name: '1: needs a look' }).click();
    await expect(page.locator('.groundwork-detail')).toContainText('False');
    await page.getByRole('button', { name: 'It is right' }).click();
    await expect(
      page.getByRole('button', { name: '1: checked by you' })
    ).toBeVisible();
  });

  test('opens the next finding with the focus after a decision', async ({
    page
  }) => {
    for (const task of ['1', '2']) {
      const { notebook } = await run(page, 'groundwork:next-task', {
        question_id,
        task
      });
      const request = { notebook, question: 'Is it even?', cells: ['number'] };
      const { answer_id } = await run(page, 'groundwork:write', request);
      const wait = { answer_id, notebook, milliseconds: 20_000 };
      await run(page, 'groundwork:wait', wait);
      const finding = `${task} is a number`;
      const result = { question_id, task, finding, needs_look: true };
      await run(page, 'groundwork:finish-task', result);
    }
    await page.getByRole('button', { name: '1: needs a look' }).click();
    await page.getByRole('button', { name: 'It is right' }).focus();
    await page.keyboard.press('Enter');
    const detail = page.locator('.groundwork-detail');
    await expect(detail).toBeFocused();
    await expect(detail).toContainText('2: 2 is a number');
    await expect(
      page.getByRole('button', { name: '2: needs a look', pressed: true })
    ).toBeVisible();
  });

  test('marks the finding that an agent disputes after a double-check', async ({
    page
  }) => {
    for (const task of ['1', '2', '3']) {
      const { notebook } = await run(page, 'groundwork:next-task', {
        question_id,
        task
      });
      const request = { notebook, question: 'Is it even?', cells: ['number'] };
      const { answer_id } = await run(page, 'groundwork:write', request);
      const wait = { answer_id, notebook, milliseconds: 20_000 };
      await run(page, 'groundwork:wait', wait);
      const finding = task === '3' ? 'It is 4' : `It is ${task}`;
      const result = { question_id, task, finding, needs_look: false };
      await run(page, 'groundwork:finish-task', result);
    }
    await page.getByRole('button', { name: 'More', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('menuitem', { name: /One agent compares 3 findings/ })
    ).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Copied. Paste the request')).toBeVisible();
    const { findings } = await callTool(page, 'read_answers', {
      findings_of: question_id
    });
    const wrong = findings.filter(
      ({ finding, output }: any) => finding !== `It is ${output}`
    );
    for (const { task_id } of wrong) {
      const text = 'The output is 3.';
      await callTool(page, 'dispute_answer', { answer_id: task_id, text });
    }
    await page.getByRole('button', { name: '3: needs a look' }).click();
    await expect(page.locator('.groundwork-detail')).toContainText(
      'The output is 3.'
    );
    await expect(page.getByRole('button', { name: /: done/ })).toHaveCount(2);
  });

  test('has each finding in its table', async ({ page, tmpPath }) => {
    for (const finding of ['1 is odd', '2 is even']) {
      const { task, notebook } = await run(page, 'groundwork:next-task', {
        question_id
      });
      const { answer_id } = await run(page, 'groundwork:write', {
        notebook,
        question: 'Is it even?',
        cells: ['number % 2 == 0']
      });
      const wait = { answer_id, notebook, milliseconds: 20_000 };
      await run(page, 'groundwork:wait', wait);
      const result = { question_id, task, finding, needs_look: true };
      await run(page, 'groundwork:finish-task', result);
      // Groundwork writes the table at most every 2 seconds.
      await expect(async () => {
        const table = await page.evaluate(async path => {
          const { contents } = window.jupyterapp.serviceManager;
          return (await contents.get(path)).content;
        }, `${tmpPath}/${findings}`);
        expect(table).toContain(finding);
      }).toPass({ timeout: 10_000 });
    }
  });
});

test.describe('A split question with its tasks as cells', () => {
  let ids: string[];

  const work = async (
    page: IJupyterLabPageFixture,
    task: string,
    cells: string[]
  ): Promise<any> => {
    await run(page, 'groundwork:write', { question: 'Is it?', cells, task });
    const wait = { answer_id: task, milliseconds: 20_000 };
    return run(page, 'groundwork:wait', wait);
  };

  /** What a new cell of the person prints at the end of the notebook. */
  const personRuns = async (
    page: IJupyterLabPageFixture,
    code: string
  ): Promise<Locator> => {
    await page.evaluate(code => {
      const { content } = window.jupyterapp.shell.currentWidget as any;
      const { sharedModel } = content.model;
      const index = sharedModel.cells.length;
      sharedModel.insertCell(index, { cell_type: 'code', source: code });
      content.activeCellIndex = index;
      return window.jupyterapp.commands.execute('notebook:run-cell');
    }, code);
    return page.locator('.jp-Notebook .jp-Cell').last();
  };

  test.beforeEach(async ({ page, tmpPath }) => {
    await newNotebook(page, tmpPath);
    await page.notebook.setCell(0, 'code', 'rows = [0]\nnumber = "mine"');
    await page.notebook.run();
    const { question_id } = await run(page, 'groundwork:split', {
      question: 'Which numbers are even?',
      instructions: 'Is {task} even?',
      tasks: ['1', '2'],
      where: 'cells',
      folder: 'numbers',
      setup: 'number = {task}'
    });
    ids = ['1', '2'].map(name => `${question_id}/${name}`);
    await run(page, 'groundwork:next-task', { question_id });
    await run(page, 'groundwork:next-task', { question_id });
  });

  test('gives each of two tasks that run at the same time its own variables', async ({
    page
  }) => {
    const cells = ['import time\nrows.append(number)\ntime.sleep(1)\nrows'];
    const results = await Promise.all(ids.map(id => work(page, id, cells)));
    expect(results.map(({ cells }) => cells[1].output)).toEqual([
      '[0, 1]',
      '[0, 2]'
    ]);
  });

  test('leaves the variables of the person as they are', async ({ page }) => {
    await work(page, ids[0], ['rows.append(number)\nextra = 1']);
    const cell = await personRuns(page, 'rows, number, "extra" in globals()');
    await expect(cell.locator('.jp-OutputArea-output')).toHaveText(
      "([0], 'mine', False)"
    );
  });

  test('lets the person run a cell in the meantime', async ({ page }) => {
    const cells = ['import time\ntime.sleep(8)'];
    await run(page, 'groundwork:write', {
      question: 'Is it?',
      cells,
      task: ids[0]
    });
    const cell = await personRuns(page, 'len(rows)');
    await expect(cell.locator('.jp-OutputArea-output')).toHaveText('1');
    const wait = { answer_id: ids[0], milliseconds: 100 };
    expect((await run(page, 'groundwork:wait', wait)).status).toBe('running');
  });

  test('shows only the cells of the task that the person chooses', async ({
    page
  }) => {
    await work(page, ids[0], ['"odd"']);
    await work(page, ids[1], ['"even"']);
    await page.getByRole('button', { name: '2: an agent is working' }).click();
    const outputs = page.locator('.jp-Notebook .jp-OutputArea-output:visible');
    await expect(outputs).toHaveText(["'even'"]);
  });

  test('shows the choices of the agents once', async ({ page }) => {
    const [question_id] = ids[0].split('/');
    for (const [i, task] of ['1', '2'].entries()) {
      await work(page, ids[i], ['number']);
      const finding = `${task} is a number`;
      const needs_look = false;
      const done = { question_id, task, finding, needs_look };
      await run(page, 'groundwork:finish-task', done);
    }
    const options = ['Halve it', 'Read its last digit'];
    await run(page, 'groundwork:show-differences', {
      question_id,
      choice: 'how to find it',
      options: options.map((text, i) => ({ text, tasks: [`${i + 1}`] }))
    });
    const findings = page.locator('.groundwork-findings .jp-MarkdownOutput');
    await expect(findings.getByText('1 is a number')).toBeVisible();
    await expect(findings.getByText('Halve it')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Halve it' })).toBeVisible();
  });

  test('runs a cell of a task with the variables of the task', async ({
    page
  }) => {
    await work(page, ids[1], ['number * 10']);
    await page.getByRole('button', { name: '2: an agent is working' }).click();
    await page.evaluate(() => {
      const { content } = window.jupyterapp.shell.currentWidget as any;
      const { cells } = content.model.sharedModel;
      const index = cells.length - 2;
      cells[index].setSource('number * 100');
      content.activeCellIndex = index;
      return window.jupyterapp.commands.execute('notebook:run-cell');
    });
    const outputs = page.locator('.jp-Notebook .jp-OutputArea-output:visible');
    await expect(outputs).toHaveText(['200']);
  });
});

test("No button asks an agent without Jupyter AI's chat", async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  await expect(page.locator('[data-jp-item-name="ask"]')).toBeHidden();
});

test('A sent question shows its heading in a narrow window', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  await page.evaluate(() => {
    const { model } = (window.jupyterapp.shell.currentWidget as any).content;
    model.sharedModel.insertCell(0, {
      id: 'sent-question',
      cell_type: 'markdown',
      source: '### How long do children wait?',
      metadata: {
        groundwork: { id: 'a1', prompt: {} },
        'groundwork:cell_id': 'sent-question',
        'groundwork:sent': { at: '2026-01-01T00:00:00Z', ended: 'stopped' }
      }
    });
  });
  await page.setViewportSize({ width: 700, height: 600 });
  const heading = page.getByRole('heading', { name: 'How long do children' });
  const text = page.locator('.jp-MarkdownOutput').filter({ has: heading });
  const [inner, outer] = [
    (await heading.boundingBox())!,
    (await text.boundingBox())!
  ];
  expect(outer.height).toBeGreaterThan(inner.height);
});

test('A link opens the notebook of the answer that another one builds on', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  const id = await answer(page, { question: 'Which file?', cells: ['1'] });
  const first = await page.evaluate(
    () => (window.jupyterapp.shell.currentWidget as any).context.path
  );
  await newNotebook(page, tmpPath);
  await answer(page, {
    question: 'How many rows?',
    cells: ['2'],
    builds_on: [`${first}#${id}`]
  });
  await page.getByRole('link', { name: 'Which file?' }).click();
  await expect(
    page.getByRole('heading', { name: 'Which file?' })
  ).toBeVisible();
});

test('An agent reads a closed notebook without a tab', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  const id = await answer(page, { question: 'Which file?', cells: ['1'] });
  const notebook = await page.evaluate(
    () => (window.jupyterapp.shell.currentWidget as any).context.path
  );
  await page.notebook.save();
  await page.notebook.close();
  const { answers } = await run(page, 'groundwork:read', { notebook });
  const tab = page.getByRole('tab', { name: path.basename(notebook) });
  expect([answers[0].answer_id, await tab.count()]).toEqual([id, 0]);
});

test('The side bar lists the answers of two notebooks with their links', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  const id = await answer(page, { question: 'Which file?', cells: ['1'] });
  const first = await page.evaluate(
    () => (window.jupyterapp.shell.currentWidget as any).context.path
  );
  await newNotebook(page, tmpPath);
  await answer(page, {
    question: 'How many rows?',
    cells: ['2'],
    builds_on: [`${first}#${id}`]
  });
  await page.evaluate(() =>
    window.jupyterapp.shell.activateById('groundwork-agents')
  );
  await page.getByRole('tab', { name: 'Answers' }).click();
  const row = page
    .locator('#groundwork-agents')
    .getByRole('listitem')
    .filter({ hasText: path.basename(first) });
  await expect(row).toContainText('1 answer builds on this');
});

test('Each setting has a control', async ({ page }) => {
  await page.evaluate(() =>
    window.jupyterapp.commands.execute('settingeditor:open', {
      query: 'Whybook Groundwork'
    })
  );
  const form = page.locator('.jp-SettingsForm');
  await expect(form.getByRole('combobox')).toHaveCount(3);
  await expect(form.getByRole('checkbox')).toHaveCount(9);
  await expect(form.getByRole('spinbutton')).toHaveCount(2);
});

test('Code that an agent tries does not change the data', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  await page.notebook.setCell(0, 'code', 'waits = [120, 30]');
  await page.notebook.run();
  const attempt = (code: string): Promise<{ output: string }> =>
    page.evaluate(
      code =>
        window.jupyterapp.commands.execute('groundwork:try', { code }) as any,
      code
    );
  await attempt('waits.append(1); len(waits)');
  expect((await attempt('len(waits)')).output).toBe('2');
});
