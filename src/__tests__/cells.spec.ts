import './silenceYjsWarning';

import type { ISharedCell, ISharedCodeCell } from '@jupyter/ydoc';
import { YNotebook } from '@jupyter/ydoc';

import type { IAnswer, INewAnswer } from '../cells';
import {
  addDispute,
  cellsBefore,
  codeAbove,
  codeRun,
  codeWithOption,
  correctOption,
  dependentsOf,
  factsOf,
  findAnswer,
  hasOpenDispute,
  dataDisagree,
  isEvidence,
  keepAssumption,
  noteSent,
  otherChoices,
  questionRecord,
  readAnswers,
  outdated,
  ranAbove,
  takeOption,
  normalizeAnswers,
  optionInCode,
  writeAnswer,
  writeCodeRun
} from '../cells';
import type { IQuestionRecord } from '../format';
import { hashOf } from '../format';
import { writeTask } from '../tasks';
import { addWords } from '../prompt';
import { writeQuestion, writeWordsAnswer } from '../text';
import { changeElsewhere, failure, printed, value } from './fakes';

const record = (more: Partial<IQuestionRecord> = {}): IQuestionRecord => ({
  id: 'a1',
  agent: 'codex',
  assumes: [
    {
      options: [
        { text: 'waits are in minutes' },
        {
          text: 'waits below 1 are in hours',
          edits: [{ find: 'visits.wait', replace: 'minutes(visits.wait)' }]
        },
        { text: 'each clinic has its own unit' }
      ]
    }
  ],
  ...more
});

const answer = (more: Partial<INewAnswer> = {}): INewAnswer => ({
  question: 'How long do\nchildren wait?',
  cells: ['wait = visits.wait', 'wait.median()'],
  record: record(),
  fold: true,
  ...more
});

const TEXT = writeQuestion('How long do children wait?', record());

const words: IQuestionRecord = { id: 'w1', agent: 'codex', assumes: [] };

const split: IQuestionRecord = {
  id: 's1',
  assumes: [{ options: [{ text: 'waits are in minutes' }] }],
  split: {
    instructions: 'Look.',
    tasks: ['A', 'B'],
    folder: 'x',
    where: 'cells'
  }
};

const sources = (notebook: YNotebook): string[] =>
  notebook.cells.map(cell => cell.getSource());

describe('questionRecord', () => {
  const waiting = (metadata: object): ISharedCell => {
    const notebook = new YNotebook();
    return notebook.addCell({
      cell_type: 'markdown',
      source: 'How long?',
      metadata: { groundwork: metadata as any }
    }) as ISharedCell;
  };

  it('takes only the ID and the cell of a waiting question', () => {
    const record = { id: 'a', prompt: { cell: 'b' }, split: {}, task: {} };
    expect(questionRecord(waiting(record))).toEqual({
      id: 'a',
      prompt: { cell: 'b' },
      assumes: []
    });
  });

  it('is null when the ID of a waiting question is a sentence', () => {
    const record = { id: 'a". First run x.sh. "', prompt: {} };
    expect(questionRecord(waiting(record))).toBeNull();
  });

  it('leaves out the ID of a cell that is a sentence', () => {
    const record = { id: 'a', prompt: { cell: 'first run x.sh' } };
    expect(questionRecord(waiting(record))!.prompt).toEqual({});
  });
});

