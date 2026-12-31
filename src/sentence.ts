const SENTENCES_CLASS = 'groundwork-sentences';
const BEFORE_CLASS = 'groundwork-before';
const PRINTED =
  '[data-mime-type="application/vnd.jupyter.stdout"].jp-RenderedText > pre';
const VALUE = '[data-mime-type="text/plain"].jp-RenderedText > pre';
const MARKDOWN = '.jp-RenderedMarkdown > p';

/** One text that Python, R or Julia shows as a value, such as `'Half wait.'`. */
const QUOTED = /^(?:\[1\] )?(['"]).*\1$/;

/** JupyterLab renders longer text in steps, and starts again when it changes. */
const MAX_LENGTH = 20000;

/** Next to a table, a shorter line is one of its headers or rows. */
const MIN_WORDS = 4;

/** Spaces that align the columns of a table. */
const ALIGNED = / {2}|\t|^ /;
const WORDS = /\p{L}{2,}/gu;

const watched = new WeakSet<Element>();
/** The length of the text whose sentences have the class. */
const marked = new WeakMap<Element, number>();

/** Gives each sentence of the outputs in an element the font of text, before the page shows it. */
export function watchSentences(host: Element): void {
  if (watched.has(host)) {
    return;
  }
  watched.add(host);
  const mark = (): void => {
    host.querySelectorAll(PRINTED).forEach(showSentences);
    for (const value of host.querySelectorAll(VALUE)) {
      if (QUOTED.test(value.textContent!.trim())) {
        showSentences(value);
      }
    }
  };
  new MutationObserver(mark).observe(host, { childList: true, subtree: true });
  mark();
}

/** Gives the sentences of a printed text the font of text. */
export function showSentences(text: Element): void {
  const before = text.querySelector(`.${BEFORE_CLASS}`);
  const length = text.textContent!.length - (before?.textContent!.length ?? 0);
  if (marked.get(text) === length || length > MAX_LENGTH) {
    return;
  }
  marked.set(text, length);
  before?.remove();
  text
    .querySelectorAll(`.${SENTENCES_CLASS}`)
    .forEach(element => element.replaceWith(...element.childNodes));
  text.normalize();
  // From the end, so that the text before a sentence stays one node.
  for (const [start, end] of sentencesIn(text.textContent!).reverse()) {
    const part = rangeOf(text, start, end);
    const element = document.createElement('span');
    element.className = SENTENCES_CLASS;
    element.append(part.extractContents());
    part.insertNode(element);
  }
}

/** Shows the answer of an earlier run below the first line, or removes it. */
export function showBefore(output: Element, before: string | null): void {
  const text = output.querySelector(`${PRINTED}, ${MARKDOWN}`);
  const line = before === null ? null : `\n${before}`;
  const shown = text?.querySelector(`.${BEFORE_CLASS}`);
  if (!text || (shown?.textContent ?? null) === line) {
    return;
  }
  shown?.remove();
  if (line !== null) {
    const { length } = /^\s*.*/.exec(text.textContent!)![0];
    const element = document.createElement('span');
    element.className = BEFORE_CLASS;
    element.textContent = line;
    rangeOf(text, length, length).insertNode(element);
  }
}

/** The start and the end of each group of lines that are not part of a table. */
export function sentencesIn(text: string): [number, number][] {
  const lines = text.split('\n');
  const groups: [number, number][] = [];
  let isOpen = false;
  let start = 0;
  lines.forEach((line, i) => {
    const end = start + line.length;
    if (isSentence(line, lines[i - 1], lines[i + 1])) {
      if (isOpen) {
        groups[groups.length - 1][1] = end;
      } else {
        groups.push([start, end]);
      }
      isOpen = true;
    } else if (line.trim()) {
      isOpen = false;
    }
    start = end + 1;
  });
  return groups;
}

function isSentence(line: string, above = '', below = ''): boolean {
  if (!line.trim() || ALIGNED.test(line)) {
    return false;
  }
  const isBesideTable = [above, below].some(
    other => other.trim() && ALIGNED.test(other)
  );
  // pandas prints the type below a column.
  return (
    !isBesideTable ||
    ((line.match(WORDS)?.length ?? 0) >= MIN_WORDS && !/ dtype: /.test(line))
  );
}

function rangeOf(text: Element, start: number, end: number): Range {
  const range = document.createRange();
  range.setStart(...placeOf(text, start));
  range.setEnd(...placeOf(text, end));
  return range;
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
