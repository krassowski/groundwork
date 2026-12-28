import type { YDocument } from '@jupyter/ydoc';
import type { DocumentRegistry } from '@jupyterlab/docregistry';

export type ISavable = Pick<DocumentRegistry.Context, 'isDisposed' | 'save'> & {
  model: Pick<
    DocumentRegistry.IModel,
    'collaborative' | 'dirty' | 'sharedModel' | 'stateChanged'
  >;
};

/**
 * In milliseconds. jupyter-collaboration waits for a second without a change,
 * and jupyter-server-documents for five times as long as its last save took.
 */
const SERVER_SAVE_TIMEOUT = 15_000;

/** The saves of this extension. The promises do not reject. */
const running = new WeakMap<ISavable, Promise<void>>();

/** With jupyter-collaboration, unless the person turned automatic saves off. */
function doesServerSave({ model }: ISavable): boolean {
  const document = model.sharedModel as YDocument<object>;
  return (
    model.collaborative === true &&
    document.awareness.getLocalState()?.autosave !== false
  );
}

/** Settles when the server has saved the document, or after a while. */
function savedByServer({ model }: ISavable): Promise<void> {
  return new Promise(resolve => {
    const end = (): void => {
      clearTimeout(timer);
      model.stateChanged.disconnect(onChange);
      resolve();
    };
    const onChange = (): void => {
      if (!model.dirty) {
        end();
      }
    };
    const timer = setTimeout(end, SERVER_SAVE_TIMEOUT);
    model.stateChanged.connect(onChange);
  });
}

export async function saveDocument(context: ISavable): Promise<void> {
  if (!context.isDisposed && context.model.dirty && doesServerSave(context)) {
    // JupyterLab would ask the person about the file that the server wrote.
    await savedByServer(context);
  }
  // JupyterLab asks the person about a newer file when two saves overlap.
  while (running.has(context)) {
    await running.get(context);
  }
  if (context.isDisposed || !context.model.dirty) {
    return;
  }
  const save = context.save();
  running.set(
    context,
    save.catch(() => undefined).finally(() => running.delete(context))
  );
  await save;
}
