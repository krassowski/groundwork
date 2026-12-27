import type { IJupyterLabPageFixture } from '@jupyterlab/galata';

/** Tests run at the same time, and Galata's `createNew` uses the folder that they share. */
export async function newNotebook(
  page: IJupyterLabPageFixture,
  cwd: string,
  kernelName = 'python3'
): Promise<void> {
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
