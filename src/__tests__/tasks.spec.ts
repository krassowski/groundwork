import './silenceYjsWarning';

import { YNotebook } from '@jupyter/ydoc';

import type { IAnswer } from '../cells';
import {
  addDispute,
  findAnswer,
  lastRun,
  resultHash,
  writeAnswer,
  writeCodeRun
} from '../cells';
import { taskId } from '../format';
import type { ITask, ISplitRequest } from '../tasks';
import {
  choicesOf,
  decideTask,
  disputeFinding,
  doubleCheckOf,
  endDoubleCheck,
  findingsCell,
  findingsTable,
  goOnMessage,
  haltTasks,
  isHeld,
  isSilent,
  lastOutputs,
  lastRunIn,
  messagesOf,
  noteDisputed,
  noteFindingsRead,
  requireTaskQuestion,
  needsLook,
  outputsHere,
  workLimitsOf,
  taskAnswers,
  taskAt,
  taskNotebook,
  indexForTask,
  readTasks,
  refreshFindings,
  releaseTask,
  reopenTasks,
  sampleOf,
  tablePath,
  undoDecision,
  usualTime,
  optionsOf,
  writeMessage,
  writeWorkLimits,
  writeTask,
  writerOf,
  writeSplit,
  writeOptions,
  refuseShellNames,
  setupOf,
  toDoubleCheck
} from '../tasks';
import { insertPrompt, markSent } from '../prompt';
import { changeElsewhere, value } from './fakes';

const REQUEST: ISplitRequest = {
  question: 'Does it agree?',
  instructions: 'Compare {task}.',
  tasks: ['Chile', "Côte d'Ivoire", 'Peru', 'Kenya', 'Iran'],
  folder: 'checks',
  setup: "country = '{task}'"
};

