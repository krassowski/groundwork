import type { NotebookPanel } from '@jupyterlab/notebook';
import type { ITableOfContentsTracker } from '@jupyterlab/toc';
import { Signal } from '@lumino/signaling';

import { TableOfContentsMarks } from '../tableOfContents';

describe('TableOfContentsMarks', () => {
  const panel = {} as NotebookPanel;
  let model: {
    headings: { cellRef: object; dataset?: Record<string, string> }[];
    headingsChanged: Signal<object, void>;
    stateChanged: Signal<object, void>;
  };
  let marks: TableOfContentsMarks;

  beforeEach(() => {
    model = {
      headings: [{ cellRef: { model: { id: 'a' } } }],
      headingsChanged: new Signal<object, void>({}),
      stateChanged: new Signal<object, void>({})
    };
    const tracker = { get: () => model };
    marks = new TableOfContentsMarks(
      tracker as unknown as ITableOfContentsTracker
    );
    marks.mark(panel, new Map([['a', 'look']]));
  });

  it('marks a question that waits for the person', () => {
    expect(model.headings[0].dataset).toEqual({ 'data-groundwork': 'look' });
  });

  it('changes the mark when a task of the question gets stuck', () => {
    marks.mark(panel, new Map([['a', 'stuck']]));
    expect(model.headings[0].dataset).toEqual({ 'data-groundwork': 'stuck' });
  });

  it('removes the mark', () => {
    marks.mark(panel, new Map());
    expect(model.headings[0].dataset).toEqual({});
  });
});