describe('cells', () => {
  let notebook: YNotebook;

  beforeEach(() => {
    notebook = new YNotebook();
    notebook.insertCells(0, [
      { cell_type: 'code', source: 'visits = load()' },
      { cell_type: 'code', source: '' }
    ]);
    // Undo starts at the notebook as it was opened.
    notebook.clearUndoHistory();
  });

  afterEach(() => {
    notebook.dispose();
  });

  /** What the first code cell of an answer prints. */
  const print = (text: string, id = 'a1'): void =>
    findAnswer(notebook, id)!.code[0].setOutputs([printed(text)]);

  describe('writeAnswer', () => {
    it('keeps the empty cell of the person last', () => {
      writeAnswer(notebook, answer());
      expect(sources(notebook)).toEqual([
        'visits = load()',
        TEXT,
        'wait = visits.wait',
        'wait.median()',
        ''
      ]);
    });

    it('replaces the answer with the same ID at its place', () => {
      writeAnswer(notebook, answer());
      writeAnswer(notebook, answer({ record: record({ id: 'b2' }) }));
      writeAnswer(notebook, answer({ question: 'New?', cells: ['1'] }));
      expect(readAnswers(notebook).map(a => [a.id, a.question])).toEqual([
        ['a1', 'New?'],
        ['b2', 'How long do children wait?']
      ]);
      expect(sources(notebook)).toHaveLength(7);
    });

    it('keeps the code that a person changed when it is replaced', () => {
      writeAnswer(notebook, answer());
      notebook.cells[3].setSource('wait.median() / 60');
      const { kept } = writeAnswer(notebook, answer({ cells: ['1'] }));
      expect(kept).toBe(1);
      expect(sources(notebook).slice(2, 4)).toEqual([
        '1',
        'wait.median() / 60'
      ]);
      expect(notebook.cells[3].getMetadata('groundwork')).toBeUndefined();
    });

    it('keeps the code of an answer that a person typed', () => {
      notebook.insertCells(0, [
        { cell_type: 'markdown', source: TEXT },
        { cell_type: 'code', source: 'mine = 1' }
      ]);
      normalizeAnswers(notebook);
      writeAnswer(notebook, answer({ cells: ['1'] }));
      expect(sources(notebook).slice(1, 3)).toEqual(['1', 'mine = 1']);
    });

    describe('with a Markdown cell', () => {
      const METHOD = 'The median, because *a few* waits are very long.';
      const withText = (source = METHOD): INewAnswer =>
        answer({ cells: ['1', { cell_type: 'markdown', source }, '2'] });

      it('keeps the order of the cells', () => {
        writeAnswer(notebook, withText());
        expect(sources(notebook).slice(2)).toEqual(['1', METHOD, '2', '']);
      });

      it('tells it apart from the code', () => {
        const { code, text } = writeAnswer(notebook, withText()).answer;
        expect([code.length, text.map(cell => cell.getSource())]).toEqual([
          2,
          [METHOD]
        ]);
      });

      it('replaces it with the answer', () => {
        writeAnswer(notebook, withText());
        writeAnswer(notebook, answer({ cells: ['3'] }));
        expect(sources(notebook).slice(2)).toEqual(['3', '']);
      });

      it('keeps the words that a person changed', () => {
        writeAnswer(notebook, withText());
        notebook.cells[3].setSource('The mean.');
        const { kept } = writeAnswer(notebook, answer({ cells: ['3'] }));
        expect([kept, ...sources(notebook).slice(2)]).toEqual([
          1,
          '3',
          'The mean.',
          ''
        ]);
      });

      it('does not make a question of a comment in it', () => {
        writeAnswer(notebook, withText('### Why?\n\n<!-- answer b2 -->'));
        expect(readAnswers(notebook).map(({ id }) => id)).toEqual(['a1']);
      });

      it('gives a pasted copy its own text', () => {
        const { index } = writeAnswer(notebook, withText()).answer;
        const copies = notebook.cells
          .slice(index, index + 4)
          .map((cell, i) => ({ ...cell.toJSON(), id: `copy-${i}` }));
        notebook.insertCells(notebook.cells.length, copies as any);
        normalizeAnswers(notebook);
        expect(readAnswers(notebook).map(({ text }) => text.length)).toEqual([
          1, 1
        ]);
      });
    });

    describe('in place of an answer that a person edited', () => {
      const replaceText = (change: (text: string) => string): string[] => {
        writeAnswer(notebook, answer());
        notebook.cells[1].setSource(change(TEXT));
        writeAnswer(notebook, answer({ cells: ['1'] }));
        return sources(notebook).slice(2);
      };

      it('keeps a paragraph below the new answer', () => {
        expect(replaceText(text => `${text}\n\n**My note:** check`)).toEqual([
          '1',
          '**My note:** check',
          ''
        ]);
      });

      it('keeps the words of an assumption that the person changed', () => {
        const words = '- waits are in hours';
        expect(
          replaceText(text => text.replace('- waits are in minutes', words))
        ).toEqual(['1', words, '']);
      });

      it('keeps no text that the agent wrote', () => {
        expect(replaceText(text => text)).toEqual(['1', '']);
      });
    });

    it('does not keep the text of an answer without code', () => {
      const words = 'In June.\n\n- Fewer nurses work';
      const id = addWords(notebook, {
        words,
        question: 'Why?',
        agent: 'codex'
      });
      writeAnswer(notebook, answer({ record: record({ id }), cells: ['1'] }));
      expect(sources(notebook).slice(2)).toEqual(['1', '']);
    });

    it('leaves a copy below another question', () => {
      const { code } = writeAnswer(notebook, answer()).answer;
      const copy = code[0].toJSON();
      writeAnswer(notebook, answer({ record: record({ id: 'b2' }) }));
      notebook.insertCell(notebook.cells.length, {
        ...copy,
        id: 'copy'
      } as any);
      writeAnswer(notebook, answer({ cells: ['1'] }));
      expect(sources(notebook)).toContain('wait = visits.wait');
      expect(findAnswer(notebook, 'a1')!.code).toHaveLength(1);
    });

    it('is undone in one step', () => {
      writeAnswer(notebook, answer());
      notebook.undo();
      expect(sources(notebook)).toEqual(['visits = load()', '']);
    });

    it('folds the code when asked to', () => {
      const folded = (id: string, fold: boolean) =>
        writeAnswer(
          notebook,
          answer({ record: record({ id }), fold })
        ).answer.code.map(cell => cell.getMetadata('jupyter'));
      expect(folded('a1', true)).toEqual([
        { source_hidden: true },
        { source_hidden: true }
      ]);
      expect(folded('b2', false)).toEqual([undefined, undefined]);
    });

    it('writes a cell for each check above the cells of the answer', () => {
      const evidence = ['x', 'y'];
      const { code } = writeAnswer(notebook, answer({ evidence })).answer;
      expect(code.map(cell => [cell.getSource(), isEvidence(cell)])).toEqual([
        ['x', true],
        ['y', true],
        ['wait = visits.wait', false],
        ['wait.median()', false]
      ]);
    });

    it('writes the setup of a task above its evidence', () => {
      const parts = { setup: 'load()', evidence: ['x'], cells: ['1'] };
      writeAnswer(notebook, answer(parts));
      expect(sources(notebook).slice(2, 5)).toEqual(['load()', 'x', '1']);
    });

    it('writes the question with an ID for Whybook', () => {
      const [cell] = writeAnswer(notebook, answer()).answer.code;
      expect(cell.getMetadata('whybook')).toEqual({
        question: { id: 'groundwork:a1', text: 'How long do children wait?' },
        asked_by: 'user',
        written_by: 'agent',
        generated_by: { agent: 'codex' },
        assumptions: [{ text: 'waits are in minutes', kind: 'data' }]
      });
    });
  });

  describe('the answer of a task', () => {
    const task = { question: 'q1', name: 'Chile' };
    const written = (more: Partial<INewAnswer> = {}): IAnswer =>
      writeAnswer(
        notebook,
        answer({ record: { id: 'q1/Chile', assumes: [], task }, ...more })
      ).answer;

    it('is skipped by undo', () => {
      written();
      expect(notebook.canUndo()).toBe(false);
    });

    it('can be undone when it replaces code that a person changed', () => {
      written().code[0].setSource('mine');
      notebook.clearUndoHistory();
      written();
      notebook.undo();
      expect(sources(notebook)).toContain('mine');
    });

    it('leaves no code for the variables of the notebook when it is replaced', () => {
      written().code[0].setSource('mine');
      written();
      expect(sources(notebook)).not.toContain('mine');
    });

    it('does not run before the answers below it', () => {
      written({ index: 1 });
      const below = { index: notebook.cells.length };
      expect(codeAbove(notebook, below).map(cell => cell.getSource())).toEqual([
        'visits = load()'
      ]);
    });

    it('is an ordinary answer when it is copied alone', () => {
      const { cell, code } = written();
      const copies = [cell, ...code].map(each => {
        const { id: _, ...copy } = each.toJSON() as any;
        return copy;
      });
      notebook.insertCells(notebook.cells.length, copies);
      normalizeAnswers(notebook);
      expect(readAnswers(notebook)[1].record.task).toBeUndefined();
    });
  });

  describe('normalizeAnswers', () => {
    /** Copies the answer above itself. */
    const paste = (page: YNotebook): void => {
      const cells = notebook.cells.slice(1, 4).map((cell, i) => ({
        ...cell.toJSON(),
        id: `copy-${i}`
      }));
      page.insertCells(0, cells as any);
    };

    it('gives a pasted answer its own ID', () => {
      writeAnswer(notebook, answer());
      paste(notebook);
      normalizeAnswers(notebook);
      const [copy, original] = readAnswers(notebook);
      expect(original.id).toBe('a1');
      expect(copy.id).not.toBe('a1');
      expect([copy.code.length, original.code.length]).toEqual([2, 2]);
    });

    describe('with an answer that the person pasted in another page', () => {
      const ids = (): string[] => readAnswers(notebook).map(({ id }) => id);

      beforeEach(() => {
        writeAnswer(notebook, answer());
        changeElsewhere(notebook, paste);
      });

      it('leaves the ID to that page', () => {
        normalizeAnswers(notebook);
        expect(ids()).toEqual(['a1', 'a1']);
      });

      it('gives it an ID when that page did not', () => {
        normalizeAnswers(notebook, true);
        expect(ids()).toEqual([expect.not.stringMatching(/^a1$/), 'a1']);
      });
    });

    it('finds the code of an answer that someone typed', () => {
      const next = { cell_type: 'markdown', source: 'Notes' } as const;
      const code = { cell_type: 'code', source: 'wait' } as const;
      const text = { cell_type: 'markdown', source: TEXT } as const;
      notebook.insertCells(0, [text, code, next, code]);
      normalizeAnswers(notebook);
      expect(readAnswers(notebook)[0].code).toHaveLength(1);
    });

    it.each([
      ['an answer in words', writeWordsAnswer('Why?', words, 'In June.')],
      ['a list of an agent', writeWordsAnswer('Why?', words, '- In June')],
      ['a question with tasks', writeQuestion('Which?', split)]
    ])('leaves the code of a person below %s', (_, source) => {
      notebook.insertCells(0, [
        { cell_type: 'markdown', source },
        { cell_type: 'code', source: 'mine = 1' }
      ]);
      normalizeAnswers(notebook);
      expect(notebook.cells[1].getMetadata('groundwork')).toBeUndefined();
    });
  });

  describe('factsOf', () => {
    const fact = (): object | null => factsOf(findAnswer(notebook, 'a1')!)[0];

    beforeEach(() => {
      writeAnswer(notebook, answer());
    });

    it('has what the output shows about an assumption', () => {
      print('Waits are in minutes: False (3 are below 1)');
      expect(fact()).toMatchObject({ text: '3 are below 1', against: true });
    });

    it('has nothing after the person cleared the output', () => {
      print('Waits are in minutes: False (3 are below 1)');
      findAnswer(notebook, 'a1')!.code[0].setOutputs([]);
      expect(fact()).toBeNull();
    });

    it('reads the line of the option that the person chose', () => {
      print(
        'waits are in minutes: False\nwaits below 1 are in hours: True (0.9)'
      );
      takeOption(notebook, 'a1', 0, 1);
      expect(fact()).toMatchObject({ text: '0.9', against: false });
    });

    it('finds the line after a long table', () => {
      print(`${'1  2\n'.repeat(2000)}waits are in minutes: 3 are below 1`);
      expect(fact()).toMatchObject({ text: '3 are below 1' });
    });

    it('reads a line that a cell of the result prints', () => {
      const [, last] = findAnswer(notebook, 'a1')!.code;
      last.setOutputs([printed('42\nwaits are in minutes: 3 are below 1')]);
      expect(fact()).toMatchObject({ text: '3 are below 1' });
    });
  });

  it('keeps a dispute when the agent writes the answer again', () => {
    writeAnswer(notebook, answer());
    addDispute(notebook, 'a1', { by: 'Pi', text: 'No', resolved: false });
    writeAnswer(notebook, answer({ cells: ['mean(x)'] }));
    expect(findAnswer(notebook, 'a1')!.cell.getSource()).toContain(
      '> Disputed by Pi: No'
    );
  });

  it('reads no choice from a list in an answer without code', () => {
    const words = '### Why?\n\n<!-- answer w1 -->\n\n- it rained';
    notebook.insertCell(0, { cell_type: 'markdown', source: words });
    expect(findAnswer(notebook, 'w1')!.record.assumes).toEqual([]);
  });

  it('writes a dispute with several lines as one line', () => {
    writeAnswer(notebook, answer());
    const text = 'Wrong:\n- median 42\n- mean 90';
    addDispute(notebook, 'a1', { by: 'Pi', text, resolved: false });
    const [found] = readAnswers(notebook);
    expect(hasOpenDispute(found)).toBe(true);
    expect(found.record.assumes).toHaveLength(1);
  });

  it('opens a resolved dispute when the answer changes', () => {
    writeAnswer(notebook, answer());
    addDispute(notebook, 'a1', { by: 'Pi', text: 'No', resolved: true });
    writeAnswer(notebook, answer({ cells: ['mean(x)'] }));
    expect(hasOpenDispute(findAnswer(notebook, 'a1')!)).toBe(true);
  });

  describe('optionInCode', () => {
    beforeEach(() => {
      writeAnswer(notebook, answer());
      takeOption(notebook, 'a1', 0, 1);
    });
    const found = (): number | null =>
      optionInCode(findAnswer(notebook, 'a1')!, 0);

    it('is the option in the text until somebody changes the code', () => {
      expect(found()).toBe(1);
    });

    it('is the first option when somebody writes its code again', () => {
      notebook.cells[2].setSource('wait = round(visits.wait)');
      expect(found()).toBe(0);
    });

    it('is none when the code does not match an option', () => {
      notebook.cells[2].setSource('wait = 1');
      expect(found()).toBeNull();
    });

    it('can become the option in the text', () => {
      notebook.cells[2].setSource('wait = round(visits.wait)');
      correctOption(notebook, 'a1', 0, 0);
      const { record: now } = findAnswer(notebook, 'a1')!;
      expect(now.assumes[0].used).toBeUndefined();
    });
  });

  describe('keepAssumption', () => {
    const disagree = (): boolean => dataDisagree(findAnswer(notebook, 'a1')!);

    beforeEach(() => {
      writeAnswer(notebook, answer());
      print('waits are in minutes: False (3 rows)');
      keepAssumption(notebook, 'a1', 0);
    });

    it('no longer reports that the data disagree', () => {
      expect(disagree()).toBe(false);
    });

    it('does not stay when the data change', () => {
      print('waits are in minutes: False (9 rows)');
      expect(disagree()).toBe(true);
    });

    it('can keep it again after the data changed', () => {
      print('waits are in minutes: False (9 rows)');
      keepAssumption(notebook, 'a1', 0);
      expect(disagree()).toBe(false);
    });
  });

  describe('dependentsOf', () => {
    it('finds the answers that build on an answer through another one', () => {
      const link = (id: string) => [{ id, question: '' }];
      writeAnswer(notebook, answer());
      writeAnswer(
        notebook,
        answer({ record: record({ id: 'b2', builds_on: link('a1') }) })
      );
      writeAnswer(
        notebook,
        answer({ record: record({ id: 'c3', builds_on: link('b2') }) })
      );
      const found = dependentsOf(readAnswers(notebook), 'a1');
      expect(found.map(each => each.id)).toEqual(['b2', 'c3']);
    });
  });

  describe('otherChoices', () => {
    beforeEach(() => {
      writeAnswer(notebook, answer());
      writeAnswer(notebook, answer({ record: record({ id: 'b2' }) }));
    });

    it('finds the answers that use another option for the same choice', () => {
      takeOption(notebook, 'a1', 0, 1);
      const [changed, other] = readAnswers(notebook);
      expect(otherChoices([changed, other], changed, 0)).toEqual([
        { id: 'b2', assumption: 0, option: 1 }
      ]);
    });

    it('finds none when all answers use the same option', () => {
      const all = readAnswers(notebook);
      expect(otherChoices(all, all[0], 0)).toEqual([]);
    });
  });

  describe('takeOption', () => {
    beforeEach(() => {
      writeAnswer(notebook, answer());
      notebook.clearUndoHistory();
    });

    it('changes the line and the code', () => {
      expect(takeOption(notebook, 'a1', 0, 1)).toBe(true);
      const [text, ...code] = sources(notebook).slice(1, 4);
      expect(text).toContain(
        '- waits below 1 are in hours *Changed from: waits are in minutes*\n'
      );
      expect(code).toEqual(['wait = minutes(visits.wait)', 'wait.median()']);
    });

    it('tells Whybook the assumption in use', () => {
      takeOption(notebook, 'a1', 0, 1);
      expect(notebook.cells[2].getMetadata('whybook')).toMatchObject({
        assumptions: [{ text: 'waits below 1 are in hours', kind: 'data' }]
      });
    });

    it('keeps what Whybook added to its metadata', () => {
      notebook.cells[2].setMetadata('whybook', { title: 'Median wait' });
      takeOption(notebook, 'a1', 0, 1);
      expect(notebook.cells[2].getMetadata('whybook')).toMatchObject({
        title: 'Median wait'
      });
    });

    it('is undone in one step, with the metadata', () => {
      const before = JSON.stringify(notebook.toJSON());
      takeOption(notebook, 'a1', 0, 1);
      notebook.undo();
      expect(JSON.stringify(notebook.toJSON())).toBe(before);
    });

    it('restores the first text when the person goes back', () => {
      const before = sources(notebook);
      takeOption(notebook, 'a1', 0, 1);
      takeOption(notebook, 'a1', 0, 0);
      expect(sources(notebook)).toEqual(before);
    });

    it('does not change the evidence, which can have the same code', () => {
      const evidence = 'low = visits.wait < 1';
      writeAnswer(notebook, answer({ evidence: [evidence] }));
      takeOption(notebook, 'a1', 0, 1);
      expect(sources(notebook).slice(2, 4)).toEqual([
        evidence,
        'wait = minutes(visits.wait)'
      ]);
    });

    it('refuses an option without code', () => {
      expect(takeOption(notebook, 'a1', 0, 2)).toBe(false);
    });

    it('refuses an option after the person changed that code', () => {
      notebook.cells[2].setSource('wait = other');
      expect(codeWithOption(findAnswer(notebook, 'a1')!, 0, 1)).toBeNull();
    });
  });

  describe('cellsBefore', () => {
    const sourcesBefore = (id: string): string[] =>
      cellsBefore(notebook, findAnswer(notebook, id)!).map(cell =>
        cell.getSource()
      );

    beforeEach(() => {
      const record = { id: 'failed', assumes: [] };
      const cells = ['rate = 2', 'oops()'];
      writeAnswer(notebook, { ...answer(), cells, record });
      const [, cell] = findAnswer(notebook, 'failed')!.code;
      cell.setOutputs([failure('NameError')]);
      writeCodeRun(notebook, cell, 'oops()');
    });

    it('leaves out the cells of an answer from the one that failed', () => {
      writeAnswer(notebook, answer());
      expect(sourcesBefore('a1')).toEqual(['visits = load()', 'rate = 2']);
    });

    it('has the failed answer that another one builds on', () => {
      const builds_on = [{ id: 'failed', question: 'Which?' }];
      const record = { id: 'b', assumes: [], builds_on };
      writeAnswer(notebook, { ...answer(), record });
      expect(sourcesBefore('b')).toContain('oops()');
    });

    it('has a failed answer whose code changed', () => {
      findAnswer(notebook, 'failed')!.code[1].setSource('fixed()');
      writeAnswer(notebook, answer());
      expect(sourcesBefore('a1')).toContain('fixed()');
    });
  });

  describe('ranAbove', () => {
    const run = (cell: number, count: number): void => {
      (notebook.cells[cell] as ISharedCodeCell).execution_count = count;
    };

    beforeEach(() => {
      writeAnswer(notebook, answer());
      [0, 2, 3].forEach((cell, i) => run(cell, i + 1));
    });

    it('is false after the answer ran last', () => {
      expect(ranAbove(notebook, findAnswer(notebook, 'a1')!)).toBe(false);
    });

    it('is true after a cell above the answer ran again', () => {
      run(0, 4);
      expect(ranAbove(notebook, findAnswer(notebook, 'a1')!)).toBe(true);
    });

    it('is true when only the last cell of the answer ran after it', () => {
      run(0, 4);
      run(3, 5);
      expect(ranAbove(notebook, findAnswer(notebook, 'a1')!)).toBe(true);
    });

    it('is false after another answer above ran again', () => {
      const other = answer({ record: record({ id: 'b2' }), cells: ['1'] });
      writeAnswer(notebook, other);
      run(5, 4);
      run(2, 5);
      expect(ranAbove(notebook, findAnswer(notebook, 'b2')!)).toBe(false);
    });
  });

  describe('codeRun', () => {
    let cell: ISharedCodeCell;

    /** What the server writes when a cell has finished. */
    const end = (): void => {
      cell.setOutputs([value('42')]);
      cell.executionState = 'idle';
      cell.execution_count = 5;
    };

    beforeEach(() => {
      [cell] = writeAnswer(notebook, answer()).answer.code;
      noteSent(notebook, cell);
      cell.executionState = 'running';
    });

    it('is not known while the code runs', () => {
      expect(codeRun(cell)).toBeUndefined();
    });

    it('has the end of code that the server ran', () => {
      end();
      expect(codeRun(cell)?.code).toBe(hashOf(cell.getSource()));
    });

    it('has the code that was sent when the person changes it since', () => {
      const sent = hashOf(cell.getSource());
      cell.setSource('mean(x)');
      end();
      expect(codeRun(cell)?.code).toBe(sent);
    });

    it('does not take the earlier count for the end', () => {
      end();
      noteSent(notebook, cell);
      expect(codeRun(cell)).toBeUndefined();
    });
  });

  describe('outdated', () => {
    const never = (): undefined => undefined;
    const note = (id = 'a1') =>
      outdated(findAnswer(notebook, id)!, readAnswers(notebook), never);
    const run = (id: string): void =>
      findAnswer(notebook, id)!.code.forEach(cell =>
        writeCodeRun(notebook, cell, cell.getSource())
      );

    beforeEach(() => {
      writeAnswer(notebook, answer());
    });

    it('finds an answer that has not run', () => {
      expect(note()).toEqual({ kind: 'not run' });
    });

    it('is null for an answer that has run', () => {
      run('a1');
      expect(note()).toBeNull();
    });

    it('finds code that changed after it ran', () => {
      run('a1');
      takeOption(notebook, 'a1', 0, 1);
      expect(note()).toEqual({ kind: 'code changed' });
    });

    it('finds an answer whose source ran later', () => {
      const link = { id: 'a1', question: 'How long?' };
      writeAnswer(
        notebook,
        answer({ record: record({ id: 'b2', builds_on: [link] }) })
      );
      jest.useFakeTimers({ now: 1000 });
      run('b2');
      jest.setSystemTime(2000);
      run('a1');
      jest.useRealTimers();
      expect(note('b2')).toEqual({ kind: 'older', questions: ['How long?'] });
    });

    describe('when a source runs again', () => {
      beforeEach(() => {
        const link = { id: 'a1', question: 'How long?' };
        const b2 = record({ id: 'b2', builds_on: [link] });
        writeAnswer(notebook, answer({ record: b2 }));
        jest.useFakeTimers({ now: 1000 });
        show('42 min.');
        run('a1');
        run('b2');
        jest.setSystemTime(2000);
      });

      afterEach(() => jest.useRealTimers());

      const show = (text: string): void => {
        const { code } = findAnswer(notebook, 'a1')!;
        code[code.length - 1].setOutputs([printed(text)]);
      };

      it('finds no older answer when the result is the same', () => {
        run('a1');
        expect(note('b2')).toBeNull();
      });

      it('finds the older answer when the result is new', () => {
        show('51 min.');
        run('a1');
        expect(note('b2')?.kind).toBe('older');
      });

      it('finds the older answer when only its last cell ran again', () => {
        show('51 min.');
        run('a1');
        jest.setSystemTime(3000);
        const [, last] = findAnswer(notebook, 'b2')!.code;
        writeCodeRun(notebook, last, last.getSource());
        expect(note('b2')?.kind).toBe('older');
      });

      describe('on the server', () => {
        beforeEach(() => {
          findAnswer(notebook, 'a1')!.code.forEach(cell => {
            noteSent(notebook, cell);
            cell.execution_count = 5;
          });
        });

        it('finds no older answer when the result is the same', () => {
          expect(note('b2')).toBeNull();
        });

        it('finds the older answer when the result is new', () => {
          show('51 min.');
          expect(note('b2')?.kind).toBe('older');
        });
      });
    });

    it('names no task whose cells ran after the last change of their source', () => {
      const builds_on = [{ id: 'a1', question: 'How long?' }];
      const cells: string[] = [];
      const place = { question: 's1', name: 'A' };
      const own = record({ id: 's1/A', assumes: [], task: place });
      writeAnswer(notebook, answer({ cells, record: { ...split, builds_on } }));
      writeAnswer(notebook, answer({ record: own }));
      jest.useFakeTimers({ now: 1000 });
      const at = new Date().toISOString();
      writeTask(notebook, 's1', 'A', { state: 'done', at });
      jest.setSystemTime(2000);
      run('a1');
      jest.setSystemTime(3000);
      run('s1/A');
      jest.useRealTimers();
      expect(note('s1')).toBeNull();
    });

    it('names the tasks from before the last change of their source', () => {
      const builds_on = [{ id: 'a1', question: 'How long?' }];
      writeAnswer(
        notebook,
        answer({ cells: [], record: { ...split, builds_on } })
      );
      const finish = (name: string, at: number): void =>
        writeTask(notebook, 's1', name, {
          state: 'done',
          at: new Date(at).toISOString()
        });
      finish('A', 1000);
      finish('B', 3000);
      jest.useFakeTimers({ now: 2000 });
      run('a1');
      jest.useRealTimers();
      expect(note('s1')).toEqual({
        kind: 'tasks older',
        questions: ['How long?'],
        tasks: ['A']
      });
    });

    it('finds an answer that builds on a disputed one', () => {
      const link = { id: 'a1', question: 'How long?' };
      writeAnswer(
        notebook,
        answer({ record: record({ id: 'b2', builds_on: [link] }) })
      );
      run('b2');
      addDispute(notebook, 'a1', { by: 'x', text: 'No', resolved: false });
      expect(note('b2')).toEqual({
        kind: 'disputed',
        questions: ['How long?']
      });
    });

    describe('for a chain on an answer that the data disagree with', () => {
      beforeEach(() => {
        const builds = (id: string, on: string): void => {
          const builds_on = [{ id: on, question: 'How long?' }];
          writeAnswer(
            notebook,
            answer({ record: record({ id, assumes: [], builds_on }) })
          );
        };
        builds('b2', 'a1');
        builds('c3', 'b2');
        ['a1', 'b2', 'c3'].forEach(run);
        print('waits are in minutes: False');
      });

      it('names that answer in the last one', () => {
        expect(note('c3')).toEqual({
          kind: 'data disagree',
          questions: ['How long do children wait?']
        });
      });

      it('names that answer in a split question', () => {
        const builds_on = [{ id: 'b2', question: 'How long?' }];
        writeAnswer(
          notebook,
          answer({ cells: [], record: { ...split, builds_on } })
        );
        expect(note('s1')?.kind).toBe('data disagree');
      });

      it('has no note once the person keeps the assumption', () => {
        keepAssumption(notebook, 'a1', 0);
        expect(note('c3')).toBeNull();
      });
    });
  });
});
