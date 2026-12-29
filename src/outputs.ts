import type {
  IOutput,
  IMimeBundle,
  MultilineString
} from '@jupyterlab/nbformat';
import {
  isDisplayData,
  isError,
  isExecuteResult,
  isStream
} from '@jupyterlab/nbformat';

import { withoutColours } from './facts';

const MAX_TEXT = 4000;

function joined(text: MultilineString | undefined): string {
  return Array.isArray(text) ? text.join('') : (text ?? '');
}

/**
 * Text printed in a row as one output, as JupyterLab keeps it. With
 * jupyter-server-documents, one `print` can fill several outputs.
 * Drop this once it joins them:
 * https://github.com/jupyter-ai-contrib/jupyter-server-documents/issues/306
 */
function withWholeText(outputs: IOutput[]): IOutput[] {
  const whole: IOutput[] = [];
  for (const output of outputs) {
    const last = whole[whole.length - 1];
    if (
      last &&
      isStream(last) &&
      isStream(output) &&
      last.name === output.name
    ) {
      const text = joined(last.text) + joined(output.text);
      whole[whole.length - 1] = { ...last, text };
    } else {
      whole.push(output);
    }
  }
  return whole;
}

function imageOf(data: IMimeBundle): string | undefined {
  return Object.keys(data).find(type => type.startsWith('image/'));
}

/** Whether an output is an image, which an agent cannot get as text. */
export function hasImage(outputs: IOutput[]): boolean {
  return outputs.some(
    output =>
      (isExecuteResult(output) || isDisplayData(output)) &&
      imageOf(output.data) !== undefined
  );
}

/** False for charts alone, which an agent does not get as text. */
export function hasText(outputs: IOutput[]): boolean {
  return textOf(outputs.filter(output => !hasImage([output]))) !== '';
}

function textOfBundle(data: IMimeBundle): string {
  const image = imageOf(data);
  if (image) {
    return `[${image}]`;
  }
  return joined(
    (data['text/markdown'] ?? data['text/plain']) as MultilineString | undefined
  );
}

export function imagesOf(outputs: IOutput[]): string[] {
  return outputs
    .filter(output => isExecuteResult(output) || isDisplayData(output))
    .map(output => (output.data as IMimeBundle)['image/png'])
    .filter(image => image !== undefined)
    .map(image => joined(image as MultilineString).replace(/\s/g, ''));
}

const MAX_SENTENCE = 240;

export interface IPrintedSentence {
  sentence: string;
  /** The index of the output that starts with the sentence. */
  output: number;
}

/** The first line of printed text or Markdown, when it reads as a sentence. */
export function sentenceOf(outputs: IOutput[]): IPrintedSentence | null {
  const index = outputs.findIndex(output => proseOf(output) !== '');
  if (index === -1) {
    return null;
  }
  const [output] = withWholeText(outputs.slice(index));
  const sentence = proseOf(output).split('\n')[0].trim();
  // Two spaces in a row align the columns of a table.
  return / {2}/.test(sentence) ||
    !/ /.test(sentence) ||
    sentence.length > MAX_SENTENCE
    ? null
    : { sentence, output: index };
}

function proseOf(output: IOutput): string {
  if (isStream(output)) {
    return output.name === 'stdout'
      ? withoutColours(joined(output.text)).trim()
      : '';
  }
  const markdown = isDisplayData(output) ? output.data['text/markdown'] : '';
  // Without headings and the marks of bold words.
  return joined(markdown as MultilineString | undefined)
    .replace(/^#+ .*$/gm, '')
    .replace(/\*\*|__/g, '')
    .trim();
}

/** For an agent, which gets the start of a long output. */
export function textOf(outputs: IOutput[]): string {
  const text = wholeTextOf(outputs);
  return text.length > MAX_TEXT
    ? `${text.slice(0, MAX_TEXT)}\n[${text.length - MAX_TEXT} more characters]`
    : text;
}

export function wholeTextOf(outputs: IOutput[]): string {
  return withWholeText(outputs)
    .map(output => {
      if (isStream(output)) {
        return joined(output.text);
      }
      if (isError(output)) {
        return `${output.ename}: ${output.evalue}`;
      }
      if (isExecuteResult(output) || isDisplayData(output)) {
        return textOfBundle(output.data);
      }
      return '';
    })
    .map(text => withoutColours(text).trimEnd())
    .filter(text => text !== '')
    .join('\n');
}

export function errorOf(outputs: IOutput[]): string | null {
  const error = outputs.find(isError);
  if (!error) {
    return null;
  }
  const lines = error.traceback.length
    ? error.traceback
    : [`${error.ename}: ${error.evalue}`];
  // The end of a traceback names the error and the line that raised it.
  return withoutColours(lines.join('\n')).slice(-MAX_TEXT);
}

export function wasInterrupted(outputs: IOutput[]): boolean {
  return outputs.some(
    output => isError(output) && output.ename === 'KeyboardInterrupt'
  );
}
