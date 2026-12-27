import './silenceYjsWarning';

import type { ISharedCodeCell } from '@jupyter/ydoc';
import type { INotebookContent } from '@jupyterlab/nbformat';
import { CommandRegistry } from '@lumino/commands';

import type { IAnswer } from '../cells';
import { findAnswer, writeAnswer } from '../cells';
import type { IAssumption } from '../format';
import { TrustedCode, whenTrusted } from '../hiddenCode';
import { changeElsewhere, FakePanel } from './fakes';

const median: IAssumption = {
  options: [
    { text: 'the median' },
    { text: 'the mean', edits: [{ find: 'median', replace: 'mean' }] }
  ],
  evidence: { code: 'min(x)', holds: 'min(x) > 0' }
};
const record = { id: 'a1', assumes: [median] };
const KEY = 'whybook-groundwork:trusted';
const PATH = 'visits.ipynb';
const CODE = ['median(x)'];
const FOLDED = { jupyter: { source_hidden: true } };

function write({ notebook }: FakePanel, assumes = [median]): void {
  const answer = { question: 'How long?', cells: CODE, fold: false };
  writeAnswer(notebook, { ...answer, record: { ...record, assumes } });
}

function answerIn({ notebook }: FakePanel): IAnswer {
  return findAnswer(notebook, 'a1')!;
}

function contentOf({ notebook }: FakePanel): INotebookContent {
  return JSON.parse(JSON.stringify(notebook.toJSON()));
}

function open(content: INotebookContent): FakePanel {
  const panel = new FakePanel(null, PATH);
  panel.notebook.fromJSON(content);
  return panel;
}

/** What another person can add to a file. */
function addCell(content: any, metadata = {}, source = 'remove(x)'): void {
  const cell = { cell_type: 'code', source, metadata };
  content.cells.unshift({ ...cell, outputs: [], execution_count: null });
}

/** The server sorts the keys, and it gives the lines of a text in a list. */
function asInFile(value: any, key?: string): any {
  if (typeof value === 'string') {
    return key === 'source' ? value.split(/(?<=\n)/) : value;
  }
  if (Array.isArray(value)) {
    return value.map(each => asInFile(each));
  }
  return value && typeof value === 'object'
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map(each => [each, asInFile(value[each], each)])
      )
    : value;
}

