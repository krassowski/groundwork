import type { IJupyterLabPageFixture } from '@jupyterlab/galata';
import { expect, test } from '@jupyterlab/galata';

import { answer, newNotebook, run } from './notebook';

/** The extension has its own code for R, and none for Bash. */
const LANGUAGES = [
  {
    language: 'R',
    load: 'waits <- c(120, 30, 0.5, 0.2)',
    evidence: `low <- sum(waits < 1)
cat(low == 0, sprintf('(%d of %d waits are below 1)', low, length(waits)))`,
    cell: 'sum(waits) / length(waits)',
    edit: {
      find: 'sum(waits)',
      replace: 'sum(ifelse(waits < 1, waits * 60, waits))'
    },
    changed: '[1] 48',
    setup: 'number <- as.numeric(task) * 10',
    show: 'cat(number)'
  },
  {
    language: 'bash',
    load: "waits='120 30 0 0'",
    evidence: `low=$(tr ' ' '\\n' <<< "$waits" | awk '$1 < 1' | wc -l)
echo "waits are in minutes: False ($low of 4 waits are below 1)"`,
    cell: 'echo $((${waits// /+}))',
    edit: { find: 'waits// /+', replace: 'waits// /*60+' },
    changed: '9000',
    setup: 'number=$(({task} * 10))',
    show: 'echo $number'
  }
];

/** Null on a computer without a kernel of the language. The CI has all of them. */
async function kernelOf(
  page: IJupyterLabPageFixture,
  language: string
): Promise<string | null> {
  return page.evaluate(async language => {
    const { kernelspecs } = window.jupyterapp.serviceManager;
    await kernelspecs.ready;
    const specs = Object.values(kernelspecs.specs!.kernelspecs);
    return specs.find(spec => spec!.language === language)?.name ?? null;
  }, language);
}

for (const each of LANGUAGES) {
  test.describe(`With a kernel of ${each.language}`, () => {
    test.beforeEach(async ({ page, tmpPath }) => {
      const kernel = await kernelOf(page, each.language);
      test.skip(!kernel && !process.env.CI, 'The kernel is not installed.');
      await newNotebook(page, tmpPath, kernel!);
      await page.notebook.setCell(0, 'code', each.load);
      await page.notebook.run();
    });

    test('an assumption has the numbers of the data', async ({ page }) => {
      await answer(page, request(each));
      await expect(
        page.getByRole('listitem').filter({ hasText: 'waits are in minutes' })
      ).toContainText('(the data disagree: 2 of 4 waits are below 1)');
    });

    test('an answer runs again when the person chooses another option', async ({
      page
    }) => {
      await answer(page, request(each));
      await page
        .getByRole('button', { name: /^Change the assumption/ })
        .click();
      await page.getByRole('radio', { name: 'low waits are in hours' }).click();
      await expect(
        page.locator('[data-windowed-list-index="3"] .jp-OutputArea-output')
      ).toHaveText(each.changed);
    });

    test('the setup of a task has its name', async ({ page }) => {
      const { question_id } = await run(page, 'groundwork:split', {
        question: 'Which numbers are even?',
        instructions: 'Is {task} even?',
        tasks: ['1', '2'],
        folder: 'numbers',
        setup: each.setup
      });
      const task = { question_id, task: '2' };
      const { notebook } = await run(page, 'groundwork:next-task', task);
      const { output } = await run(page, 'groundwork:try', {
        code: each.show,
        task: '2',
        notebook
      });
      expect(output.trim()).toBe('20');
    });

    if (each.language === 'R') {
      test('code that an agent tries does not change the data', async ({
        page
      }) => {
        await run(page, 'groundwork:try', { code: 'waits <- 0' });
        const { output } = await run(page, 'groundwork:try', {
          code: 'cat(length(waits))'
        });
        expect(output).toBe('4');
      });
    }
  });
}

function request({ evidence, cell, edit }: (typeof LANGUAGES)[0]): object {
  const other_options = [{ text: 'low waits are in hours', edits: [edit] }];
  return {
    question: 'How long do children wait?',
    cells: [cell],
    assumes: [{ text: 'waits are in minutes', evidence, other_options }]
  };
}
