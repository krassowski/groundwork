import type { NotebookPanel } from '@jupyterlab/notebook';

import { findAnswer } from './cells';

const MOVE_EVENTS = ['wheel', 'keydown', 'pointerdown'] as const;

/** How long after a key press the person still types, in milliseconds. */
const TYPING_PAUSE = 15_000;

/** Only the newest answer is followed. */
const followed = new WeakMap<NotebookPanel, string>();

let lastKey = -Infinity;
window.addEventListener(
  'keydown',
  () => {
    lastKey = performance.now();
  },
  true
);

export function cellTypedIn(panel: NotebookPanel): string | null {
  const { activeCell, mode } = panel.content;
  return mode === 'edit' &&
    panel.node.contains(document.activeElement) &&
    performance.now() - lastKey < TYPING_PAUSE
    ? (activeCell?.model.id ?? null)
    : null;
}

/** Show the text of a new or changed answer instead of its source. */
export function renderQuestion(panel: NotebookPanel, id: string): void {
  const answer = findAnswer(panel.content.model!.sharedModel, id);
  const ids = [answer?.cell, ...(answer?.text ?? [])].map(cell => cell?.id);
  for (const cell of panel.content.widgets) {
    if (ids.includes(cell.model.id) && 'rendered' in cell) {
      if (cell.rendered) {
        // JupyterLab renders a change after a second without another one.
        cell.update();
      }
      cell.rendered = true;
    }
  }
}

/** Scroll to a question or a cell without a change of the selected cell. */
export async function showQuestion(
  panel: NotebookPanel,
  id: string
): Promise<void> {
  const notebook = panel.content.model!.sharedModel;
  const index =
    findAnswer(notebook, id)?.index ??
    notebook.cells.findIndex(cell => cell.id === id);
  if (index === -1) {
    return;
  }
  try {
    await panel.content.scrollToItem(index, 'start');
  } catch {
    // A newer scroll replaces this one.
  }
}

/** Scrolls again after the code has run, because outputs move the cells. */
export async function followAnswer(
  panel: NotebookPanel,
  id: string,
  finished: Promise<unknown>,
  showButton: () => void
): Promise<void> {
  if (!panel.isVisible) {
    return;
  }
  if (cellTypedIn(panel) || isReading(panel)) {
    showButton();
    return;
  }
  followed.set(panel, id);
  let moved = false;
  const stop = (): void => {
    moved = true;
  };
  MOVE_EVENTS.forEach(type => panel.node.addEventListener(type, stop, true));
  try {
    await showQuestion(panel, id);
    await finished.catch(() => undefined);
    if (!moved && panel.isVisible && followed.get(panel) === id) {
      await showQuestion(panel, id);
    }
  } finally {
    MOVE_EVENTS.forEach(type =>
      panel.node.removeEventListener(type, stop, true)
    );
  }
}

const READING_PAUSE = 5000;

const lastWheel = new WeakMap<Node, number>();
window.addEventListener(
  'wheel',
  event => {
    const notebook = (event.target as Element).closest?.('.jp-NotebookPanel');
    if (notebook) {
      lastWheel.set(notebook, performance.now());
    }
  },
  { capture: true, passive: true }
);

function isReading(panel: NotebookPanel): boolean {
  const last = lastWheel.get(panel.node) ?? -Infinity;
  return performance.now() - last < READING_PAUSE;
}
