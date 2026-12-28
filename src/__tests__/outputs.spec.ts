import type { IOutput } from '@jupyterlab/nbformat';

import { errorOf, sentenceOf, textOf } from '../outputs';

const result = (data: Record<string, string>): IOutput => ({
  output_type: 'execute_result',
  execution_count: 1,
  metadata: {},
  data
});

const error: IOutput = {
  output_type: 'error',
  ename: 'NameError',
  evalue: 'x',
  traceback: ['line 1', 'NameError: x']
};

const printed = (text: string, name = 'stdout'): IOutput =>
  ({ output_type: 'stream', name, text }) as IOutput;

/** One `print` with jupyter-server-documents. */
const split = [printed('Half wait'), printed(' '), printed('42 min.\n')];

describe('textOf', () => {
  it('keeps text on one line that the kernel sent in several messages', () => {
    expect(textOf([printed('A warning\n', 'stderr'), ...split])).toBe(
      'A warning\nHalf wait 42 min.'
    );
  });

  it('joins the printed text and the value', () => {
    expect(
      textOf([
        { output_type: 'stream', name: 'stdout', text: 'a\n' },
        result({ 'text/plain': '1', 'text/html': '<b>1</b>' })
      ])
    ).toBe('a\n1');
  });

  it('names an image in place of its data', () => {
    expect(
      textOf([result({ 'image/png': 'iVBO', 'text/plain': '<Figure>' })])
    ).toBe('[image/png]');
  });

  it('cuts a long output and says how much is missing', () => {
    const text = textOf([result({ 'text/plain': 'x'.repeat(4010) })]);
    expect(text).toMatch(/x\n\[10 more characters\]$/);
  });
});

describe('sentenceOf', () => {
  it('reads a sentence that the kernel sent in several messages', () => {
    expect(sentenceOf([printed('A warning', 'stderr'), ...split])).toEqual({
      sentence: 'Half wait 42 min.',
      output: 1
    });
  });

  it('gives the first of several printed lines', () => {
    const outputs = [printed('Half wait 42 min.\nThe rest wait more.\n')];
    expect(sentenceOf(outputs)?.sentence).toBe('Half wait 42 min.');
  });

  it('finds the sentence after a warning', () => {
    const outputs = [printed('A warning', 'stderr'), printed('Half wait.')];
    expect(sentenceOf(outputs)?.output).toBe(1);
  });

  it('gives null for a printed table', () => {
    expect(sentenceOf([printed('clinic  wait\nNorth   42')])).toBeNull();
  });
});

describe('errorOf', () => {
  it('gives the traceback', () => {
    expect(errorOf([error])).toBe('line 1\nNameError: x');
  });

  it('gives null without an error', () => {
    expect(errorOf([result({ 'text/plain': '1' })])).toBeNull();
  });
});
