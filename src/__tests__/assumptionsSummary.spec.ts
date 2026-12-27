import { addDispute, findAnswer, takeOption, writeAnswer } from '../cells';
import { summaryText } from '../assumptionsSummary';
import { writeTask, writeSplit } from '../tasks';
import { addWords } from '../prompt';
import { failure, printed } from './fakes';
import type { IFolder } from './folder';
import { createFolder } from './folder';

describe('summaryText', () => {
  let clean: IFolder['clean'];
  let read: IFolder['read'];

  beforeEach(() => {
    ({ clean, read } = createFolder());
  });

  it('does not write an outdated result as a fact', () => {
    addDispute(clean, 'c1', { by: 'Codex', text: 'No', resolved: false });
    expect(summaryText(read(), 'data')).toContain(
      '- Answer 1, "Which rows are wrong?": Someone disputes it.'
    );
  });

  it('warns about an answer when the data disagree with it', () => {
    const [code] = findAnswer(clean, 'c1')!.code;
    code.setOutputs([printed('use the mean: False (3 rows)')]);
    expect(summaryText(read(), 'data')).toContain(
      '"Which rows are wrong?": The data contradict one of its assumptions.'
    );
  });

  it('has the numbers of an assumption', () => {
    const [code] = findAnswer(clean, 'c1')!.code;
    code.setOutputs([printed('use the mean: True (3 rows)')]);
    expect(summaryText(read(), 'data')).toContain('- use the mean (3 rows).');
  });

  it('has the text of an answer without code', () => {
    addWords(clean, { words: 'In June.', question: 'Why?' });
    expect(summaryText(read(), 'data')).toContain('\n\nIn June.\n\n');
  });

  it('has the disputes of the tasks of a question', () => {
    const { id } = writeSplit(
      clean,
      {
        question: 'Where?',
        instructions: '',
        tasks: ['Chile', 'Peru'],
        where: 'cells',
        folder: 'x'
      },
      'x'
    );
    const task = { question: id, name: 'Chile' };
    writeAnswer(clean, {
      question: 'Chile',
      cells: ['1'],
      record: { id: `${id}/Chile`, assumes: [], task },
      fold: true
    });
    writeTask(clean, id, 'Chile', { state: 'done', finding: 'Yes' });
    const dispute = { by: 'Codex', text: 'No', resolved: false };
    addDispute(clean, `${id}/Chile`, dispute);
    expect(summaryText(read(), 'data')).toContain(
      '1 of 2 tasks are done, 1 for a person to look at.\n\n> The finding for Chile is disputed by Codex: No'
    );
  });

  it('writes that the code failed before the result', () => {
    const [code] = findAnswer(clean, 'c1')!.code;
    code.setOutputs([printed('400 rows are wrong.\n'), failure('KeyError')]);
    expect(summaryText(read(), 'data')).toMatch(
      /> Its code failed[^\n]*\n\n\*\*400 rows are wrong/
    );
  });

  it('writes who changed an assumption', () => {
    takeOption(clean, 'c1', 0, 1);
    expect(summaryText(read(), 'data')).toContain(
      '- use the median. A person changed it from: use the mean. Other option: use the mean.'
    );
  });

  it('writes the answer that another one builds on by its number', () => {
    expect(summaryText(read(), 'data')).toContain(
      'in [a-model.ipynb](a-model.ipynb). It builds on answer 1.'
    );
  });
});
