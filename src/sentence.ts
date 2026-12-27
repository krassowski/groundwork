const SENTENCE_CLASS = 'groundwork-sentence';
const BEFORE_CLASS = 'groundwork-before';

export interface ISentenceLook {
  isLarge: boolean;
  /** The line that shows the sentence of an earlier run. */
  before: string | null;
}

/** JupyterLab makes a new element each time that it renders the text. */
const shown = new WeakMap<Element, string>();

/** Changes the look of the first printed line. Without a look, it is plain. */
export function showSentence(text: Element, look: ISentenceLook | null): void {
  const key = JSON.stringify(look);
  if ((shown.get(text) ?? 'null') === key) {
    return;
  }
  shown.set(text, key);
  text.querySelector(`.${BEFORE_CLASS}`)?.remove();
  const large = text.querySelector(`.${SENTENCE_CLASS}`);
  large?.replaceWith(...large.childNodes);
  text.normalize();
  if (!look) {
    return;
  }
  const line = document.createRange();
  line.setStart(text, 0);
  line.setEnd(...endOfFirstLine(text));
  const sentence = document.createElement('span');
  sentence.append(line.extractContents());
  sentence.classList.toggle(SENTENCE_CLASS, look.isLarge);
  line.insertNode(sentence);
  if (look.before !== null) {
    const before = document.createElement('span');
    before.className = BEFORE_CLASS;
    before.textContent = `\n${look.before}`;
    sentence.after(before);
  }
}

function endOfFirstLine(text: Element): [Node, number] {
  const nodes = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  let hasWords = false;
  let node: Node = text;
  while (nodes.nextNode()) {
    node = nodes.currentNode;
    const data = (node as Text).data;
    const start = hasWords ? 0 : data.search(/\S/);
    if (start !== -1) {
      hasWords = true;
      const end = data.indexOf('\n', start);
      if (end !== -1) {
        return [node, end];
      }
    }
  }
  return [node, node instanceof Text ? node.length : node.childNodes.length];
}
