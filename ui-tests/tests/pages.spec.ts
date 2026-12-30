import { expect } from '@jupyterlab/galata';

import {
  answer,
  currentPath,
  IN_NOTEBOOK,
  newNotebook,
  test
} from './notebook';

test.skip(!IN_NOTEBOOK, 'JupyterLab opens all notebooks in one page.');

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
