import './silenceYjsWarning';

import { taskId } from '../format';
import { showCells, shownCells } from '../shownCells';
import { showTask } from '../taskCells';
import { writeSplit } from '../tasks';
import { writeQuestion } from '../text';
import { FakePanel } from './fakes';

const CLOSED = { 'jp-MarkdownHeadingCollapsed': true };

describe('shownCells', () => {
  let panel: FakePanel;

  const add = (source: string, metadata = {}, cell_type = 'code'): void => {
    panel.notebook.addCell({ cell_type, source, metadata });
  };
  const addText = (source: string, metadata = {}): void =>
    add(source, metadata, 'markdown');
  const shown = (): string[] => {
    const ids = shownCells(panel.panel);
    return panel.notebook.cells
      .filter(cell => ids.has(cell.id))
      .map(cell => cell.getSource());
  };

  beforeEach(() => {
    panel = new FakePanel();
  });

  it.each([true, 1])('leaves out a cell with source_hidden %s', value => {
    add('a', { jupyter: { source_hidden: value } });
    add('b');
    expect(shown()).toEqual(['b']);
  });

  it('leaves out the cells below a closed heading', () => {
    addText('## A', CLOSED);
    add('a');
    addText('### B');
    add('b');
    addText('## C');
    add('c');
    expect(shown()).toEqual(['## A', '## C', 'c']);
  });

  it('leaves out the cells up to a level 1 while the level is not known', () => {
    addText('## A', CLOSED);
    addText('## B');
    add('b');
    panel.content.widgets[0].headingsResolved = false;
    expect(shown()).toEqual(['## A']);
  });

  describe('with a split question that a file brings', () => {
    let id: string;

    beforeEach(() => {
      const request = {
        question: 'Which?',
        instructions: '',
        tasks: ['Chile', 'Peru'],
        where: 'cells' as const,
        folder: 'c'
      };
      id = writeSplit(panel.notebook, request, 'c').id;
      const place = { question: id, name: 'Chile' };
      const text = writeQuestion('Chile', {
        id: taskId(place),
        assumes: [],
        task: place
      });
      addText(text);
    });

    it('leaves out the code of a closed task', () => {
      add('a', { groundwork: { answer_to: `${id}/Chile` } });
      expect(shown()).not.toContain('a');
    });

    it('leaves out the code below a closed task without a link to it', () => {
      add('a');
      expect(shown()).not.toContain('a');
    });

    it('has the code of a task that the person opened', () => {
      add('a', { groundwork: { answer_to: `${id}/Chile` } });
      showTask(panel.panel, id, 'Chile');
      expect(shown()).toContain('a');
    });
  });

  it('has a cell that the page opened without a change of the file', () => {
    add('a', { jupyter: { source_hidden: true } });
    showCells(panel.panel, panel.notebook.cells);
    expect(shown()).toEqual(['a']);
  });
});
