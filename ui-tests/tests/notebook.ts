import type { IJupyterLabPageFixture } from '@jupyterlab/galata';
import { test as base } from '@jupyterlab/galata';

export const IN_NOTEBOOK = process.env.UI_TEST_APP === 'notebook';

/** Galata waits for parts of the page that only JupyterLab has. */
export const test = IN_NOTEBOOK
  ? base.extend({
      waitForApplication: async ({ baseURL }, use) => {
        await use(async page => {
          await page.waitForSelector('#main-panel');
        });
      }
    })
  : base;

/** Tests run at the same time, and Galata's `createNew` uses the folder that they share. */
export async function newNotebook(
  page: IJupyterLabPageFixture,
  cwd: string,
  kernelName = 'python3'
): Promise<void> {
  if (IN_NOTEBOOK) {
    return newNotebookPage(page, cwd, kernelName);
  }
  await page.evaluate(
    async args => {
      const { context } = await window.jupyterapp.commands.execute(
        'notebook:create-new',
        args
      );
      await context.ready;
    },
    { cwd, kernelName }
  );
}

/** Jupyter Notebook opens each document in its own page. */
async function newNotebookPage(
  page: IJupyterLabPageFixture,
  cwd: string,
  name: string
): Promise<void> {
  const path = await page.evaluate(
    async ([cwd, name]) => {
      const { contents } = window.jupyterapp.serviceManager;
      const file = await contents.newUntitled({ path: cwd, type: 'notebook' });
      const { content } = await contents.get(file.path);
      content.metadata.kernelspec = { name, display_name: name };
      const cell = { cell_type: 'code', metadata: {}, source: '', outputs: [] };
      content.cells = [{ ...cell, id: 'first', execution_count: null }];
      await contents.save(file.path, { type: 'notebook', content });
      return file.path;
    },
    [cwd, name]
  );
  await page.goto(`notebooks/${path}`);
  await page.waitForFunction(() => {
    const widget = window.jupyterapp.shell.currentWidget as any;
    return widget?.context?.isReady && widget.sessionContext.session?.kernel;
  });
}

/** Galata's own helpers look for the tab of the notebook, and Jupyter Notebook has no tabs. */
export async function runFirstCell(
  page: IJupyterLabPageFixture,
  code: string
): Promise<void> {
  await page.evaluate(async code => {
    const { commands, shell } = window.jupyterapp;
    const { model } = (shell.currentWidget as any).content;
    model.sharedModel.getCell(0).setSource(code);
    await commands.execute('notebook:run-all-cells');
  }, code);
}

export async function answer(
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

export const run = (
  page: IJupyterLabPageFixture,
  command: string,
  args: object
): Promise<any> =>
  page.evaluate(
    ([command, args]) =>
      window.jupyterapp.commands.execute(command as string, args as any),
    [command, args]
  );

export const currentPath = (page: IJupyterLabPageFixture): Promise<string> =>
  page.evaluate(
    () => (window.jupyterapp.shell.currentWidget as any).context.path
  );

/** Groundwork saves the notebook after an answer, and a second save at the same time opens a dialog. */
export async function waitForSave(page: IJupyterLabPageFixture): Promise<void> {
  await page.waitForFunction(
    () => !(window.jupyterapp.shell.currentWidget as any).context.model.dirty
  );
}
