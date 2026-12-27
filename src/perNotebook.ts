import type { ISharedNotebook } from '@jupyter/ydoc';

/** Values for each notebook, because a copy of a notebook has the same IDs. */
export class PerNotebook<T> {
  constructor(private _create: () => T) {}

  of(notebook: ISharedNotebook): T {
    let value = this._values.get(notebook);
    if (value === undefined) {
      value = this._create();
      this._values.set(notebook, value);
    }
    return value;
  }

  private _values = new WeakMap<ISharedNotebook, T>();
}
