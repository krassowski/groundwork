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
import type { IAssumption } from '../format';
import { taskId } from '../format';
import type { ITask, ISplitRequest } from '../tasks';
import {
  choicesOf,
  conversationOf,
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
  isUnrated,
  lastOutputs,
  lastRunIn,
  leaveTasks,
  levelOf,
  levelsWhy,
  markStuck,
  messagesOf,
  noteDisputed,
  noteFindingsRead,
  noteTold,
  requireTaskQuestion,
  needsLook,
  outputsHere,
  workLimitsOf,
  taskAnswers,
  taskAt,
  taskNotebook,
  taskWithId,
  indexForTask,
  readTasks,
  refreshFindings,
  releaseTask,
  reopenTasks,
  resumeTask,
  requestsOf,
  sampleOf,
  stateOf,
  stopTask,
  tablePath,
  undoBothRight,
  undoDecision,
  undoRequest,
  undoTask,
  unmarkStuck,
  usualTime,
  optionsOf,
  wantedTasks,
  willCompare,
  writeBothRight,
  writeLevels,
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

  describe('with what all tasks assume', () => {
    const assumesOf = (assumes: ISplitRequest['assumes']): IAssumption[] =>
      writeSplit(notebook, { ...REQUEST, assumes }, 'b').record.assumes;

    it('keeps the icon of an assumption', () => {
      expect(assumesOf([{ text: 'a', icon: 'time' }])).toEqual([
        { options: [{ text: 'a' }], icon: 'time' }
      ]);
    });

    it('takes an assumption as plain text', () => {
      expect(assumesOf(['a'])).toEqual([{ options: [{ text: 'a' }] }]);
    });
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

  describe('that an agent does again', () => {
    const work = { started: '2026-01-01T10:00', read_at: ['2026-01-01T10:01'] };
    const state = (): ITask =>
      readTasks(answer()).find(each => each.name === 'Peru')!;

    beforeEach(() => {
      const finding = { finding: 'Yes, 3', at: '2026-01-01T10:05' };
      writeTask(notebook, id, 'Peru', { state: 'done', ...work, ...finding });
      reopenTasks(notebook, id, ['Peru'], 'Leave 2015 out');
    });

    it('keep the time of the agent before', () => {
      expect(state().earlier).toEqual([{ ...work, ended: '2026-01-01T10:05' }]);
    });

    it('have the time of that agent once after the person takes it back', () => {
      undoDecision(notebook, id, 'Peru');
      expect(state()).toMatchObject(work);
      expect(state().earlier).toBeUndefined();
    });

    it('have no decision after the person takes it back from an agent', () => {
      const asked = stateOf(notebook, id, 'Peru')!;
      writeTask(notebook, id, 'Peru', { ...asked, state: 'working' });
      undoDecision(notebook, id, 'Peru');
      expect(state().decision).toBeUndefined();
    });
  });

  describe('whose agent the person stopped', () => {
    const state = (): ITask =>
      readTasks(answer()).find(each => each.name === 'Peru')!;
    const started = '2026-01-01T10:00:00.000Z';

    beforeEach(() => {
      writeTask(notebook, id, 'Peru', { state: 'working', started });
      stopTask(notebook, id, 'Peru');
    });

    it('go on as before when the agent does not know it', () => {
      const needsAgent = resumeTask(notebook, id, 'Peru');
      expect([needsAgent, state()]).toEqual([
        false,
        expect.objectContaining({ state: 'working', started })
      ]);
    });

    it('wait for another agent when the agent knows it', () => {
      noteTold(notebook, id, 'Peru');
      const needsAgent = resumeTask(notebook, id, 'Peru');
      expect([needsAgent, state().state]).toEqual([true, 'waiting']);
    });

    it('still wait for another agent after a second click', () => {
      noteTold(notebook, id, 'Peru');
      resumeTask(notebook, id, 'Peru');
      resumeTask(notebook, id, 'Peru');
      expect(state().state).toBe('waiting');
    });

    it('wait for another agent when the person asks again', () => {
      noteTold(notebook, id, 'Peru');
      resumeTask(notebook, id, 'Peru');
      leaveTasks(notebook, id, ['Peru']);
      const needsAgent = resumeTask(notebook, id, 'Peru');
      expect([needsAgent, state().wanted]).toEqual([true, true]);
    });

    it('keep a finding that they got in the meantime', () => {
      writeTask(notebook, id, 'Peru', { state: 'done', finding: 'Yes, 3' });
      resumeTask(notebook, id, 'Peru');
      expect(state().state).toBe('done');
    });

    it('are given to the next agent when the person lets one take them', () => {
      releaseTask(notebook, id, 'Peru');
      expect(wantedTasks(answer())).toEqual(['Peru']);
    });

    it('still end the turn of their agent after the person asks twice', () => {
      releaseTask(notebook, id, 'Peru');
      reopenTasks(notebook, id, ['Peru'], 'Leave 2015 out');
      expect(state().taken_away).toBe(true);
    });

    it('keep the time of the agent that knows it', () => {
      const stopped = '2026-01-01T10:05:00.000Z';
      const known = { state: 'stopped', started, stopped, told: true } as const;
      writeTask(notebook, id, 'Peru', known);
      resumeTask(notebook, id, 'Peru');
      expect(state().earlier).toEqual([{ started, ended: stopped }]);
    });

    it('stay stopped when the person stops the question too', () => {
      haltTasks(notebook, id);
      expect(state().state).toBe('stopped');
    });

    it('wait for another agent after the person stopped the question too', () => {
      haltTasks(notebook, id);
      expect(resumeTask(notebook, id, 'Peru')).toBe(true);
    });

    it('are not in the request for the other tasks', () => {
      done('Chile');
      done("Côte d'Ivoire");
      expect(goOnMessage(answer())).toContain('the tasks "Kenya", "Iran" of');
    });

    it('wait for another agent when the person lets one take them', () => {
      releaseTask(notebook, id, 'Peru');
      expect(state().state).toBe('waiting');
    });

    it('are named in the text of the findings', () => {
      expect(findings()).toContain(
        '**Stopped by a person, so not done:** Peru'
      );
    });

    it('leave a task alone that waits or is done', () => {
      done('Chile');
      stopTask(notebook, id, 'Chile');
      stopTask(notebook, id, 'Kenya');
      const states = readTasks(answer()).map(each => each.state);
      expect(states.filter(each => each === 'stopped')).toHaveLength(1);
    });
  });

  it('names only the tasks that the person asks for in the message', () => {
    expect(goOnMessage(answer(), ["Côte d'Ivoire", 'Iran'])).toContain(
      `Go on with the tasks "Côte d'Ivoire", "Iran" of`
    );
  });

  it('names a task in the message that only another page asked for', () => {
    done('Iran');
    expect(goOnMessage(answer(), ['Iran'])).toContain('the task "Iran" of');
  });

  describe('that used the message of a task', () => {
    const minute = (after: number): string => `2026-01-01T10:0${after}:00.000Z`;
    const marked = (): string[] =>
      readTasks(answer())
        .filter(each => each.corrected && needsLook(each))
        .map(({ name, corrected }) => `${name}: ${corrected}`);
    const use = (name: string, more: Partial<ITask>): void =>
      writeTask(notebook, id, name, {
        state: 'done',
        finding: 'Yes, 3',
        started: minute(0),
        read_until: minute(1),
        read_at: [minute(2)],
        at: minute(3),
        ...more
      });

    beforeEach(() => {
      jest.useFakeTimers({ now: Date.parse(minute(1)) });
      writeMessage(notebook, id, { task: 'Chile', text: 'Leave 2015 out' });
      done('Chile');
      use('Peru', { follows: ['Chile'] });
      jest.setSystemTime(Date.parse(minute(4)));
      decideTask(notebook, id, 'Chile', 'No, 4');
      jest.setSystemTime(Date.parse(minute(5)));
    });

    afterEach(() => jest.useRealTimers());

    it('need a look after the person corrected its finding', () => {
      expect(marked()).toEqual(['Peru: Chile']);
    });

    it('say so in the text of the findings', () => {
      refreshFindings(notebook, id);
      expect(findings()).toContain(
        '*(uses the message of Chile, whose finding a person corrected)*'
      );
    });

    it('need no look after the person decided on them', () => {
      decideTask(notebook, id, 'Peru');
      expect(marked()).toEqual([]);
    });

    it('need no look after the person takes the correction back', () => {
      undoDecision(notebook, id, 'Chile');
      expect(marked()).toEqual([]);
    });

    it('need no look when their agents disagreed with it', () => {
      use('Kenya', { disagrees_with: ['Chile'] });
      expect(marked()).toEqual(['Peru: Chile']);
    });

    it('can be read when a merge of two notebooks lost the state of one', () => {
      const text = 'The same as Chile';
      writeMessage(notebook, id, { task: 'Kenya', follows: ['Chile'], text });
      expect(marked()).toEqual(['Peru: Chile']);
    });

    it('need no look when only an agent before the last one used it', () => {
      const text = 'The same as Chile';
      const read = { started: minute(0), read_at: [minute(1)] };
      jest.setSystemTime(Date.parse(minute(2)));
      writeMessage(notebook, id, { task: 'Kenya', follows: ['Chile'], text });
      const earlier = [{ ...read, ended: minute(2) }];
      use('Kenya', { started: minute(3), read_at: [minute(3)], earlier });
      expect(marked()).toEqual(['Peru: Chile']);
    });

    it('need no look when their findings are later than the correction', () => {
      use('Peru', { follows: ['Chile'], at: minute(5) });
      expect(marked()).toEqual([]);
    });
  });

  describe('with a pair of tasks that are both right', () => {
    const pairs = (): string[][] =>
      conversationOf(answer()).bothRight.map(({ tasks }) => tasks);

    beforeEach(() => writeBothRight(notebook, id, ['Chile', 'Peru']));

    it('keep the pair', () => {
      expect(pairs()).toEqual([['Chile', 'Peru']]);
    });

    it('forget the pair when the person takes it back', () => {
      undoBothRight(notebook, id, ['Peru', 'Chile']);
      expect(pairs()).toEqual([]);
    });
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
        writeMessage(theirs, id, { task: 'Peru', text: 'Check 2015' });
        writeMessage(notebook, id, { text: 'Leave 2015 out' });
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
      'task,needs_look,level,finding,assumed_differently,decision\nChile,FALSE,,"Yes, 3",,\n'
    );
  });

  describe('writeLevels', () => {
    const level = (name: string): string | undefined =>
      levelOf(readTasks(answer()).find(each => each.name === name)!);

    beforeEach(() => {
      done('Chile', true);
      done('Peru', true);
      done('Kenya', true);
      done('Iran');
      writeLevels(
        notebook,
        id,
        { Chile: 'note', Peru: 'critical', Kenya: 'look' },
        'Without Peru, the mean is 2.'
      );
    });

    it('sets the level of each finding that needs a look', () => {
      expect(['Chile', 'Peru', 'Kenya', 'Iran'].map(level)).toEqual([
        'note',
        'critical',
        'look',
        undefined
      ]);
    });

    it('lists the critical findings first in the text', () => {
      const text = findings();
      const places = [
        'Without Peru, the mean is 2.',
        '**Critical:**\n\n- [Peru]',
        '**To look at:**\n\n- [Kenya]',
        '**Notes:**\n\n- [Chile]'
      ].map(each => text.indexOf(each));
      expect(places).toEqual(
        [...places].filter(place => place >= 0).sort((a, b) => a - b)
      );
    });

    it('counts the critical findings in the text', () => {
      expect(findings()).toContain(
        '4 of 5 tasks are done, 1 critical, and 1 needs a look.'
      );
    });

    it('has the levels in the table', () => {
      expect(findingsTable(readTasks(answer()))).toContain(
        'Peru,TRUE,critical'
      );
    });

    describe('after an agent gave another finding', () => {
      beforeEach(() =>
        writeTask(notebook, id, 'Chile', {
          state: 'done',
          finding: 'No, 4',
          look: true,
          at: new Date(Date.now() + 1000).toISOString()
        })
      );

      it('has no level for that finding', () => {
        expect(isUnrated(readTasks(answer())[0])).toBe(true);
      });

      it('does not show what the critical findings change', () => {
        expect(levelsWhy(answer())).toBeUndefined();
      });
    });

    it('has no level after the person agrees with the finding', () => {
      decideTask(notebook, id, 'Peru');
      expect(level('Peru')).toBeUndefined();
    });

    it('makes a disputed note a finding that needs a look', () => {
      const place = { question: id, name: 'Chile' };
      disputeFinding(notebook, place, { by: 'Codex', text: 'Wrong' });
      expect(level('Chile')).toBe('look');
    });
  });

  describe('willCompare', () => {
    const doneAt = (at: number): void => {
      writeWorkLimits(notebook, id, {});
      REQUEST.tasks.forEach(name =>
        writeTask(notebook, id, name, {
          state: 'done',
          finding: 'Yes',
          look: true,
          at: new Date(at).toISOString()
        })
      );
    };

    it('is true just after the last finding', () => {
      doneAt(Date.now());
      expect(willCompare(answer(), false)).toBe(true);
    });

    it('is false some minutes after the last finding', () => {
      doneAt(Date.now() - 11 * 60_000);
      expect(willCompare(answer(), false)).toBe(false);
    });

    it('is true as long as the agent of the chat works', () => {
      doneAt(Date.now() - 11 * 60_000);
      expect(willCompare(answer(), true)).toBe(true);
    });

    it('is false while the other tasks wait for the person', () => {
      done('Chile', true);
      done('Peru', true);
      expect(willCompare(answer(), true)).toBe(false);
    });
  });

  describe('writeOptions', () => {
    const one = { text: 'Use the mean', tasks: ['Chile', 'Peru'] };
    const other = { text: 'Use the median', tasks: ["Côte d'Ivoire"] };
    const keep = (choice: string, options = [one, other]): void =>
      writeOptions(notebook, id, { choice, options });
    const choices = (): (string | undefined)[] =>
      choicesOf(optionsOf(answer())).map(each => each.choice);

    beforeEach(() =>
      ['Chile', 'Peru', "Côte d'Ivoire"].forEach(each => done(each))
    );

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

    it('has the choice again after the person takes the request back', () => {
      keep('which average');
      reopenTasks(notebook, id, ["Côte d'Ivoire"], 'Look again');
      undoDecision(notebook, id, "Côte d'Ivoire");
      expect(choices()).toEqual(['which average']);
    });

    describe('for a task that is done again', () => {
      beforeEach(() => {
        keep('which average');
        reopenTasks(notebook, id, ['Peru'], 'Look again');
        const { asked_at } = stateOf(notebook, id, 'Peru')!;
        const finding = { finding: 'No', asked_at };
        writeTask(notebook, id, 'Peru', { state: 'done', ...finding });
      });

      it('leaves out its new finding until an agent compares it', () => {
        expect(optionsOf(answer())[0].tasks).toEqual(['Chile']);
      });

      it('takes its new finding once an agent has compared it', () => {
        keep('which average');
        expect(optionsOf(answer())[0].tasks).toEqual(['Chile', 'Peru']);
      });

      it('takes its new finding when the clock of the request was ahead', () => {
        const asked_at = '2999-01-01T00:00:00.000Z';
        const state = stateOf(notebook, id, 'Peru')!;
        writeTask(notebook, id, 'Peru', { ...state, asked_at });
        keep('which average');
        expect(optionsOf(answer())[0].tasks).toEqual(['Chile', 'Peru']);
      });
    });
  });

  describe('that the person asks for again', () => {
    beforeEach(() => {
      const started = '2026-01-01T10:00:00.000Z';
      const finding = { finding: 'Yes, 3', started, at: started };
      const to = ['Chile', 'Peru'];
      to.forEach(name =>
        writeTask(notebook, id, name, { state: 'done', ...finding })
      );
      reopenTasks(notebook, id, to, 'Leave 2015 out', true, to);
    });

    const requests = (): [string, string[]][] =>
      requestsOf(answer()).map(({ message, tasks }) => [message.text, tasks]);

    it('are listed with the message of the person', () => {
      expect(requests()).toEqual([['Leave 2015 out', ['Chile', 'Peru']]]);
    });

    it('leave the list once they are done', () => {
      done('Peru');
      expect(requests()).toEqual([['Leave 2015 out', ['Chile']]]);
    });

    it('stay in the list when another agent takes them', () => {
      releaseTask(notebook, id, 'Peru');
      expect(requests()).toEqual([['Leave 2015 out', ['Chile', 'Peru']]]);
    });

    it('have their earlier findings after the person takes it back', () => {
      undoRequest(notebook, id, requestsOf(answer())[0]);
      expect(readTasks(answer()).map(each => each.finding)).toEqual([
        'Yes, 3',
        undefined,
        'Yes, 3',
        undefined,
        undefined
      ]);
    });

    describe('and that the person takes back once another one is done', () => {
      beforeEach(() => {
        const [{ message }] = requestsOf(answer());
        const finding = { finding: 'No, 2', asked_at: message.at };
        writeTask(notebook, id, 'Peru', { state: 'done', ...finding });
        undoRequest(notebook, id, requestsOf(answer())[0]);
      });

      it('keep the message for the other one', () => {
        expect(messagesOf(answer())).toEqual([
          { text: 'Leave 2015 out', at: expect.anything(), to: ['Peru'] }
        ]);
      });
    });

    it('take a message back that no agent has read', () => {
      undoRequest(notebook, id, requestsOf(answer())[0]);
      expect(messagesOf(answer())).toEqual([]);
    });

    it('keep the messages of agents when the person takes one back', () => {
      writeMessage(notebook, id, { task: 'Chile', text: 'Check 2015' });
      undoRequest(notebook, id, requestsOf(answer())[0]);
      const texts = messagesOf(answer()).map(({ text }) => text);
      expect(texts).toEqual(['Check 2015']);
    });

    it('mark a message that an agent has read as taken back', () => {
      const [request] = requestsOf(answer());
      const { at } = request.message;
      const state = stateOf(notebook, id, 'Peru')!;
      const read = { started: at, read_until: at, read_at: [at] };
      writeTask(notebook, id, 'Peru', { ...state, state: 'working', ...read });
      undoRequest(notebook, id, request);
      expect(messagesOf(answer())).toEqual([
        { ...request.message, taken_back: true }
      ]);
    });

    it('have a mark in the text of the findings once taken back', () => {
      const [request] = requestsOf(answer());
      const { at } = request.message;
      const read = { started: at, read_until: at, read_at: [at] };
      const state = stateOf(notebook, id, 'Peru')!;
      writeTask(notebook, id, 'Peru', { ...state, state: 'working', ...read });
      undoRequest(notebook, id, request);
      expect(findings()).toContain('- **You**: Leave 2015 out *(taken back)*');
    });

    it('keep the message for the others when the person takes one back', () => {
      undoTask(notebook, id, 'Peru');
      expect(requests()).toEqual([['Leave 2015 out', ['Chile']]]);
    });
  });

  it('takes the decision about a task back that nobody does again', () => {
    done('Chile');
    decideTask(notebook, id, 'Chile', 'No, 4');
    undoTask(notebook, id, 'Chile');
    expect(readTasks(answer())[0]).toMatchObject({ finding: 'Yes, 3' });
  });

  describe('as the messages show them', () => {
    const options = (): string[][] =>
      conversationOf(answer()).options.map(({ tasks }) => tasks);

    beforeEach(() => {
      ['Chile', 'Peru'].forEach(each => done(each));
      const mean = { text: 'Use the mean', tasks: ['Chile'] };
      const median = { text: 'Use the median', tasks: ['Peru'] };
      writeOptions(notebook, id, { options: [mean, median] });
      reopenTasks(notebook, id, ['Peru'], 'Look again');
    });

    it('keep their option while an agent does them again', () => {
      expect(options()).toEqual([['Chile'], ['Peru']]);
    });

    it('have no option for a new finding that no agent has compared', () => {
      const at = '2999-01-01T00:00:00.000Z';
      writeTask(notebook, id, 'Peru', { state: 'done', finding: 'No', at });
      expect(options()).toEqual([]);
    });

    it('have an option when the clock of the comparison is behind', () => {
      const at = '2999-01-01T00:00:00.000Z';
      writeTask(notebook, id, 'Peru', { state: 'done', finding: 'No', at });
      const mean = { text: 'Use the mean', tasks: ['Chile'] };
      const median = { text: 'Use the median', tasks: ['Peru'] };
      writeOptions(notebook, id, { options: [mean, median] });
      expect(options()).toEqual([['Chile'], ['Peru']]);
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

    it('sets no variable when only the name of the task has the word', () => {
      expect(setupOf('open("{task}.csv")', 'task 1')).toBe(
        'open("task 1.csv")'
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

  it.each([
    ['its ID', 'Peru'],
    ['the number that a later agent adds', 'Peru~2']
  ])('finds the task with %s', (_, name) => {
    expect(taskWithId(notebook, `${id}/${name}`)).toMatchObject({
      name: 'Peru',
      notebook: 'checks/peru.ipynb'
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
        'Chile,TRUE,,"Yes, 3",,agreed'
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

  it('lets the tasks that the person asked for wait after a stop', () => {
    done('Chile');
    reopenTasks(notebook, id, ['Chile'], 'Look again', true);
    haltTasks(notebook, id);
    expect(isHeld(answer())).toBe(true);
    expect(wantedTasks(answer())).toEqual([]);
  });

  it('keeps the earlier finding of a task that the person stops with the question', () => {
    done('Chile');
    reopenTasks(notebook, id, ['Chile'], 'Look again');
    const asked = stateOf(notebook, id, 'Chile')!;
    writeTask(notebook, id, 'Chile', { ...asked, state: 'working' });
    haltTasks(notebook, id);
    expect(readTasks(answer())[0].before).toBe('Yes, 3');
  });

  describe('that are more than a message to the agent can name', () => {
    const names = Array.from({ length: 12 }, (_, i) => `Region ${i + 1}`);

    it.each<[string, string[] | undefined, string]>([
      ['are only counted', undefined, 'Go on with the other 12 tasks of'],
      ['are not all that wait', names.slice(1), 'Go on with 11 tasks of']
    ])('%s', (_, asked, words) => {
      const request = { ...REQUEST, tasks: names };
      const split = writeSplit(notebook, request, 'regions');
      expect(goOnMessage(split, asked)).toContain(words);
    });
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

  describe('with an agent that takes long', () => {
    const task: ITask = {
      name: 'a',
      notebook: '',
      state: 'working',
      started: '2020-01-01T00:00:00Z',
      disputes: []
    };

    it.each([
      ['had the longest pause that was measured', 186, false],
      ['called no tool for more than 5 minutes', 301, true]
    ])('knows whether it is silent once it %s', (_, seconds, expected) => {
      const now = Date.now();
      expect(isSilent(task, now - seconds * 1000, now)).toBe(expected);
    });

    it.each([
      [59, false],
      [61, true]
    ])(
      'gives it a minute to call after the page opened (%i s)',
      (seconds, expected) => {
        const now = performance.timeOrigin + seconds * 1000;
        expect(isSilent(task, undefined, now)).toBe(expected);
      }
    );
  });

  describe('whose agent is stuck', () => {
    const chile = (): ITask => readTasks(answer())[0];
    const working = {
      state: 'working',
      agent: 'Codex',
      started: '2026-12-23T10:00:00Z'
    } as const;

    beforeEach(() => {
      writeTask(notebook, id, 'Chile', working);
      markStuck(notebook, id, 'Chile', 'No kernel.');
    });

    it('has the reason', () => {
      expect(chile()).toMatchObject({ state: 'stuck', why: 'No kernel.' });
    });

    it('has the reason of its last call', () => {
      markStuck(notebook, id, 'Chile', 'A dialog is open.');
      expect(chile().why).toBe('A dialog is open.');
    });

    it('is as before once a call works', () => {
      unmarkStuck(notebook, id, 'Chile');
      expect(stateOf(notebook, id, 'Chile')).toEqual(working);
    });

    it('goes to another agent when the person wants it', () => {
      releaseTask(notebook, id, 'Chile');
      expect(chile()).toMatchObject({ state: 'waiting', taken_away: true });
    });

    it('waits after the person stopped the question', () => {
      expect(haltTasks(notebook, id)).toEqual(['Chile']);
      expect(chile().state).toBe('waiting');
    });

    it('has its reason once below the question', () => {
      writeTask(notebook, id, 'Peru', working);
      markStuck(notebook, id, 'Peru', 'No kernel.');
      expect(findings()).toContain(
        '**Stuck, so not done:**\n\n- Chile, Peru: No kernel.'
      );
    });
  });

  it('keeps a finding when a later call of its agent is refused', () => {
    done('Chile');
    markStuck(notebook, id, 'Chile', 'No kernel.');
    expect(readTasks(answer())[0].state).toBe('done');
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
