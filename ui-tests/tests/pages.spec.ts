import { expect } from '@jupyterlab/galata';

import {
  answer,
  currentPath,
  IN_NOTEBOOK,
  newNotebook,
  run,
  test,
  waitForSave
} from './notebook';

test.skip(!IN_NOTEBOOK, 'JupyterLab opens all notebooks in one page.');

const CHOICE = {
  text: 'waits are in minutes',
  other_options: [
    { text: 'waits are in hours', edits: [{ find: '* 1', replace: '* 60' }] }
  ]
};

test('A link scrolls to an answer at the end of a long notebook', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  await page.evaluate(() => {
    const { content } = window.jupyterapp.shell.currentWidget as any;
    const source = 'waits = 1\n'.repeat(20);
    const cells = Array.from({ length: 20 }, () => ({
      cell_type: 'code',
      source
    }));
    content.model.sharedModel.insertCells(0, cells);
    content.activeCellIndex = cells.length;
  });
  const id = await answer(page, { question: 'Which file?', cells: ['1'] });
  const first = await currentPath(page);
  await waitForSave(page);
  await newNotebook(page, tmpPath);
  await answer(page, {
    question: 'How many rows?',
    cells: ['2'],
    builds_on: [`${first}#${id}`]
  });
  const opened = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Which file?' }).click();
  await expect(
    (await opened).getByRole('heading', { name: 'Which file?' })
  ).toBeInViewport({ timeout: 20_000 });
});

test('An answer goes to a notebook that no page shows', async ({
  page,
  tmpPath
}) => {
  await newNotebook(page, tmpPath);
  const notebook = await currentPath(page);
  await newNotebook(page, tmpPath);
  await answer(page, { question: 'Which file?', cells: ['6 * 7'], notebook });
  // The file is not readable while the server writes it.
  await expect(async () => {
    const content = await page.evaluate(async path => {
      const { contents } = window.jupyterapp.serviceManager;
      return JSON.stringify((await contents.get(path)).content);
    }, notebook);
    expect(content).toContain('"text/plain":"42"');
  }).toPass({ timeout: 20_000 });
});

test('The side bar changes the answers of a notebook that no page shows', async ({
  page,
  tmpPath
}) => {
  const request = {
    question: 'How long are the waits?',
    cells: ['print(2 * 1)'],
    assumes: [CHOICE]
  };
  await newNotebook(page, tmpPath);
  await answer(page, request);
  await waitForSave(page);
  await newNotebook(page, tmpPath);
  await answer(page, request);
  await page.getByRole('button', { name: /^Change the assumption/ }).click();
  await page.getByRole('radio', { name: 'waits are in hours' }).click();
  await run(page, 'groundwork:show-agents', {});
  const list = page.locator('#groundwork-agents');
  await list.getByRole('tab', { name: 'Answers', exact: true }).click();
  await list
    .getByRole('button', { name: 'Use in all answers: waits are in hours' })
    .click();
  await expect(list.locator('.groundwork-choice')).toContainText(
    'waits are in hours2 answers',
    { timeout: 20_000 }
  );
});
