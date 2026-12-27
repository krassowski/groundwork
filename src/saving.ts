import type { YDocument } from '@jupyter/ydoc';
import type { DocumentRegistry } from '@jupyterlab/docregistry';

export type ISavable = Pick<DocumentRegistry.Context, 'isDisposed' | 'save'> & {
  model: Pick<
    DocumentRegistry.IModel,
    'collaborative' | 'dirty' | 'sharedModel' | 'stateChanged'
  >;
};

/** In milliseconds. The server waits for a second without a change. */
const SERVER_SAVE_TIMEOUT = 5000;

/** The promises do not reject. */
const last = new WeakMap<ISavable, Promise<void>>();

/** When two saves overlap, JupyterLab asks the person about a newer file. */
function queueSaves(context: ISavable): void {
  const save = context.save.bind(context);
  let waiting: Promise<void> | null = null;
  const start = async (): Promise<void> => {
    waiting = null;
    if (!context.isDisposed) {
      await save();
    }
  };
  context.save = () => {
    if (!waiting) {
      waiting = last.get(context)!.then(start);
      last.set(
        context,
        waiting.catch(() => undefined)
      );
    }
    return waiting;
  };
  last.set(context, Promise.resolve());
}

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
  if (context.model.dirty && doesServerSave(context)) {
    // JupyterLab would ask the person about the file that the server wrote.
    await savedByServer(context);
  }
  if (!last.has(context)) {
    queueSaves(context);
  }
  await last.get(context);
  if (!context.isDisposed && context.model.dirty) {
    await context.save();
  }
}
