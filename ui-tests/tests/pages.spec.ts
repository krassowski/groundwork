import { expect } from '@jupyterlab/galata';

import {
  answer,
  currentPath,
  IN_NOTEBOOK,
  newNotebook,
  test,
  waitForSave
} from './notebook';

test.skip(!IN_NOTEBOOK, 'JupyterLab opens all notebooks in one page.');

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