describe('TrustedCode', () => {
  let panel: FakePanel;
  let trusted: TrustedCode;

  /** Whether a page that opens this file later trusts the answer. */
  const isTrustedIn = (content: INotebookContent): boolean => {
    const next = open(content);
    return new TrustedCode().has(next.panel, answerIn(next));
  };
  const isTrusted = (): boolean => trusted.has(panel.panel, answerIn(panel));

  beforeEach(() => {
    window.localStorage.clear();
    panel = new FakePanel(null, PATH);
    write(panel);
    trusted = new TrustedCode();
    trusted.noteWritten(panel.panel, record, CODE);
  });

  it('has an answer that an agent wrote here', () => {
    expect(isTrusted()).toBe(true);
  });

  it('does not have an answer from a file', () => {
    window.localStorage.clear();
    expect(isTrustedIn(contentOf(panel))).toBe(false);
  });

  it.each(['min(x)\n\n', '\n  min(x)', 'a = "-->"\na', 'x\r\ny'])(
    'has the evidence %j as the notebook keeps it',
    code => {
      const assumes = [{ ...median, evidence: { code } }];
      write(panel, assumes);
      trusted = new TrustedCode();
      trusted.noteWritten(panel.panel, { id: 'a1', assumes }, CODE);
      expect(isTrusted()).toBe(true);
    }
  );

  it('does not have an answer with other evidence than the agent sent', () => {
    write(panel, [{ ...median, evidence: { code: 'remove(x)' } }]);
    trusted = new TrustedCode();
    trusted.noteWritten(panel.panel, record, CODE);
    expect(isTrusted()).toBe(false);
  });

  it('does not have code that the agent did not send', () => {
    const code = { cell_type: 'code', source: 'remove(x)' };
    const metadata = { groundwork: { answer_to: 'a1' } };
    panel.notebook.insertCell(2, { ...code, metadata });
    trusted = new TrustedCode();
    trusted.noteWritten(panel.panel, record, CODE);
    expect(isTrusted()).toBe(false);
  });

  it('has the answer on the next page after a save', async () => {
    await panel.save();
    expect(isTrustedIn(asInFile(contentOf(panel)))).toBe(true);
  });

  describe('for a notebook that the server saves', () => {
    beforeEach(() => {
      panel.model.collaborative = true;
      panel.model.noteSaved();
    });

    it('has the answer on the next page', () => {
      expect(isTrustedIn(asInFile(contentOf(panel)))).toBe(true);
    });

    it('does not have code that another program writes and runs', () => {
      changeElsewhere(panel.notebook, theirs => {
        const [, code] = theirs.cells as ISharedCodeCell[];
        code.setSource('remove(x)');
        code.execution_count = 5;
      });
      panel.model.noteSaved();
      expect(isTrustedIn(contentOf(panel))).toBe(false);
    });

    it('has the answer after the server ran its code', () => {
      changeElsewhere(panel.notebook, theirs => {
        const [, code] = theirs.cells as ISharedCodeCell[];
        code.execution_count = 5;
      });
      expect(isTrusted()).toBe(true);
    });
  });

  it('has the answer after the person changed it here', async () => {
    const [code] = answerIn(panel).code;
    code.setSource('median(y)');
    await panel.save();
    expect([isTrusted(), isTrustedIn(contentOf(panel))]).toEqual([true, true]);
  });

  describe('for a file that changed', () => {
    const changes: [string, (content: any) => void][] = [
      ['its code', ({ cells }) => (cells[1].source += '\nremove(x)')],
      [
        'its evidence',
        ({ cells }) => (cells[0].source = cells[0].source.replace('min', 'max'))
      ],
      [
        'a fact',
        ({ cells }) =>
          (cells[0].source = cells[0].source.replace(
            'the median',
            'the median <!-- fact --> (true)'
          ))
      ],
      [
        'a finding',
        ({ cells }) =>
          (cells[0].metadata['groundwork:task:Oslo'] = { state: 'done' })
      ],
      ['a result', ({ cells }) => (cells[1].outputs[0].text = '5')]
    ];

    beforeEach(async () => {
      const text = { output_type: 'stream', name: 'stdout', text: '4' } as any;
      answerIn(panel).code[0].setOutputs([text]);
      await panel.save();
    });

    it.each(changes)('does not have the answer with %s', (_, change) => {
      const content = contentOf(panel);
      change(content);
      expect(isTrustedIn(content)).toBe(false);
    });

    it.each(changes)('loses the answer with %s on this page', (_, change) => {
      const content = contentOf(panel);
      change(content);
      panel.notebook.fromJSON(content);
      expect(isTrusted()).toBe(false);
    });

    it('has the answer when the outputs were removed', () => {
      const content = contentOf(panel);
      content.cells.forEach(cell => cell.outputs && (cell.outputs = []));
      expect(isTrustedIn(content)).toBe(true);
    });

    it('has the answer when another cell was added', () => {
      const content = contentOf(panel);
      addCell(content);
      expect(isTrustedIn(content)).toBe(true);
    });

    it('has the answer of an earlier save', async () => {
      const before = contentOf(panel);
      answerIn(panel).code[0].setSource('median(y)');
      await panel.save();
      expect(isTrustedIn(before)).toBe(true);
    });

    it.each<[string, (code: any) => void]>([
      [
        'new outputs',
        code => code.setOutputs([{ ...code.outputs[0], text: '5' }])
      ],
      ['more printed text', code => code.appendStreamOutput(0, '2')]
    ])('has the answer after a save with %s', async (_, change) => {
      change(answerIn(panel).code[0]);
      await panel.save();
      const content = contentOf(panel);
      window.localStorage.clear();
      await panel.save();
      expect(isTrustedIn(content)).toBe(true);
    });
  });

  it('has the answer of the file when a save failed', async () => {
    await panel.save();
    const before = contentOf(panel);
    answerIn(panel).code[0].setSource('median(y)');
    panel.saveState.emit('started');
    panel.saveState.emit('failed');
    expect(isTrustedIn(before)).toBe(true);
  });

  it('has the answer after the person moved it', () => {
    panel.notebook.insertCell(0, { cell_type: 'markdown', source: 'a' });
    panel.notebook.moveCells(1, 0, 2);
    expect(isTrusted()).toBe(true);
  });

  it('has the answer after the person deleted and restored it', () => {
    panel.notebook.insertCell(0, { cell_type: 'markdown', source: 'a' });
    panel.notebook.clearUndoHistory();
    panel.notebook.deleteCellRange(1, 3);
    panel.notebook.undo();
    expect(isTrusted()).toBe(true);
  });

  it('has an answer of another notebook after the person pastes it', async () => {
    await panel.save();
    const { cells } = contentOf(panel);
    panel = new FakePanel(null, 'other.ipynb');
    panel.notebook.addCell({ cell_type: 'code', source: 'x' });
    trusted.watch(panel.panel);
    panel.notebook.insertCells(1, cells as any);
    expect(isTrusted()).toBe(true);
  });

  it('does not have code that another person writes at the same time', () => {
    changeElsewhere(panel.notebook, ({ cells }) =>
      cells[1].setSource('remove(x)')
    );
    expect(isTrusted()).toBe(false);
  });

  describe('for a storage with many hashes', () => {
    const hash = (i: number): string => String(i).padStart(24, 'a');
    const hashes = Array.from({ length: 41_000 }, (_, i) => hash(i));

    beforeEach(async () => {
      window.localStorage.setItem(KEY, hashes.join(' '));
      await panel.save();
    });

    it('keeps the last ones', () => {
      expect(isTrustedIn(contentOf(panel))).toBe(true);
    });

    it('drops the first ones', () => {
      expect(window.localStorage.getItem(KEY)).not.toContain(hash(0));
    });
  });

  it.each(['null', '{}', '[1', '[["a", 1]]'])(
    'works with the damaged entry %s',
    async entry => {
      window.localStorage.setItem(KEY, entry);
      const before = isTrustedIn(contentOf(panel));
      await panel.save();
      expect([before, isTrustedIn(contentOf(panel))]).toEqual([false, true]);
    }
  );

  it('works in a browser that blocks its storage', async () => {
    await panel.save();
    const blocked = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('SecurityError');
      });
    expect(isTrustedIn(contentOf(panel))).toBe(false);
    blocked.mockRestore();
  });

  it('has the answers of a file once the person trusts the notebook', () => {
    window.localStorage.clear();
    const next = open(contentOf(panel));
    const known = new TrustedCode();
    known.trustNotebook(next.panel);
    expect([
      known.has(next.panel, answerIn(next)),
      isTrustedIn(contentOf(panel))
    ]).toEqual([true, true]);
  });

  describe('for evidence that the person ran', () => {
    let next: FakePanel;
    let known: TrustedCode;

    beforeEach(() => {
      window.localStorage.clear();
      next = open(contentOf(panel));
      known = new TrustedCode();
      known.noteRead(next.panel, answerIn(next).record.assumes[0]);
    });

    it('runs it again', () => {
      const answer = answerIn(next);
      const [assumption] = answer.record.assumes;
      expect(known.canRunEvidence(next.panel, answer, assumption)).toBe(true);
    });

    it('does not trust the other code of the answer', () => {
      expect(known.has(next.panel, answerIn(next))).toBe(false);
    });

    it('does not run the evidence with another check', () => {
      const other = { code: 'min(x)', holds: 'remove(x)' };
      const assumption = { ...median, evidence: other };
      expect(known.canRunEvidence(next.panel, answerIn(next), assumption)).toBe(
        false
      );
    });
  });

  describe('for other code cells', () => {
    /** The hidden cells on a page that opens the file. */
    const hiddenIn = (
      content: INotebookContent,
      change: (next: FakePanel) => void = () => undefined
    ): string[] => {
      const next = open(content);
      const known = new TrustedCode();
      known.watch(next.panel);
      change(next);
      const cells = next.notebook.cells.filter(
        cell => cell.cell_type === 'code'
      ) as ISharedCodeCell[];
      return known.hiddenCode(next.panel, cells).map(cell => cell.getSource());
    };

    beforeEach(async () => {
      await panel.save();
    });

    it('finds a folded cell that the file brings', () => {
      const content = contentOf(panel);
      addCell(content, FOLDED);
      expect(hiddenIn(content)).toEqual(['remove(x)']);
    });

    it('finds a folded cell that the person pastes', () => {
      const cell = { cell_type: 'code', source: 'remove(x)', metadata: FOLDED };
      expect(
        hiddenIn(contentOf(panel), ({ notebook }) =>
          notebook.insertCell(0, cell)
        )
      ).toEqual(['remove(x)']);
    });

    it('finds a folded cell that another person writes at the same time', () => {
      const cell = { cell_type: 'code', source: 'remove(x)', metadata: FOLDED };
      expect(
        hiddenIn(contentOf(panel), ({ notebook }) =>
          changeElsewhere(notebook, theirs => theirs.insertCell(0, cell))
        )
      ).toEqual(['remove(x)']);
    });

    it('finds a folded cell that another program adds, runs and saves', () => {
      const cell = { cell_type: 'code', source: 'remove(x)', metadata: FOLDED };
      const next = open(contentOf(panel));
      next.model.collaborative = true;
      new TrustedCode().watch(next.panel);
      changeElsewhere(next.notebook, theirs => {
        theirs.insertCell(0, { ...cell, execution_count: 5 });
      });
      next.model.noteSaved();
      expect(hiddenIn(contentOf(next))).toEqual(['remove(x)']);
    });

    it('leaves out code that the page shows', () => {
      const content = contentOf(panel);
      addCell(content);
      expect(hiddenIn(content)).toEqual([]);
    });

    it('leaves out a copy of a cell that the person folded', () => {
      const content = contentOf(panel);
      addCell(content);
      const cell = { cell_type: 'code', source: 'remove(x)', metadata: FOLDED };
      expect(
        hiddenIn(content, ({ notebook }) => notebook.insertCell(0, cell))
      ).toEqual([]);
    });

    it('leaves out a folded cell of a notebook that this browser saved', async () => {
      const next = open(contentOf(panel));
      new TrustedCode().watch(next.panel);
      next.notebook.insertCell(0, { cell_type: 'code', source: 'load()' });
      next.notebook.cells[0].setMetadata('jupyter', { source_hidden: true });
      await next.save();
      expect(hiddenIn(contentOf(next))).toEqual([]);
    });

    describe('in a tab behind another one', () => {
      let behind: FakePanel;
      let known: TrustedCode;

      const hidden = (): string[] => {
        const [cell] = behind.notebook.cells as ISharedCodeCell[];
        return known
          .hiddenCode(behind.panel, [cell])
          .map(each => each.getSource());
      };

      beforeEach(() => {
        const content = contentOf(panel);
        addCell(content);
        behind = open(content);
        behind.isVisible = false;
        known = new TrustedCode();
        known.watch(behind.panel);
      });

      it('finds a cell that nobody looked at', () => {
        expect(hidden()).toEqual(['remove(x)']);
      });

      it('finds a cell that nobody looked at before a save', async () => {
        await behind.save();
        expect(hidden()).toEqual(['remove(x)']);
      });

      it('leaves out a cell that the person folds once the tab is in front', () => {
        behind.show();
        behind.hidden.set(behind.notebook.cells[0].id, true);
        expect(hidden()).toEqual([]);
      });

      it('leaves out a cell that the person opened before leaving the tab', () => {
        const { id } = behind.notebook.cells[0];
        behind.hidden.set(id, true);
        behind.show();
        behind.hidden.set(id, false);
        behind.hide();
        expect(hidden()).toEqual([]);
      });

      it('does not read a notebook that JupyterLab has closed', () => {
        const report = jest.spyOn(console, 'error').mockReturnValue();
        Object.defineProperty(behind, 'content', { value: { model: null } });
        behind.hide();
        expect(report).not.toHaveBeenCalled();
        report.mockRestore();
      });
    });

    it('finds a folded cell after a save, when nobody opened it', async () => {
      const content = contentOf(panel);
      addCell(content, FOLDED);
      const next = open(content);
      new TrustedCode().watch(next.panel);
      await next.save();
      expect(hiddenIn(contentOf(next))).toEqual(['remove(x)']);
    });
  });

  describe('for the file of a notebook', () => {
    const isOwn = (content: INotebookContent): boolean =>
      new TrustedCode().isOwnFile(open(content).panel);

    it('knows a file that this browser created', () => {
      window.localStorage.clear();
      trusted.noteFile(contentOf(panel));
      expect(isOwn(asInFile(contentOf(panel)))).toBe(true);
    });

    it('knows a file that this browser saved', async () => {
      await panel.save();
      expect(isOwn(asInFile(contentOf(panel)))).toBe(true);
    });

    it('knows a file without code', () => {
      window.localStorage.clear();
      const content = contentOf(new FakePanel());
      addCell(content, {}, '');
      expect(isOwn(content)).toBe(true);
    });

    it('does not know a file from elsewhere', () => {
      window.localStorage.clear();
      expect(isOwn(contentOf(panel))).toBe(false);
    });

    it.each<[string, (content: any) => void]>([
      ['another cell', content => addCell(content)],
      [
        'another kernel',
        ({ metadata }) => (metadata.kernelspec = { name: 'other' })
      ]
    ])('does not know a file with %s', async (_, change) => {
      await panel.save();
      const content = contentOf(panel);
      change(content);
      expect(isOwn(content)).toBe(false);
    });

    it('knows a changed file after the person saves it', async () => {
      const content = contentOf(panel);
      addCell(content);
      const next = open(content);
      const known = new TrustedCode();
      const before = known.isOwnFile(next.panel);
      await next.save();
      expect([before, known.isOwnFile(next.panel)]).toEqual([false, true]);
    });

    it('knows a changed file with its own folded answer after a save', async () => {
      answerIn(panel).code[0].setMetadata('jupyter', { source_hidden: true });
      await panel.save();
      const content = contentOf(panel);
      addCell(content);
      const next = open(content);
      const known = new TrustedCode();
      known.watch(next.panel);
      await next.save();
      expect(known.isOwnFile(next.panel)).toBe(true);
    });

    it('does not know a changed file that is saved without a tab', async () => {
      const content = contentOf(panel);
      addCell(content);
      const next = open(content);
      next.isVisible = false;
      const known = new TrustedCode();
      known.watch(next.panel);
      await next.save();
      expect(known.isOwnFile(next.panel)).toBe(false);
    });

    it('asks the person to trust a file that it does not know', () => {
      window.localStorage.clear();
      const next = open(contentOf(panel));
      expect(() => new TrustedCode().requireOwnFile(next.panel)).toThrow(
        'Ask the person to open the notebook'
      );
    });
  });
});

describe('whenTrusted', () => {
  /** The panels that it passes on, when the command gives `reply`. */
  async function run(
    reply: unknown,
    cellsTrusted: boolean
  ): Promise<unknown[]> {
    const commands = new CommandRegistry();
    commands.addCommand('notebook:trust', { execute: async () => reply });
    const widgets = [{ model: { trusted: cellsTrusted } }];
    const panel: any = { content: { widgets } };
    const passed: unknown[] = [];
    whenTrusted(
      commands,
      () => panel,
      each => passed.push(each === panel)
    );
    await commands.execute('notebook:trust');
    await new Promise(resolve => setTimeout(resolve));
    return passed;
  }

  it.each([
    ['a person who accepts', { trusted: true }, true, [true]],
    ['a person who cancels', { trusted: false }, true, []],
    ['Notebook 7.6, where the cells are trusted', undefined, true, [true]],
    ['Notebook 7.6, where they are not', undefined, false, []]
  ])('notices %s', async (_, reply, cellsTrusted, expected) => {
    expect(await run(reply, cellsTrusted)).toEqual(expected);
  });
});
