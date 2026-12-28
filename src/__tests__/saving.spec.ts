import { Signal } from '@lumino/signaling';

import { saveDocument } from '../saving';

/** A document whose saves take a while, as with a server. */
class FakeContext {
  isDisposed = false;
  awareness = { autosave: true };
  model = {
    collaborative: false,
    dirty: true,
    sharedModel: { awareness: { getLocalState: () => this.awareness } },
    stateChanged: new Signal<object, void>({})
  };
  running = 0;
  most = 0;
  count = 0;
  fails = false;
  /** Whether the document changes while a save runs. */
  changed = false;

  save = async (): Promise<void> => {
    this.count += 1;
    this.running += 1;
    this.most = Math.max(this.most, this.running);
    await new Promise(resolve => setTimeout(resolve, 10));
    this.running -= 1;
    if (this.fails) {
      throw new Error('ModalCancelError');
    }
    this.model.dirty = this.changed;
    this.changed = false;
  };
}

describe('saveDocument', () => {
  let context: FakeContext;
  const save = (): Promise<void> => saveDocument(context as any);

  const started = async (): Promise<void> => {
    while (context.running === 0) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    context = new FakeContext();
  });

  it('waits for the save before it', async () => {
    const first = save();
    await started();
    context.changed = true;
    await Promise.all([first, save()]);
    expect([context.count, context.most]).toEqual([2, 1]);
  });

  it('runs one save for all that wait', async () => {
    const first = save();
    await started();
    context.changed = true;
    const waiting = [save(), save()];
    await Promise.all([first, ...waiting]);
    expect(context.count).toBe(2);
  });

  it('leaves the save method of JupyterLab in place', async () => {
    const own = context.save;
    await save();
    expect(context.save).toBe(own);
  });

  it('goes on after the person cancels a save', async () => {
    context.fails = true;
    await expect(save()).rejects.toThrow();
    context.fails = false;
    await save();
    expect(context.count).toBe(2);
  });

  it('does not save a document without changes', async () => {
    context.model.dirty = false;
    await save();
    expect(context.count).toBe(0);
  });

  describe('with jupyter-collaboration', () => {
    beforeEach(() => {
      context.model.collaborative = true;
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('leaves the save to the server, which can be slow', async () => {
      const saved = save();
      await jest.advanceTimersByTimeAsync(10_000);
      context.model.dirty = false;
      context.model.stateChanged.emit();
      await saved;
      expect(context.count).toBe(0);
    });

    it('saves a document that the server does not save', async () => {
      void save();
      await jest.advanceTimersByTimeAsync(15_000);
      expect(context.count).toBe(1);
    });

    it('saves without waiting when automatic saves are off', async () => {
      context.awareness.autosave = false;
      void save();
      await jest.advanceTimersByTimeAsync(0);
      expect(context.count).toBe(1);
    });
  });
});
