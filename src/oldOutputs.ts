import type { Cell } from '@jupyterlab/cells';
import { CodeCell } from '@jupyterlab/cells';

const OLD_OUTPUTS_CLASS = 'groundwork-old-outputs';

/** Show the old outputs in a pale colour until the new ones arrive. */
export function keepOldOutputs(cell: Cell): () => void {
  if (!(cell instanceof CodeCell) || !cell.outputArea?.node.isConnected) {
    return () => undefined;
  }
  const { model, node } = cell.outputArea;
  if (model.length === 0) {
    return () => undefined;
  }
  const copy = node.cloneNode(true) as HTMLElement;
  copy.classList.add(OLD_OUTPUTS_CLASS);
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  const remove = (): void => {
    model.changed.disconnect(onChange);
    copy.remove();
  };
  const onChange = (): void => {
    if (model.length > 0) {
      remove();
    } else {
      node.after(copy);
    }
  };
  model.changed.connect(onChange);
  return remove;
}
