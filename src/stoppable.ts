const INTERRUPT_INTERVAL = 1000;

interface IWork {
  id: string;
  controller: AbortController;
  interrupt: () => void;
}

/** Work that the person can stop, by the ID of its answer or task, or by the path of its notebook. */
export class StoppableWork {
  /** The signal has the reason once the person stops the work. */
  async do<T>(
    id: string,
    run: (signal: AbortSignal) => Promise<T>,
    interrupt: () => void = () => undefined
  ): Promise<T> {
    const work = { id, controller: new AbortController(), interrupt };
    this._work.add(work);
    try {
      return await run(work.controller.signal);
    } finally {
      this._work.delete(work);
    }
  }

  has(which: (id: string) => boolean): boolean {
    return [...this._work].some(({ id }) => which(id));
  }

  /** Settles when the work has ended. */
  async stop(which: (id: string) => boolean, reason: Error): Promise<void> {
    const stopped = [...this._work].filter(({ id }) => which(id));
    stopped.forEach(({ controller }) => controller.abort(reason));
    // One interrupt does not end code that was already sent, or that catches it.
    for (;;) {
      const left = stopped.filter(work => this._work.has(work));
      if (left.length === 0) {
        return;
      }
      left.forEach(({ interrupt }) => interrupt());
      await new Promise(resolve => setTimeout(resolve, INTERRUPT_INTERVAL));
    }
  }

  private _work = new Set<IWork>();
}
