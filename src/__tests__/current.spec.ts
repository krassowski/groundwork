import { Signal } from '@lumino/signaling';

import { CurrentNotebook } from '../current';

/** A view of a document, such as the notebook in Whybook. */
class FakeView {
  constructor(path: string) {
    this.context = { path, localPath: path, isDisposed: false };
  }

  context: { path: string; localPath: string; isDisposed: boolean };
}

describe('CurrentNotebook', () => {
  let shell: any;
  let tracker: any;
  let current: CurrentNotebook;

  const show = (view: FakeView | object): void => {
    shell.currentWidget = view;
    shell.currentChanged.emit();
  };

  beforeEach(() => {
    shell = {
      currentWidget: null,
      currentChanged: new Signal<object, any>({})
    };
    tracker = { currentWidget: null };
    const documents = {
      contextForWidget: (view: Partial<FakeView>) => view.context,
      registry: {
        getFileTypesForPath: (path: string) => [
          { contentType: path.endsWith('.ipynb') ? 'notebook' : 'file' }
        ]
      }
    };
    current = new CurrentNotebook(shell, documents as any, tracker);
  });

  it('has no path without a notebook', () => {
    expect(current.path).toBeNull();
  });

  it('is the notebook that another view shows', () => {
    show(new FakeView('visits.ipynb'));
    expect(current.path).toBe('visits.ipynb');
  });

  it('stays while the person looks at something else', () => {
    show(new FakeView('visits.ipynb'));
    show(new FakeView('visits.csv'));
    show({});
    expect(current.path).toBe('visits.ipynb');
  });

  it('is the notebook in the last tab once the view is closed', () => {
    const view = new FakeView('visits.ipynb');
    show(view);
    view.context.isDisposed = true;
    tracker.currentWidget = new FakeView('other.ipynb');
    expect(current.path).toBe('other.ipynb');
  });
});
