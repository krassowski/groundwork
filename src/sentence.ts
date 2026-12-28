import { linesAbout } from './facts';

const SENTENCE_CLASS = 'groundwork-sentence';
const BEFORE_CLASS = 'groundwork-before';
const CHECK_CLASS = 'groundwork-check';

export interface ISentenceLook {
  isLarge: boolean;
  /** The line that shows the sentence of an earlier run. */
  before: string | null;
}

/** JupyterLab makes a new element, or adds the text that a cell prints later. */
const shown = new WeakMap<Element, string>();
const checked = new WeakMap<Element, string>();

/** Changes the look of the first printed line. Without a look, it is plain. */
export function showSentence(text: Element, look: ISentenceLook | null): void {
  const key = JSON.stringify(look);
  if ((shown.get(text) ?? 'null') === key) {
    return;
  }
  shown.set(text, key);
  text.querySelector(`.${BEFORE_CLASS}`)?.remove();
  unwrap(text, SENTENCE_CLASS);
  if (!look) {
    return;
  }
  const output = text.textContent!;
  const end = output.indexOf('\n', output.search(/\S/));
  const sentence = wrap(text, 0, end === -1 ? output.length : end);
  sentence.classList.toggle(SENTENCE_CLASS, look.isLarge);
  if (look.before !== null) {
    const before = document.createElement('span');
    before.className = BEFORE_CLASS;
    before.textContent = `\n${look.before}`;
    sentence.after(before);
  }
}

/** Marks the lines about assumptions, whose words are in `assumed`. */
export function showChecks(text: Element, assumed: string[]): void {
  const output = text.textContent!;
  const key = JSON.stringify([output.length, ...assumed]);
  if (checked.get(text) === key) {
    return;
  }
  checked.set(text, key);
  unwrap(text, CHECK_CLASS);
  const lines = assumed.flatMap(words => linesAbout(output, words));
  // Two options can have the same words.
  const ends = new Map(
    lines.map(({ 0: line, index }) => [index, index + line.length])
  );
  ends.forEach((end, start) => {
    wrap(text, start, end).className = CHECK_CLASS;
  });
}

/** Puts a part of the text into an element. */
function wrap(text: Element, start: number, end: number): HTMLElement {
  const part = document.createRange();
  part.setStart(...placeOf(text, start));
  part.setEnd(...placeOf(text, end));
  const element = document.createElement('span');
  element.append(part.extractContents());
  part.insertNode(element);
  return element;
}

function unwrap(text: Element, className: string): void {
  text
    .querySelectorAll(`.${className}`)
    .forEach(element => element.replaceWith(...element.childNodes));
  text.normalize();
}

function placeOf(text: Element, offset: number): [Node, number] {
  const nodes = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  let left = offset;
  while (nodes.nextNode()) {
    const node = nodes.currentNode as Text;
    if (left <= node.length) {
      return [node, left];
    }
    left -= node.length;
  }
  return [text, text.childNodes.length];
}