describe('tasks', () => {
  let notebook: YNotebook;
  let id: string;

  const answer = (): IAnswer => findAnswer(notebook, id)!;
  const findings = (): string => notebook.cells[1].getSource();
  const done = (task: string, look = false): void =>
    writeTask(notebook, id, task, { state: 'done', finding: 'Yes, 3', look });

  beforeEach(() => {
    notebook = new YNotebook();
    id = writeSplit(notebook, REQUEST, 'checks', 2).id;
  });

  it('gives each task a notebook with its name', () => {
    expect(readTasks(answer()).map(task => task.notebook)).toContain(
      'checks/côte-d-ivoire.ipynb'
    );
  });

  it('refuses two tasks with one name', () => {
    const tasks = ['Chile', 'Chile'];
    expect(() => writeSplit(notebook, { ...REQUEST, tasks }, 'b')).toThrow(
      'the same name'
    );
  });

  it('replaces the question that the person sent', () => {
    const prompt = insertPrompt(notebook, 0, {}, 'Does GDP agree?');
    markSent(notebook, prompt, 'Codex');
    writeSplit(notebook, { ...REQUEST, replaces: prompt }, 'b');
    expect(notebook.cells[0].getSource()).toMatch(/^### Does GDP agree\?\n/);
  });

  describe('as cells of the notebook', () => {
    const write = (name: string): string => {
      const place = { question: id, name };
      return writeAnswer(notebook, {
        question: name,
        cells: [`'${name}'`],
        record: { id: taskId(place), assumes: [], task: place },
        fold: true,
        index: indexForTask(notebook, answer(), name)
      }).answer.id;
    };
    const headings = (): (string | undefined)[] =>
      notebook.cells
        .map(cell => /^#+ .*/m.exec(cell.getSource())?.[0])
        .filter(heading => heading);

    beforeEach(() => {
      notebook = new YNotebook();
      const request: ISplitRequest = { ...REQUEST, where: 'cells' };
      id = writeSplit(notebook, request, 'checks').id;
    });

    it('have no notebooks', () => {
      expect(readTasks(answer())[0].notebook).toBeNull();
    });

    it('are in the order of the tasks, before the findings', () => {
      write('Peru');
      write('Chile');
      done('Chile');
      expect(headings()).toEqual([
        '### Does it agree?',
        '#### Chile',
        '#### Peru',
        '#### Findings'
      ]);
    });

    it('replace an earlier answer', () => {
      write('Chile');
      write('Peru');
      write('Chile');
      expect(taskAnswers(notebook, id).map(each => each.question)).toEqual([
        'Chile',
        'Peru'
      ]);
    });

    it('are removed when the question is split again', () => {
      write('Chile');
      write('Peru');
      writeSplit(notebook, { ...REQUEST, replaces: id }, 'b');
      expect(taskAnswers(notebook, id)).toEqual([]);
    });

    it('have a link in their finding', () => {
      done('Chile');
      expect(findingsCell(notebook, id)!.getSource()).toContain(
        '[Chile](#Chile)'
      );
    });

    it('save their findings in a table next to the notebook', () => {
      expect(tablePath(answer())).toBe('checks.csv');
    });

    describe('that ran again after the finding', () => {
      const chile = (): ITask =>
        readTasks(answer()).find(task => task.name === 'Chile')!;
      const run = (text: string): void => {
        const [cell] = findAnswer(notebook, `${id}/Chile`)!.code;
        cell.setOutputs([value(text)]);
        writeCodeRun(notebook, cell, cell.getSource());
      };

      beforeEach(() => {
        write('Chile');
        run('23 of 107');
        const at = '2020-01-01T00:00:00Z';
        const result = resultHash([value('23 of 107')]);
        writeTask(notebook, id, 'Chile', {
          state: 'done',
          finding: '23 of 107',
          at,
          result
        });
      });

      it('need a look when they give a different result', () => {
        run('46 of 107');
        expect([chile().changed, needsLook(chile())]).toEqual(['ran', true]);
      });

      it('need no look when they give the same result', () => {
        run('23 of 107');
        expect(needsLook(chile())).toBe(false);
      });

      it('make the answers older that build on them', () => {
        const before = lastRun(answer());
        run('46 of 107');
        expect(lastRun(answer())! > before!).toBe(true);
      });

      it('need no look once the person agrees with the finding', () => {
        run('46 of 107');
        decideTask(notebook, id, 'Chile');
        expect(needsLook(chile())).toBe(false);
      });

      it('need a look when somebody disputes them', () => {
        const dispute = { by: 'Codex', text: 'Wrong rows', resolved: false };
        addDispute(notebook, `${id}/Chile`, dispute);
        refreshFindings(notebook, id);
        expect(findingsCell(notebook, id)!.getSource()).toContain(
          '**To look at:**\n\n- [Chile](#Chile): 23 of 107 *(disputed by Codex: Wrong rows)*'
        );
      });
    });

    it('keep the outputs of a task that ran', () => {
      const { code } = findAnswer(notebook, write('Chile'))!;
      const place = { question: id, name: 'Chile' };
      code[0].setOutputs([value('3')]);
      expect(outputsHere(notebook, place).outputs).toEqual([value('3')]);
    });

    it('name the agent that has the task', () => {
      const task = findAnswer(notebook, write('Chile'))!;
      writeTask(notebook, id, 'Chile', { state: 'working', agent: 'Codex' });
      expect(writerOf(notebook, task)).toBe('Codex');
    });

    it('are not used for a task that has a notebook', () => {
      const other = writeSplit(notebook, REQUEST, 'b').id;
      expect(() => requireTaskQuestion(notebook, `${other}/Chile`)).toThrow(
        'has its own notebook'
      );
    });
  });

  it('leaves the wait for the person out of the time of a task', () => {
    const minute = (time: number): string =>
      new Date(time * 60_000).toISOString();
    writeTask(notebook, id, 'Chile', {
      state: 'done',
      finding: 'Yes, 3',
      started: minute(1),
      at: minute(2)
    });
    decideTask(notebook, id, 'Chile', 'No, 4');
    expect(usualTime(readTasks(answer()))).toBe(60_000);
  });

  it('makes an answer older when the person corrects a finding', () => {
    writeTask(notebook, id, 'Chile', {
      state: 'done',
      finding: 'Yes, 3',
      at: '2020-01-01T00:00:00Z'
    });
    const before = lastRun(answer());
    decideTask(notebook, id, 'Chile', 'No, 4');
    expect(lastRun(answer())! > before!).toBe(true);
  });

  it('lists what needs a look first', () => {
    done('Chile');
    done('Peru', true);
    expect(findings()).toContain(
      '**To look at:**\n\n- [Peru](checks/peru.ipynb): Yes, 3'
    );
  });

  it('writes only the task that changed', () => {
    done('Chile');
    const written: string[] = [];
    answer().cell.changed.connect((_, { metadataChange }) => {
      written.push(...(metadataChange?.keys() ?? []));
    });
    done('Peru');
    expect(written).toEqual(['groundwork:task:Peru']);
  });

  describe('that change on two pages at the same moment', () => {
    it('keep the finding of an agent and the decision of the person', () => {
      done('Chile');
      changeElsewhere(notebook, theirs => {
        const state = { state: 'done' as const, finding: 'No' };
        writeTask(theirs, id, 'Peru', state);
        decideTask(notebook, id, 'Chile');
      });
      const [chile, , peru] = readTasks(answer());
      expect([chile.decision, peru.finding]).toEqual(['agreed', 'No']);
    });

    it('keep both messages', () => {
      changeElsewhere(notebook, theirs => {
        writeMessage(theirs, id, 'Check 2015', 'Peru');
        writeMessage(notebook, id, 'Leave 2015 out');
      });
      expect(messagesOf(answer())).toHaveLength(2);
    });
  });

  describe('with a dispute about a finding in another notebook', () => {
    const peru = (): ITask => readTasks(answer())[2];
    const texts = (): string[] => peru().disputes.map(({ text }) => text);
    const give = (at: string): void =>
      writeTask(notebook, id, 'Peru', { state: 'done', finding: 'Yes, 3', at });
    const dispute = (text = 'It is 4', here = notebook): boolean =>
      disputeFinding(
        here,
        { question: id, name: 'Peru' },
        { by: 'Codex', text }
      );

    beforeEach(() => {
      give('2026-01-01T10:00:00Z');
      dispute();
    });

    it('needs a look', () => {
      expect(findings()).toContain(
        '**To look at:**\n\n- [Peru](checks/peru.ipynb): Yes, 3 *(disputed by Codex: It is 4)*'
      );
    });

    it('needs no look once the person decides', () => {
      decideTask(notebook, id, 'Peru');
      expect(needsLook(peru())).toBe(false);
    });

    it('needs a look again after the person takes the decision back', () => {
      decideTask(notebook, id, 'Peru');
      undoDecision(notebook, id, 'Peru');
      expect(texts()).toEqual(['It is 4']);
    });

    it('needs a look when an agent disputes it after the decision', () => {
      decideTask(notebook, id, 'Peru');
      dispute('The unit is wrong');
      expect(texts()).toEqual(['The unit is wrong']);
    });

    it('needs no look once an agent gives another finding', () => {
      give('2026-01-01T11:00:00Z');
      expect(texts()).toEqual([]);
    });

    it('refuses the same words again', () => {
      expect(() => dispute()).toThrow('in the same words');
    });

    it('is refused for a task without a finding', () => {
      const place = { question: id, name: 'Kenya' };
      const words = { by: 'Codex', text: 'It is 4' };
      expect(disputeFinding(notebook, place, words)).toBe(false);
    });

    it('stays when the person decides on another page at the same moment', () => {
      changeElsewhere(notebook, theirs => {
        dispute('The unit is wrong', theirs as YNotebook);
        decideTask(notebook, id, 'Peru');
      });
      expect([peru().decision, texts()]).toEqual([
        'agreed',
        ['The unit is wrong']
      ]);
    });
  });

  describe('that an agent double-checks', () => {
    const noteDispute = (name: string): void =>
      noteDisputed(notebook, { question: id, name });

    beforeEach(() => {
      done('Chile');
      done('Peru');
      noteFindingsRead(notebook, id, readTasks(answer()).slice(0, 1));
      noteFindingsRead(notebook, id, readTasks(answer()).slice(2, 3));
      noteDispute('Peru');
    });

    it('have the result with the name of the agent once it has finished', () => {
      endDoubleCheck(notebook, id, 'Codex');
      expect(doubleCheckOf(answer())).toEqual({
        by: 'Codex',
        findings: 2,
        disputed: ['Peru']
      });
    });

    it('have no result when the agent did not finish', () => {
      endDoubleCheck(notebook, id, undefined);
      expect(doubleCheckOf(answer())).toBeNull();
    });

    it('do not count a later dispute', () => {
      endDoubleCheck(notebook, id, 'Codex');
      noteDispute('Chile');
      expect(doubleCheckOf(answer())?.disputed).toEqual(['Peru']);
    });

    it('do not count a finding that is new since', () => {
      endDoubleCheck(notebook, id, 'Codex');
      const again = { state: 'done' as const, finding: 'No', at: '2026-01-02' };
      writeTask(notebook, id, 'Peru', again);
      expect(doubleCheckOf(answer())).toMatchObject({
        findings: 1,
        disputed: []
      });
    });

    it('leave out the words of the person and what is disputed already', () => {
      done('Kenya');
      decideTask(notebook, id, 'Chile', 'No, 4');
      const words = { by: 'Codex', text: 'It is 4' };
      disputeFinding(notebook, { question: id, name: 'Peru' }, words);
      const names = toDoubleCheck(readTasks(answer())).map(({ name }) => name);
      expect(names).toEqual(['Kenya']);
    });
  });

  it('shows the earlier finding of the person while an agent does the task again', () => {
    done('Peru');
    decideTask(notebook, id, 'Peru', 'No, 4');
    reopenTasks(notebook, id, ['Peru'], 'Do this from the beginning');
    const state = readTasks(answer())[2];
    writeTask(notebook, id, 'Peru', { ...state, state: 'working' });
    expect(findings()).toContain(
      '- [Peru](checks/peru.ipynb): No, 4 *(corrected by a person)*'
    );
  });

  it('holds the other tasks after the first ones', () => {
    done('Chile');
    expect(isHeld(answer())).toBe(false);
    done('Peru');
    expect(isHeld(answer())).toBe(true);
  });

  it('lets agents go on once the person starts the others', () => {
    done('Chile');
    done('Peru');
    writeWorkLimits(notebook, id, { note: 'Show no table.' });
    expect(isHeld(answer())).toBe(false);
  });

  it('starts all tasks when there are only a few', () => {
    const { id: other } = writeSplit(notebook, REQUEST, 'b', 5);
    done('Chile');
    expect(isHeld(findAnswer(notebook, other)!)).toBe(false);
  });

  it('writes a table that the code of an answer can read', () => {
    done('Chile');
    expect(findingsTable(readTasks(answer()))).toBe(
      'task,needs_look,finding,assumed_differently,decision\nChile,FALSE,"Yes, 3",,\n'
    );
  });

  describe('writeOptions', () => {
    const one = { text: 'Use the mean', tasks: ['Chile', 'Peru'] };
    const other = { text: 'Use the median', tasks: ["Côte d'Ivoire"] };
    const keep = (choice: string, options = [one, other]): void =>
      writeOptions(notebook, id, { choice, options });
    const choices = (): (string | undefined)[] =>
      choicesOf(optionsOf(answer())).map(each => each.choice);

    it('keeps the options of another choice', () => {
      keep('which average');
      keep('which years');
      expect(choices()).toEqual(['which average', 'which years']);
    });

    it('replaces the options of the same choice', () => {
      keep('which average');
      keep('which average', [other, one]);
      expect(optionsOf(answer()).map(option => option.text)).toEqual([
        'Use the median',
        'Use the mean'
      ]);
    });

    it('names the choice in the text of the findings', () => {
      keep('which average');
      expect(findings()).toContain(
        '**The agents made different choices for "which average":**\n\n- Use the mean: Chile, Peru'
      );
    });

    it('removes a choice when the other tasks agree', () => {
      keep('which average');
      keep('which years', [
        { text: 'all', tasks: ['Chile'] },
        { text: 'from 2000', tasks: ['Peru', "Côte d'Ivoire"] }
      ]);
      reopenTasks(notebook, id, ["Côte d'Ivoire"], 'Look again');
      expect(choices()).toEqual(['which years']);
    });
  });

  it('starts the notebook of a task with the setup for it', () => {
    const task = readTasks(answer())[1];
    const { cells } = taskNotebook(answer(), task, 'main.ipynb', {});
    expect(cells[1].source).toBe("country = 'Côte d\\u0027Ivoire'");
  });

  describe('setupOf', () => {
    it('gives the name in a variable', () => {
      expect(setupOf('own = gdp[task]', "Côte d'Ivoire")).toBe(
        'task = "Côte d\'Ivoire"\nown = gdp[task]'
      );
    });

    it.each([
      ['a quote', "'"],
      ['a brace', '{'],
      ['a dollar sign', '$`'],
      ['a line break', '\r'],
      ['a call', '(']
    ])('writes a name with %s as text', (_, text) => {
      const code = setupOf("open(f'{folder}/{task}.csv')", `a${text}b`);
      expect(code.replace(/[^'`{}$\r()]/g, '')).toBe("('{}')");
    });

    it('writes a name with an emoji as one character', () => {
      expect(setupOf('task', String.fromCodePoint(0x1f642, 0x200d))).toBe(
        `task = "${String.fromCodePoint(0x1f642)}\\u200d"\ntask`
      );
    });
  });

  describe('refuseShellNames', () => {
    it.each([
      'n = !wc -l "$task"',
      '!wc -l {task}',
      'a, b = !wc {folder + task}',
      '%sx wc $task',
      'x = 1\n  !ls "{task}"'
    ])('refuses %j', setup => {
      expect(() => refuseShellNames(setup)).toThrow('subprocess.run');
    });

    it.each([
      'subprocess.run(["wc", "-l", task])',
      '!ls data\nown = gdp[task]',
      'own = gdp[gdp.country != task]',
      'n = !wc -l other_task.csv',
      undefined
    ])('accepts %j', setup => {
      expect(() => refuseShellNames(setup)).not.toThrow();
    });
  });

  it('shows the last chart of a task rather than later numbers', () => {
    const cell = (answer_to: string, data: object): any => ({
      cell_type: 'code',
      metadata: { groundwork: { answer_to } },
      source: '',
      outputs: [{ output_type: 'display_data', data, metadata: {} }]
    });
    const cells = [
      cell('a', { 'image/png': 'aGk=' }),
      cell('b', { 'text/plain': '3' })
    ];
    expect(lastOutputs({ cells } as any)[0].data).toEqual({
      'image/png': 'aGk='
    });
  });

  describe('lastRunIn', () => {
    const cell = (run: object, execution_count: number | null = 1): any => ({
      cell_type: 'code',
      metadata: { 'groundwork:run': run },
      source: '1',
      outputs: [],
      execution_count
    });
    const last = (...cells: any[]): string | undefined =>
      lastRunIn({ cells } as any);
    const sent = { code: '1', at: '2026-01-03' };

    it('is the end of the last run', () => {
      const runs = [{ at: '2026-01-02' }, { at: '2026-01-01' }];
      expect(last(...runs.map(run => cell(run)))).toBe('2026-01-02');
    });

    it('is the start of code whose end no page noted', () => {
      expect(last(cell({ at: '2026-01-02', sent }))).toBe('2026-01-03');
    });

    it('leaves out code that has not ended', () => {
      expect(last(cell({ at: '2026-01-02', sent }, null))).toBeUndefined();
    });
  });

  it('finds the task of a notebook in its folder', () => {
    expect(taskAt(notebook, 'checks/peru.ipynb')!.task.name).toBe('Peru');
  });

  describe('decideTask', () => {
    it('replaces the finding with the words of the person', () => {
      done('Chile', true);
      decideTask(notebook, id, 'Chile', 'No, 4');
      expect(readTasks(answer())[0]).toMatchObject({
        finding: 'No, 4',
        before: 'Yes, 3',
        decision: 'corrected'
      });
    });

    it('clears "needs a look" when the person agrees', () => {
      done('Chile', true);
      decideTask(notebook, id, 'Chile');
      expect(needsLook(readTasks(answer())[0])).toBe(false);
    });

    it('keeps the flag of the agent in the table', () => {
      done('Chile', true);
      decideTask(notebook, id, 'Chile');
      expect(findingsTable(readTasks(answer()))).toContain(
        'Chile,TRUE,"Yes, 3",,agreed'
      );
    });

    it.each([true, false])(
      'can be taken back when the flag of the agent is %s',
      look => {
        done('Chile', look);
        const before = readTasks(answer())[0];
        decideTask(notebook, id, 'Chile');
        undoDecision(notebook, id, 'Chile');
        expect(needsLook(readTasks(answer())[0])).toBe(needsLook(before));
      }
    );
  });

  it('keeps the finding from before when another agent takes the task', () => {
    done('Chile');
    decideTask(notebook, id, 'Chile', 'No, 4');
    const before = readTasks(answer())[0];
    reopenTasks(notebook, id, ['Chile'], 'Use the median');
    releaseTask(notebook, id, 'Chile');
    undoDecision(notebook, id, 'Chile');
    expect(readTasks(answer())[0]).toEqual(before);
  });

  it('lets the tasks of working agents wait when the person stops them', () => {
    done('Chile');
    writeTask(notebook, id, 'Peru', { state: 'working' });
    const names = haltTasks(notebook, id);
    const states = readTasks(answer()).map(task => task.state);
    expect([names, states.slice(0, 3), isHeld(answer())]).toEqual([
      ['Peru'],
      ['done', 'waiting', 'waiting'],
      true
    ]);
  });

  it('names a single task that waits in the message to the agent', () => {
    ['Chile', "Côte d'Ivoire", 'Peru', 'Kenya'].forEach(name => done(name));
    expect(goOnMessage(answer())).toContain('Go on with the task "Iran" of');
  });

  it('restores the finding of a task that the person asked for again', () => {
    done('Chile', true);
    const before = readTasks(answer())[0];
    reopenTasks(notebook, id, ['Chile'], 'Use the median');
    undoDecision(notebook, id, 'Chile');
    expect(readTasks(answer())[0]).toEqual(before);
  });

  it('is silent when its agent called no tool for long', () => {
    const started = '2026-12-23T10:00:00Z';
    const state = {
      name: 'a',
      notebook: '',
      state: 'working' as const,
      disputes: []
    };
    const now = Date.parse('2026-12-23T10:30:00Z');
    expect([
      isSilent({ ...state, started }, undefined, now),
      isSilent({ ...state, started }, now - 60_000, now)
    ]).toEqual([true, false]);
  });

  it('replaces a split question that has no finding', () => {
    const { id: again } = writeSplit(
      notebook,
      { ...REQUEST, replaces: id, setup: 'x = 1' },
      'checks-2'
    );
    expect([again, notebook.cells.length]).toEqual([id, 2]);
  });

  it('replaces a split question with the same words before a task starts', () => {
    const request = { ...REQUEST, instructions: 'Check {task}.' };
    const { id: again } = writeSplit(notebook, request, 'checks-2');
    expect([again, notebook.cells.length]).toEqual([id, 2]);
  });

  it.each([true, false])(
    'refuses to split a question again after a task has started, with its ID: %s',
    withId => {
      writeTask(notebook, id, 'Chile', { state: 'working' });
      const request = { ...REQUEST, ...(withId ? { replaces: id } : {}) };
      expect(() => writeSplit(notebook, request, 'checks-2')).toThrow(
        'have started 1 of the tasks'
      );
    }
  );

  it('writes a question with the same words after the first one has findings', () => {
    done('Chile');
    writeSplit(notebook, REQUEST, 'checks-2');
    expect(notebook.cells).toHaveLength(4);
  });

  it('does not lose findings when a question is split again', () => {
    done('Chile');
    const request = { ...REQUEST, replaces: id };
    expect(() => writeSplit(notebook, request, 'checks-2')).toThrow(
      'have findings'
    );
  });

  it('keeps the other tasks waiting when the first ones are done again', () => {
    done('Chile');
    reopenTasks(notebook, id, ['Chile'], 'Use the median', true);
    expect(workLimitsOf(answer()).limit).toBe(2);
  });

  it('takes a sample from the tasks that need no look', () => {
    done('Chile', true);
    done('Peru');
    done('Iran');
    const sample = sampleOf(readTasks(answer()), 5, () => 0);
    expect(sample.sort()).toEqual(['Iran', 'Peru']);
  });
});
