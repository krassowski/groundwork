import type { NotebookPanel } from '@jupyterlab/notebook';
import type { TranslationBundle } from '@jupyterlab/translation';

import { findAnswer } from './cells';
import { showQuestion } from './follow';

const BUTTON_CLASS = 'groundwork-new-answer';

/** For a person who is working elsewhere in the notebook. */
export function showNewAnswerButton(
  panel: NotebookPanel,
  id: string,
  trans: TranslationBundle
): void {
  panel.node.querySelector(`.${BUTTON_CLASS}`)?.remove();
  const button = document.createElement('button');
  button.type = 'button';
  button.className = BUTTON_CLASS;
  button.textContent = trans.__('New answer below');
  const remove = (): void => {
    panel.node.removeEventListener('scroll', onScroll, true);
    button.remove();
  };
  const onScroll = (): void => {
    if (isShown(panel, id)) {
      remove();
    }
  };
  button.addEventListener('click', () => {
    remove();
    void showQuestion(panel, id);
  });
  if (isShown(panel, id)) {
    return;
  }
  panel.node.addEventListener('scroll', onScroll, true);
  panel.node.append(button);
}

function isShown(panel: NotebookPanel, id: string): boolean {
  const { model, widgets, node } = panel.content;
  const answer = model && findAnswer(model.sharedModel, id);
  const cell = answer && widgets[answer.index];
  if (!cell?.isAttached) {
    return false;
  }
  const { top } = cell.node.getBoundingClientRect();
  const area = node.getBoundingClientRect();
  return top >= area.top && top < area.bottom;
}
