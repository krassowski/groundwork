import type { IJupyterLabPageFixture } from '@jupyterlab/galata';
import { expect } from '@jupyterlab/galata';
import type { Locator } from '@playwright/test';
import { execFile } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';

import {
  answer,
  currentPath,
  IN_NOTEBOOK,
  newNotebook,
  run,
  runFirstCell,
  test,
  waitForSave
} from './notebook';

// With the oldest supported JupyterLab, the CI runs only the tests with @smoke.

const LOAD = 'waits = [120, 30, 0.5, 0.2]';

const TYPED = `### How long do children wait?

<!-- answer typed-1 -->

- the typical wait matters
  <!-- or: the longest wait matters
  - sum(waits) / len(waits)
  + max(waits)
  -->`;

const EVIDENCE = `low = sum(wait < 1 for wait in waits)
f'waits are in minutes: {low == 0} ({low} of {len(waits)} waits are below 1)'`;

const REQUEST = {
  question: 'How long do children wait?',
  cells: ['sum(waits) / len(waits)'],
  assumes: [
    {
      text: 'waits are in minutes',
      evidence: EVIDENCE,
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
    { text: 'no wait is missing' }
  ]
};

/** What an agent in a terminal does with the notebook of the page. */
async function callTool(
  page: IJupyterLabPageFixture,
  tool: string,
  args: object
): Promise<any> {
  const agent = path.resolve(__dirname, '..', 'agent.py');
  const notebook = await currentPath(page);
  const request = JSON.stringify({ ...args, notebook });
  const { stdout } = await promisify(execFile)('python', [
    agent,
    tool,
    request
  ]);
  return JSON.parse(stdout);
}

/** JupyterLab opens the tabs again that are in the saved layout. */
async function saveAndReload(
  page: IJupyterLabPageFixture,
  tab: string
): Promise<void> {
  const saved = (): Promise<string> =>
    page.evaluate(async () => {
      const { commands, serviceManager } = window.jupyterapp;
      await commands.execute('docmanager:save-all');
      return JSON.stringify(await serviceManager.workspaces.fetch('default'));
    });
  await (IN_NOTEBOOK ? saved() : expect.poll(saved).toContain(tab));
  await page.reload({ waitForIsReady: false });
}

/** Suggests other code for the first cell, and returns the cell. */
async function suggestChange(page: IJupyterLabPageFixture): Promise<Locator> {
  await page.evaluate(() => {
    const { commands, shell } = window.jupyterapp;
    const { model } = (shell.currentWidget as any).content;
    return commands.execute('groundwork:suggest', {
      cell_id: model.sharedModel.cells[0].id,
      code: 'waits = [1]\nwaits',
      why: 'One is enough'
    });
  });
  return page.locator('.jp-Cell[data-windowed-list-index="0"]');
}

/** The code of the answer comes after the first cell, the question and the evidence. */
const code = (page: IJupyterLabPageFixture): Promise<string> =>
  page.evaluate(() =>
    (window.jupyterapp.shell.currentWidget as any).content.model.sharedModel
      .getCell(3)
      .getSource()
  );

const output = (page: IJupyterLabPageFixture): Locator =>
  page.locator('[data-windowed-list-index="3"] .jp-OutputArea-output');

const assumption = (page: IJupyterLabPageFixture): Locator =>
  page.getByRole('listitem').filter({ hasText: 'waits are in minutes' });

test.describe('An answer in a notebook', () => {
  test.beforeEach(async ({ page, tmpPath }) => {
    await newNotebook(page, tmpPath);
    await runFirstCell(page, LOAD);
  });

  test('shows what it assumes with a count from the data @smoke', async ({
    page
  }) => {
    await answer(page, REQUEST);
    await expect(assumption(page)).toContainText(
      '(the data disagree: 2 of 4 waits are below 1)'
    );
  });

  test('has the "AI" label on the line of what it assumes', async ({
    page
  }) => {
    await answer(page, { ...REQUEST, agent: 'Claude' });
    const boxes = [
      page.getByRole('img', { name: 'Written by Claude' }),
      page.locator('.groundwork-question strong')
    ].map(async element => (await element.boundingBox())!);
    const [mark, words] = await Promise.all(boxes);
    const middle = mark.y + mark.height / 2;
    expect(middle).toBeGreaterThan(words.y);
    expect(middle).toBeLessThan(words.y + words.height);
  });

  test('shows the numbers of a check in the font of text', async ({ page }) => {
    await answer(page, REQUEST);
    const sentence = page.locator('.groundwork-sentences').first();
    await expect(sentence).toHaveText(
      "'waits are in minutes: False (2 of 4 waits are below 1)'"
    );
    const fontOf = (text: Locator): Promise<string> =>
      text.evaluate(element => getComputedStyle(element).fontFamily);
    expect(await fontOf(sentence)).toBe(await fontOf(assumption(page)));
  });

  test('shows a sentence in the font of text while the cell runs', async ({
    page
  }) => {
    const cells = [
      'import time\nsum(waits)\nfor i in range(60):\n    print("Round", i, "is done.", flush=True)\n    time.sleep(1)'
    ];
    await run(page, 'groundwork:write', { ...REQUEST, cells });
    const rounds = page.locator('.groundwork-sentences').last();
    await expect(rounds).toContainText('Round 3 is done.');
    await expect(page.getByText('The answer is running.')).toBeVisible();
  });

  test('renders a Markdown cell of the answer', async ({ page }) => {
    const text = { cell_type: 'markdown', source: 'The *mean* of all waits.' };
    await answer(page, { ...REQUEST, cells: [...REQUEST.cells, text] });
    await expect(
      page.locator('.jp-MarkdownOutput em', { hasText: 'mean' })
    ).toBeVisible();
  });

  test('counts again when the person runs all cells', async ({ page }) => {
    await answer(page, REQUEST);
    await runFirstCell(page, 'waits = [120, 30, 0.5]');
    await expect(assumption(page)).toContainText('1 of 3 waits are below 1');
  });

  test('shows no count once the person clears all outputs', async ({
    page
  }) => {
    await answer(page, REQUEST);
    await expect(assumption(page)).toContainText('2 of 4 waits');
    await page.evaluate(() =>
      window.jupyterapp.commands.execute('notebook:clear-all-cell-outputs')
    );
    await expect(assumption(page)).not.toContainText('2 of 4 waits');
  });

  test('has the words of all assumptions in one column, with or without an icon', async ({
    page
  }) => {
    const [first, second] = REQUEST.assumes;
    await answer(page, {
      ...REQUEST,
      assumes: [{ ...first, icon: 'unit' }, second]
    });
    await expect(page.getByTitle('Units')).toBeVisible();
    const starts = await page
      .locator('.groundwork-question .jp-MarkdownOutput li')
      .evaluateAll(items =>
        items.map(item => {
          const range = document.createRange();
          range.setStart(item.firstChild!, 0);
          range.setEnd(item.firstChild!, 1);
          return range.getBoundingClientRect().left;
        })
      );
    expect(starts[0]).toBe(starts[1]);
  });

  test('runs again when the person chooses another option @smoke', async ({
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
    await expect(output(page)).toHaveText('48.0');
  });

  test('has its first code again after one undo', async ({ page }) => {
    await answer(page, REQUEST);
    const before = await code(page);
    // Yjs joins changes within 500 ms into one undo step.
    await page.evaluate(() =>
      (
        window.jupyterapp.shell.currentWidget as any
      ).content.model.sharedModel.undoManager.stopCapturing()
    );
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

  test('keeps an assumption when the data disagree', async ({ page }) => {
    await answer(page, REQUEST);
    const line = assumption(page);
    await line.getByRole('button', { name: /^Keep it anyway/ }).click();
    await expect(line).toContainText('You kept this');
  });

  test('changes a cell only when the person accepts @smoke', async ({
    page
  }) => {
    const first = await suggestChange(page);
    await expect(first).toContainText('One is enough');
    await page.getByRole('button', { name: 'Accept and run' }).click();
    await expect(first.locator('.jp-OutputArea-output')).toHaveText('[1]');
  });

  test('marks the lines of a suggested change without colors too', async ({
    page
  }) => {
    const first = await suggestChange(page);
    await expect(first).toMatchAriaSnapshot(`
      - textbox "Suggested change":
        - text: "-"
        - deletion: waits = [120, 30, 0.5, 0.2]
        - text: +
        - insertion: waits = [1]
        - text: +
        - insertion: waits
    `);
  });

  test('tells that the code has changed since it ran', async ({ page }) => {
    await answer(page, REQUEST);
    await page.evaluate(() =>
      (window.jupyterapp.shell.currentWidget as any).content.model.sharedModel
        .getCell(3)
        .setSource('max(waits)')
    );
    await page.getByRole('button', { name: 'Run again' }).click();
    await expect(output(page)).toHaveText('120');
  });

  test('breaks a long printed line between its words', async ({ page }) => {
    const line = 'every clinic scored each of its waits by the same rule and ';
    await answer(page, {
      question: 'How were the waits scored?',
      cells: [`print("""${line.repeat(8)}\nThe second line.""")`]
    });
    const output = page.locator('.groundwork-code .groundwork-sentences');
    const tops = await output.evaluate(lines => {
      const text = document.createTreeWalker(lines, NodeFilter.SHOW_TEXT);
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

  test('comes from an agent in a terminal @smoke', async ({ page }) => {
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
  await run(page, 'notebook:run-all-cells', {});
  await page
    .getByRole('button', { name: 'Change the assumption: the typical wait' })
    .click();
  await page.getByRole('radio', { name: 'the longest wait' }).click();
  const code = page.locator('.jp-Cell[data-windowed-list-index="1"]');
  await expect(code.locator('.jp-InputArea')).toContainText('max(waits)');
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
    await runFirstCell(page, LOAD);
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
    await expect(output(page)).toHaveText('48.0');
  });
});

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

  test('has a tile for each task @smoke', async ({ page }) => {
    await expect(page.getByRole('button', { name: /waiting for/ })).toHaveCount(
      3
    );
  });

  test('has an icon in the colour of the words on a tile', async ({ page }) => {
    const { task } = await run(page, 'groundwork:next-task', { question_id });
    await run(page, 'groundwork:finish-task', {
      question_id,
      task,
      finding: 'The file is missing.',
      needs_look: true,
      stuck: true
    });
    const tile = page.getByRole('button', { name: /^1: / });
    await expect(tile).toHaveAttribute('data-state', 'stuck');
    const words = tile.locator('.groundwork-tile-name');
    const color = await words.evaluate(node => getComputedStyle(node).color);
    await expect(tile.locator('.jp-icon3')).toHaveCSS('fill', color);
  });

  test('shows its agents over time before the first one starts', async ({
    page
  }) => {
    await page.getByRole('button', { name: 'agents over time' }).click();
    await expect(page.getByText('No agent has started yet.')).toBeVisible();
  });

  test('has a kernel for a task until an hour without work', async ({
    page
  }) => {
    await page.clock.install();
    const { notebook } = await run(page, 'groundwork:next-task', {
      question_id
    });
    const request = { notebook, question: 'Is it even?', cells: ['number'] };
    const { answer_id } = await run(page, 'groundwork:write', request);
    const wait = { answer_id, notebook, milliseconds: 20_000 };
    await run(page, 'groundwork:wait', wait);
    /** Of the kernel of the task. Not set when it does not run. */
    const connections = (): Promise<number | undefined> =>
      page.evaluate(async path => {
        const { kernels, sessions } = window.jupyterapp.serviceManager;
        await sessions.refreshRunning();
        await kernels.refreshRunning();
        const session = [...sessions.running()].find(
          each => each.path === path
        );
        return [...kernels.running()].find(
          ({ id }) => id === session?.kernel?.id
        )?.connections;
      }, notebook);
    await expect
      .poll(async () => {
        await page.clock.fastForward('01:30');
        return connections();
      })
      .toBe(0);
    await page.clock.fastForward('01:00:00');
    await expect.poll(connections).toBeUndefined();
  });

  test('has its agents in the list of the side bar', async ({ page }) => {
    await run(page, 'groundwork:next-task', { question_id });
    await run(page, 'groundwork:show-agents', {});
    const list = page.locator('#groundwork-agents');
    await expect(list.getByRole('button', { name: /^1 / })).toBeVisible();
  });

  test('stops an agent from the context menu of the side bar', async ({
    page
  }) => {
    await run(page, 'groundwork:next-task', { question_id });
    await run(page, 'groundwork:show-agents', {});
    const list = page.locator('#groundwork-agents');
    await list.getByRole('button', { name: /^1 / }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Stop This Agent' }).click();
    await expect(
      page.getByRole('button', { name: '1: stopped by you' })
    ).toBeVisible();
  });

  test('has only entries about the task in the context menu of its tile', async ({
    page
  }) => {
    await run(page, 'groundwork:next-task', { question_id });
    const tile = page.getByRole('button', { name: '1: an agent is working' });
    await tile.click({ button: 'right' });
    const entries = page.getByRole('menu').getByRole('menuitem');
    await expect(entries).toHaveText([
      'Show Below the Question',
      'Show the Agents over Time',
      'Open Its Notebook',
      'Stop This Agent',
      'Let Another Agent Take It'
    ]);
  });

  test('opens its agents over time from the side bar @smoke', async ({
    page
  }) => {
    await run(page, 'groundwork:show-agents', {});
    const list = page.locator('#groundwork-agents');
    await list.getByRole('button', { name: /0 of 3 done/ }).click();
    await expect(page.getByText('No agent has started yet.')).toBeVisible();
  });

  test('shows what an agent found in the notebook of a task @smoke', async ({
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

  test('opens the notebook of a task with the variables of its agent @smoke', async ({
    page
  }) => {
    const { task, notebook } = await run(page, 'groundwork:next-task', {
      question_id
    });
    const code = 'even = number % 2 == 0\neven';
    const request = { notebook, question: 'Is it even?', cells: [code] };
    const { answer_id } = await run(page, 'groundwork:write', request);
    const wait = { answer_id, notebook, milliseconds: 20_000 };
    await run(page, 'groundwork:wait', wait);
    const result = { question_id, task, finding: '1 is odd', needs_look: true };
    await run(page, 'groundwork:finish-task', result);
    await page.getByRole('button', { name: '1: needs a look' }).click();
    const opened = IN_NOTEBOOK ? page.waitForEvent('popup') : page;
    await page.getByRole('button', { name: 'Open its notebook' }).click();
    const tab = await opened;
    await tab.waitForFunction(path => {
      const widget = window.jupyterapp?.shell.currentWidget as any;
      const isReady = widget?.context?.path === path && widget.context.isReady;
      return isReady && widget.sessionContext.session?.kernel;
    }, notebook);
    await tab.evaluate(async () => {
      const { commands, shell } = window.jupyterapp;
      const { content } = shell.currentWidget as any;
      const { sharedModel } = content.model;
      const source = "print('even:', even)";
      sharedModel.addCell({ cell_type: 'code', source });
      content.activeCellIndex = sharedModel.cells.length - 1;
      await commands.execute('notebook:run-cell');
    });
    await expect(tab.locator('.jp-OutputArea-output').last()).toHaveText(
      'even: False'
    );
  });

  test.describe('takes the code of an agent that', () => {
    let notebook: string;
    const tried = (page: IJupyterLabPageFixture, args: object): Promise<any> =>
      run(page, 'groundwork:try', { code: 'number', ...args });

    test.beforeEach(async ({ page }) => {
      const args = { question_id, task: '2' };
      ({ notebook } = await run(page, 'groundwork:next-task', args));
    });

    test('names its task beside its notebook', async ({ page }) => {
      const result = await tried(page, { task: '2', notebook });
      expect(result.output).toBe('2');
    });

    test('gives the ID of its task without its notebook', async ({ page }) => {
      const result = await tried(page, { task: `${question_id}/2` });
      expect(result.output).toBe('2');
    });

    test('adds the number of a later agent to its task', async ({ page }) => {
      const result = await tried(page, { task: `${question_id}/2~2` });
      expect(result.output).toBe('2');
    });

    test('gives the ID of the question beside its notebook', async ({
      page
    }) => {
      const result = await tried(page, { question_id, notebook });
      expect(result.output).toBe('2');
    });

    test('names its task in its answer', async ({ page }) => {
      const written = await run(page, 'groundwork:write', {
        question: 'Is it even?',
        cells: ['number % 2 == 0'],
        task: `${question_id}/2`
      });
      expect(written.notebook).toBe(notebook);
    });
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

  test.describe('with a tall finding and a low one', () => {
    test.beforeEach(async ({ page }) => {
      for (const [task, cell] of [
        ['1', "print('1\\n' * 20)"],
        ['2', 'number']
      ]) {
        const { notebook } = await run(page, 'groundwork:next-task', {
          question_id,
          task
        });
        const request = { notebook, question: 'Is it even?', cells: [cell] };
        const { answer_id } = await run(page, 'groundwork:write', request);
        const wait = { answer_id, notebook, milliseconds: 20_000 };
        await run(page, 'groundwork:wait', wait);
        const finding = `${task} is a number`;
        const result = { question_id, task, finding, needs_look: true };
        await run(page, 'groundwork:finish-task', result);
      }
    });

    test('shrinks the area along with the movement', async ({ page }) => {
      const area = page.locator('.groundwork-detail-area');
      const height = (): Promise<number> =>
        area.evaluate(node => node.getBoundingClientRect().height);
      await page.getByRole('button', { name: '1: needs a look' }).click();
      await expect(area.locator('pre')).toHaveText(/1\n1/);
      const before = await height();
      const halfway = area.evaluate(async node => {
        for (let frame = 0; frame < 120; frame++) {
          const [resizing] = node.getAnimations();
          if (resizing) {
            resizing.pause();
            resizing.currentTime = 110;
            const { height } = node.getBoundingClientRect();
            resizing.finish();
            return height;
          }
          await new Promise(requestAnimationFrame);
        }
        return node.getBoundingClientRect().height;
      });
      await page.getByRole('button', { name: '2: needs a look' }).click();
      const middle = await halfway;
      await expect(area.locator('> *')).toHaveCount(1);
      const after = await height();
      expect(middle).toBeCloseTo((before + after) / 2, -1);
    });

    test('keeps the clicked finding of a list in its place', async ({
      page
    }) => {
      // Jupyter Notebook does not scroll past the last cell.
      await page.evaluate(() => {
        const { content } = window.jupyterapp.shell.currentWidget as any;
        const source = '\n'.repeat(60);
        content.model.sharedModel.addCell({ cell_type: 'raw', source });
      });
      const area = page.locator('.groundwork-detail-area');
      await page.getByRole('button', { name: 'need a look' }).click();
      await page.getByRole('button', { name: '1: needs a look' }).click();
      await expect(area.locator('pre')).toHaveText(/1\n1/);
      // A smooth scroll that still runs would move the next tile.
      await expect(area).toBeInViewport({ ratio: 1 });
      const next = page.getByRole('button', { name: '2: needs a look' });
      const [before, after] = await next.evaluate(async node => {
        const top = (): number => node.getBoundingClientRect().top;
        node.scrollIntoView({ block: 'start' });
        const before = top();
        node.click();
        await new Promise(requestAnimationFrame);
        return [before, top()];
      });
      expect(after).toBeCloseTo(before, -1);
    });
  });

  test('shows the levels after an agent compared the findings', async ({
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
    await callTool(page, 'rate_findings', {
      question_id,
      critical: ['2'],
      look: [],
      note: ['1'],
      why: 'Without 2, the sum is 1.'
    });
    await expect(page.getByRole('button', { name: '1: note' })).toBeVisible();
    await expect(page.locator('.groundwork-levels-why')).toHaveText(
      'Without 2, the sum is 1.'
    );
    await expect(
      page.getByRole('paragraph').filter({ hasText: 'Without 2' })
    ).toBeHidden();
    await page.getByRole('button', { name: 'Critical 1' }).click();
    await expect(page.locator('.groundwork-tile')).toHaveCount(1);
    await expect(
      page.getByRole('button', { name: '2: critical' })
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

test('All tasks of a question with many tasks start by default', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  const split = await run(page, 'groundwork:split', {
    question: 'Which numbers are odd?',
    instructions: 'Look at the number.',
    tasks: Array.from({ length: 12 }, (_, i) => `${i + 1}`),
    folder: 'numbers'
  });
  expect(split.tasks).toBe(12);
  expect(split.first_tasks).toBeUndefined();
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
    await runFirstCell(page, 'rows = [0]\nnumber = "mine"');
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

  test('gives each of two tasks that run at the same time its own variables @smoke', async ({
    page
  }) => {
    const cells = ['import time\nrows.append(number)\ntime.sleep(1)\nrows'];
    const results = await Promise.all(ids.map(id => work(page, id, cells)));
    expect(results.map(({ cells }) => cells[1].output)).toEqual([
      '[0, 1]',
      '[0, 2]'
    ]);
  });

  test('has the cells of an agent that adds the number of a later agent', async ({
    page
  }) => {
    const request = { question: 'Is it?', cells: ['number'] };
    const { answer_id } = await run(page, 'groundwork:write', {
      ...request,
      task: `${ids[0]}~2`
    });
    expect(answer_id).toBe(ids[0]);
  });

  test('tries the code of an agent that adds the number of a later agent', async ({
    page
  }) => {
    const { output } = await run(page, 'groundwork:try', {
      code: 'number',
      task: `${ids[1]}~2`
    });
    expect(output).toBe('2');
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

  test('sets variables of the notebook when the person runs its cells', async ({
    page
  }) => {
    await work(page, ids[1], ['number * 10']);
    await page.getByRole('button', { name: '2: an agent is working' }).click();
    await page.evaluate(() => {
      const { content } = window.jupyterapp.shell.currentWidget as any;
      content.activeCellIndex = content.model.sharedModel.cells.findIndex(
        (cell: { source: string }) => cell.source === 'number = 2'
      );
      return window.jupyterapp.commands.execute('notebook:run-cell');
    });
    const cell = await personRuns(page, 'number');
    await expect(cell.locator('.jp-OutputArea-output')).toHaveText('2');
  });
});

test.describe('A task whose agent cannot go on', () => {
  let task: string;
  const errorColor = (page: IJupyterLabPageFixture): Promise<string> =>
    page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--jp-error-color1)';
      document.body.append(probe);
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    });

  test.beforeEach(async ({ page, tmpPath }) => {
    await newNotebook(page, tmpPath);
    const { question_id } = await run(page, 'groundwork:split', {
      question: 'Which numbers are even?',
      instructions: 'Is {task} even?',
      tasks: ['1', '2'],
      where: 'cells',
      folder: 'numbers',
      setup: 'number = {task}\nopen("input.csv")'
    });
    task = `${question_id}/1`;
    await run(page, 'groundwork:next-task', { question_id });
    const request = { question: 'Is it?', cells: ['number'], task };
    await run(page, 'groundwork:write', request);
    await expect(page.getByText('1 task is stuck.')).toBeVisible();
  });

  test('has the reason above the tasks', async ({ page }) => {
    await expect(page.locator('.groundwork-summary')).toContainText(
      '1 task is stuck. The setup code of the task failed. FileNotFoundError:'
    );
  });

  test('has the error colour of the theme on its tile', async ({ page }) => {
    const tile = page.getByRole('button', { name: /^1: / });
    await expect(tile).toHaveCSS('border-top-color', await errorColor(page));
  });

  test('has a dot in the error colour of the theme in the side bar', async ({
    page
  }) => {
    await run(page, 'groundwork:show-agents', {});
    const row = page.locator('#groundwork-agents .groundwork-agent').first();
    const dot = await row.evaluate(
      node => getComputedStyle(node, '::before').backgroundColor
    );
    expect(dot).toBe(await errorColor(page));
  });

  test('has no reason once a call works', async ({ page, tmpPath }) => {
    await page.contents.uploadContent('', 'text', `${tmpPath}/input.csv`);
    await run(page, 'groundwork:try', { code: 'number', task });
    await expect(page.locator('.groundwork-summary')).toHaveText(
      '0 of 2 tasks done1 agent is working'
    );
  });

  test('has the reason after a reload of the page', async ({ page }) => {
    await saveAndReload(page, 'notebook:');
    // JupyterLab opens the notebook of the test in two tabs after a reload.
    await expect(page.locator('.groundwork-summary:visible')).toContainText(
      '1 task is stuck.'
    );
  });
});

test.describe('An agent whose code runs for long', () => {
  const LONG = 'import time\ntime.sleep(60)';
  let task: string;

  test.beforeEach(async ({ page, tmpPath }) => {
    await newNotebook(page, tmpPath);
    const { question_id } = await run(page, 'groundwork:split', {
      question: 'Which numbers are even?',
      instructions: 'Is {task} even?',
      tasks: ['1', '2'],
      where: 'cells',
      folder: 'numbers'
    });
    task = `${question_id}/1`;
    await run(page, 'groundwork:next-task', { question_id });
    // Opens the subshell, because opening one has a time limit on the same clock.
    await run(page, 'groundwork:try', { code: '1', task });
    await page.clock.install();
  });

  const askLater = async (
    page: IJupyterLabPageFixture,
    command: string,
    args: Record<string, unknown>
  ): Promise<void> => {
    await page.clock.fastForward('04:00');
    await run(page, command, { ...args, milliseconds: 100 });
  };

  test('is at work while it asks for the output of its cells', async ({
    page
  }) => {
    const request = { question: 'Is it?', cells: [LONG], task };
    const { answer_id } = await run(page, 'groundwork:write', request);
    await askLater(page, 'groundwork:wait', { answer_id });
    await askLater(page, 'groundwork:wait', { answer_id });
    await expect(page.getByText('1 agent is working')).toBeVisible();
  });

  test('is at work while it asks for the output of code that it tries', async ({
    page
  }) => {
    const request = { code: LONG, task, milliseconds: 100 };
    const { running } = await run(page, 'groundwork:try', request);
    await askLater(page, 'groundwork:try', { wait_for: running });
    await askLater(page, 'groundwork:try', { wait_for: running });
    await expect(page.getByText('1 agent is working')).toBeVisible();
  });
});

test.describe('The messages of the agents', () => {
  let question_id: string;

  test.beforeEach(async ({ page, tmpPath }) => {
    await newNotebook(page, tmpPath);
    ({ question_id } = await run(page, 'groundwork:split', {
      question: 'Which numbers are even?',
      instructions: 'Is {task} even?',
      tasks: ['1', '2'],
      where: 'cells',
      folder: 'numbers',
      setup: 'number = {task}'
    }));
    const rules = ['I halve the number.', 'I read its last digit.'];
    for (const [i, text] of rules.entries()) {
      const { task } = await run(page, 'groundwork:next-task', { question_id });
      const message = { question_id, task, text, follows: i > 0 ? ['1'] : [] };
      await callTool(page, 'tell_others', message);
    }
    await page.getByRole('button', { name: '2: an agent is working' }).click();
    await page.getByRole('button', { name: 'Compare 1 and 2' }).click();
  });

  test('open at the line between two agents', async ({ page }) => {
    await expect(
      page.getByRole('heading', { name: '2 used the message of 1' })
    ).toBeVisible();
  });

  test.describe('have the button to stop an agent', () => {
    let stop: Locator;

    test.beforeEach(async ({ page }) => {
      stop = page.getByRole('button', { name: 'Stop: 1' });
      await expect(stop).toBeHidden();
    });

    test('while the pointer is on its row', async ({ page }) => {
      await page.locator('.groundwork-row', { hasText: '1' }).hover();
      await expect(stop).toBeVisible();
    });

    test('while the keyboard is on its row', async ({ page }) => {
      await page.locator('.groundwork-row [data-task="2"]').press('ArrowUp');
      await page.keyboard.press('Tab');
      await expect(stop).toBeFocused();
    });
  });

  test('stop an agent, whose next call ends its turn', async ({ page }) => {
    await page.locator('.groundwork-row', { hasText: '1' }).hover();
    await page.getByRole('button', { name: 'Stop: 1' }).click();
    await expect(page.getByRole('button', { name: 'Resume: 1' })).toBeVisible();
    const message = { question_id, task: '1', text: 'It is odd.' };
    await expect(run(page, 'groundwork:tell', message)).rejects.toThrow(
      'The person stopped the task "1". End your turn now.'
    );
  });

  test('stop all agents, whose next calls end their turns', async ({
    page
  }) => {
    const tab = page.locator('.groundwork-talk');
    await tab.getByRole('button', { name: 'Stop all agents' }).click();
    await expect(tab.getByText('2 tasks are not done.')).toBeVisible();
    const message = { question_id, task: '2', text: 'It is even.' };
    await expect(run(page, 'groundwork:tell', message)).rejects.toThrow(
      'The person stopped the work on "Which numbers are even?".'
    );
  });

  test('give a message of the person only to its agent', async ({ page }) => {
    const tab = page.locator('.groundwork-talk');
    await tab.getByRole('button', { name: '1: an agent is working' }).click();
    const field = tab.getByRole('textbox', { name: 'Write to 1' });
    await field.fill('One is a number.');
    await field.press('Enter');
    const told = async (task: string): Promise<string> =>
      JSON.stringify(
        await run(page, 'groundwork:tell', { question_id, task, text: 'Yes.' })
      );
    expect(await told('2')).not.toContain('One is a number.');
    expect(await told('1')).toContain('The person: One is a number.');
  });

  test('tell who reads a message, also in a low window', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 450 });
    await page.getByRole('button', { name: 'All messages' }).click();
    const tab = page.locator('.groundwork-talk');
    await tab.getByRole('button', { name: '1: an agent is working' }).click();
    await expect(
      page.getByText('The agent of 1 works now, and reads this with its next')
    ).toBeInViewport({ ratio: 1 });
  });

  test('are open after a reload of the page @smoke', async ({ page }) => {
    test.skip(IN_NOTEBOOK, 'Jupyter Notebook does not save its side bars.');
    await saveAndReload(page, 'groundwork-messages:');
    await expect(page.getByRole('tab', { name: /^Agents: / })).toBeVisible();
  });
});

test("No button asks an agent without Jupyter AI's chat", async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  await expect(page.locator('[data-jp-item-name="ask"]')).toBeHidden();
});

test('Folded code has no empty column in a narrow window', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  await answer(page, REQUEST);
  await page.setViewportSize({ width: 700, height: 600 });
  const cell = page.locator('.groundwork-code').last();
  const folded = cell.locator('.jp-Placeholder-content');
  const [code, whole] = [
    (await folded.boundingBox())!,
    (await cell.boundingBox())!
  ];
  // The number of the cell takes 64 pixels in a wide window.
  expect(code.x - whole.x).toBeLessThan(40);
});

test('An output has no line with only its number in a narrow window', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  await answer(page, { question: 'How many?', cells: ['len([1, 2])'] });
  await page.setViewportSize({ width: 700, height: 600 });
  const output = page.locator('.groundwork-code .jp-OutputArea-output');
  await expect(output).toHaveText('2');
  await expect(
    page.locator('.groundwork-code .jp-OutputArea-prompt')
  ).toBeHidden();
});

test('A new question has its hint and its button from the first frame', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  const shown = await page.evaluate(async () => {
    const { content } = window.jupyterapp.shell.currentWidget as any;
    content.model.sharedModel.insertCell(0, {
      id: 'new-question',
      cell_type: 'markdown',
      source: '',
      metadata: {
        groundwork: { id: 'a1', prompt: {} },
        'groundwork:cell_id': 'new-question'
      }
    });
    await new Promise(requestAnimationFrame);
    const { node } = content.widgets[0];
    const area = node.querySelector('.jp-InputArea-editor');
    const button = node.querySelector('.groundwork-prompt-send');
    const hint = area && getComputedStyle(area, '::before').content;
    return [hint, button?.textContent];
  });
  expect(shown).toEqual(['"Ask about your data"', 'SendShift+Enter']);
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

test('A link opens the notebook of the answer that another one builds on @smoke', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  const id = await answer(page, { question: 'Which file?', cells: ['1'] });
  const first = await currentPath(page);
  await waitForSave(page);
  await newNotebook(page, tmpPath);
  await answer(page, {
    question: 'How many rows?',
    cells: ['2'],
    builds_on: [`${first}#${id}`]
  });
  const opened = IN_NOTEBOOK ? page.waitForEvent('popup') : page;
  await page.getByRole('link', { name: 'Which file?' }).click();
  await expect(
    (await opened).getByRole('heading', { name: 'Which file?' })
  ).toBeInViewport({ timeout: 20_000 });
});

test('An agent reads a closed notebook without a tab', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  const id = await answer(page, { question: 'Which file?', cells: ['1'] });
  const notebook = await currentPath(page);
  await waitForSave(page);
  if (IN_NOTEBOOK) {
    await newNotebook(page, tmpPath);
  } else {
    await run(page, 'application:close', {});
  }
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
  const first = await currentPath(page);
  await waitForSave(page);
  await newNotebook(page, tmpPath);
  await answer(page, {
    question: 'How many rows?',
    cells: ['2'],
    builds_on: [`${first}#${id}`]
  });
  await page.evaluate(() =>
    window.jupyterapp.shell.activateById('groundwork-agents')
  );
  await page.getByRole('tab', { name: 'Answers', exact: true }).click();
  const row = page
    .locator('#groundwork-agents')
    .getByRole('listitem')
    .filter({ hasText: path.basename(first) });
  await expect(row).toContainText('1 answer builds on this');
});

test('The side bar keeps the agents in view below many questions', async ({
  page,
  tmpPath
}) => {
  await page.setViewportSize({ width: 1000, height: 600 });
  await newNotebook(page, tmpPath);
  for (let i = 1; i <= 8; i++) {
    await run(page, 'groundwork:split', {
      question: `Which numbers divide ${i}?`,
      instructions: '',
      tasks: ['1', '2'],
      folder: `numbers-${i}`
    });
  }
  await run(page, 'groundwork:show-agents', {});
  const list = page.locator('#groundwork-agents');
  await expect(
    list.getByRole('button', { name: 'Waiting for an agent' })
  ).toBeInViewport();
});

test('The View menu opens the list of agents @smoke', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  const item = (name: string): Locator =>
    page.getByRole('menuitem', { name, exact: true });
  await item('View').click();
  await expect(item('Agents and Answers')).toBeVisible();
  await item('Agents and Answers').click();
  await expect(page.locator('#groundwork-agents')).toBeVisible();
});

test('Each setting has a control @smoke', async ({ page }) => {
  await page.evaluate(() =>
    window.jupyterapp.commands.execute('settingeditor:open', {
      query: 'Whybook Groundwork'
    })
  );
  const form = page.locator('.jp-SettingsForm');
  await expect(form.getByRole('combobox')).toHaveCount(3);
  await expect(form.getByRole('checkbox')).toHaveCount(8);
  await expect(form.getByRole('spinbutton')).toHaveCount(4);
});

test('Code that an agent tries does not change the data', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  await runFirstCell(page, 'waits = [120, 30]');
  const attempt = (code: string): Promise<{ output: string }> =>
    page.evaluate(
      code =>
        window.jupyterapp.commands.execute('groundwork:try', { code }) as any,
      code
    );
  await attempt('waits.append(1); len(waits)');
  expect((await attempt('len(waits)')).output).toBe('2');
});
