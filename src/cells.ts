import type {
  ISharedCell,
  ISharedCodeCell,
  ISharedMarkdownCell,
  ISharedNotebook,
  SharedCell,
  YMarkdownCell,
  YNotebook
} from '@jupyter/ydoc';
import type { IOutput } from '@jupyterlab/nbformat';
import type { PartialJSONValue } from '@lumino/coreutils';
import { UUID } from '@lumino/coreutils';

import type {
  CodeRunRecord,
  IAnswerRecord,
  ICodeRun,
  IDispute,
  IEdit,
  ITaskNews,
  ITaskState,
  IPrompt,
  IQuestionRecord,
  IQuestionRun,
  ISentCode,
  RequestedCell
} from './format';
import {
  applyEdits,
  backwards,
  changeOptions,
  hasCode,
  hashOf,
  isId,
  METADATA_KEY,
  oneLine,
  plainName,
  taskId,
  parseTaskId,
  questionMetadata,
  readQuestionRun,
  RUN_KEY,
  sourceOf,
  textIn,
  usedOption
} from './format';
import type { IFact } from './facts';
import { factIn } from './facts';
import { errorOf, imagesOf, textOf, wholeTextOf } from './outputs';
import type { IAssumptionLine, ISplice } from './text';
import {
  canHaveCode,
  paragraphsOf,
  piecesOf,
  readAssumptions,
  readDisputes,
  readQuestion,
  readRecord,
  spliceDispute,
  spliceId,
  spliceKept,
  spliceResolved,
  spliceOption,
  wordsOf,
  writeQuestion
} from './text';

/** The metadata key of Whybook, which shows the answers too. */
const WHYBOOK_KEY = 'whybook';

export interface INewAnswer {
  question: string;
  /** The first code of each task of a question. */
  setup?: string;
  /** The code that checks the assumptions, one cell for each check. */
  evidence?: string[];
  cells: RequestedCell[];
  record: IQuestionRecord;
  fold: boolean;
  /** Without it, the answer goes below the last cell. */
  index?: number;
}

export interface IAnswer {
  id: string;
  question: string;
  record: IQuestionRecord;
  cell: ISharedMarkdownCell;
  index: number;
  code: ISharedCodeCell[];
  /** The Markdown cells with explanations. */
  text: ISharedMarkdownCell[];
  lines: IAssumptionLine[];
  /** Only set when the cells of the tasks are in the notebook. */
  tasks?: IAnswer[];
}

/** Stored in the metadata, because a question alone has no comments. */
interface IPromptRecord {
  id: string;
  prompt: IPrompt;
}

/** Null for a cell without a question. */
export function questionRecord(cell: ISharedCell): IQuestionRecord | null {
  if (cell.cell_type !== 'markdown') {
    return null;
  }
  const waiting = cell.getMetadata(METADATA_KEY) as unknown as
    IPromptRecord | undefined;
  if (!waiting?.prompt) {
    return readRecord(cell.getSource());
  }
  const { id, prompt } = waiting;
  const about = isId(prompt.cell) ? { cell: prompt.cell } : {};
  return isId(id) ? { id, prompt: about, assumes: [] } : null;
}

function codeRecord(cell: ISharedCell): IAnswerRecord | undefined {
  return cell.getMetadata(METADATA_KEY) as unknown as IAnswerRecord | undefined;
}

export function questionRun(answer: IAnswer): IQuestionRun {
  return readQuestionRun(answer.cell.getMetadata());
}

function runRecord(cell: ISharedCodeCell): CodeRunRecord {
  return (cell.getMetadata(RUN_KEY) ?? {}) as CodeRunRecord;
}

/** For a cell whose count was cleared before it ran. */
export function hasFinished(cell: ISharedCodeCell): boolean {
  return cell.execution_count !== null && cell.executionState === 'idle';
}

/** Undefined until the code has run, and while it runs again. */
export function codeRun(cell: ISharedCodeCell): ICodeRun | undefined {
  const { sent, ...last } = runRecord(cell);
  if (sent) {
    // The code can finish on the server after the page has gone.
    return hasFinished(cell) ? { code: sent.code, at: sent.at } : undefined;
  }
  return last.code === undefined ? undefined : (last as ICodeRun);
}

/** When the code first gave the outputs that the cell has. */
function lastChangeOf(cell: ISharedCodeCell): string | undefined {
  const { sent, ...last } = runRecord(cell);
  const run = codeRun(cell);
  const { at, since } = run && sent ? runOf(cell, sent, last) : (run ?? {});
  return since ?? at;
}

function runOf(
  cell: ISharedCodeCell,
  { code, at }: ISentCode,
  before: Partial<ICodeRun>
): ICodeRun {
  const outputs = cell.getOutputs();
  const result = hashOf([resultHash(outputs), ...imagesOf(outputs)].join());
  const isSame = before.code === code && before.result === result;
  return {
    code,
    at,
    result,
    ...(isSame ? { since: before.since ?? before.at } : {})
  };
}

/** Whether the code runs for a page that can be gone. The file does not keep the state. */
export function runsOnServer(cell: ISharedCodeCell): boolean {
  return (
    runRecord(cell).sent !== undefined && cell.executionState === 'running'
  );
}

export function isAnswerCode(cell: ISharedCell): boolean {
  return cell.cell_type === 'code' && codeRecord(cell)?.answer_to !== undefined;
}

function isAnswerText(cell: ISharedCell): boolean {
  return (
    cell.cell_type === 'markdown' && codeRecord(cell)?.answer_to !== undefined
  );
}

/** The question, the code and the explanations. */
export function cellsOf({ cell, code, text }: IAnswer): ISharedCell[] {
  return [cell, ...code, ...text];
}

export function isEvidence(cell: ISharedCell): boolean {
  return isAnswerCode(cell) && codeRecord(cell)!.evidence === true;
}

/** The code whose output is the result, without the evidence. */
export function resultCode({ code }: IAnswer): ISharedCodeCell[] {
  return code.filter(cell => !isEvidence(cell));
}

export function isTaskCode(cell: ISharedCell): boolean {
  const id = cell.cell_type === 'code' && codeRecord(cell)?.answer_to;
  return Boolean(id && parseTaskId(id));
}

export function readAnswers(notebook: ISharedNotebook): IAnswer[] {
  const answers: IAnswer[] = [];
  let current: IAnswer | null = null;
  notebook.cells.forEach((cell, index) => {
    const record = questionRecord(cell);
    if (record) {
      const source = cell.getSource();
      current = {
        id: record.id,
        question: readQuestion(source) ?? promptWords(cell, record),
        record,
        cell: cell as ISharedMarkdownCell,
        index,
        code: [],
        text: [],
        lines: record.prompt
          ? []
          : readAssumptions(source).map(({ line }) => line)
      };
      answers.push(current);
    } else if (
      // A cell that was copied below another question belongs to no answer.
      current &&
      codeRecord(cell)?.answer_to === current.id
    ) {
      if (isAnswerCode(cell)) {
        current.code.push(cell as ISharedCodeCell);
      } else if (isAnswerText(cell)) {
        current.text.push(cell as ISharedMarkdownCell);
      }
    }
  });
  return answers.map(answer => {
    const { id, code, record } = answer;
    if (record.split) {
      const isOwn = (each: IAnswer): boolean =>
        each.record.task?.question === id;
      return { ...answer, tasks: answers.filter(isOwn) };
    }
    return code.length > 0 || record.prompt
      ? answer
      : // The lists in an answer without code are not assumptions.
        { ...answer, record: { ...record, assumes: [] }, lines: [] };
  });
}

/** A question that was sent is rendered, and before that its source is on the page. */
function promptWords(cell: ISharedCell, { prompt }: IQuestionRecord): string {
  const source = cell.getSource().trim();
  const { sent } = readQuestionRun(cell.getMetadata());
  return prompt ? (sent ? wordsOf(source) : source) : '';
}

export function findAnswer(
  notebook: ISharedNotebook,
  id: string
): IAnswer | undefined {
  return readAnswers(notebook).find(answer => answer.id === id);
}

export function newId(): string {
  return UUID.uuid4().slice(0, 8);
}

/**
 * Give pasted answers new IDs, and link code to the question above it. Two
 * pages would write two IDs into one comment, so the answers that another page
 * wrote are left unless `ofOthers` is set. Returns whether one is left.
 */
export function normalizeAnswers(
  notebook: ISharedNotebook,
  ofOthers = false
): boolean {
  const answers = readAnswers(notebook);
  const originals = new Map<string, IAnswer>();
  for (const answer of answers) {
    const known = originals.get(answer.id);
    if (!known || questionRun(answer).cell_id === answer.cell.id) {
      originals.set(answer.id, answer);
    }
  }
  const isCopy = (each: IAnswer): boolean => originals.get(each.id) !== each;
  const isPlain = (each: IAnswer): boolean =>
    codeToLink(notebook, each).length > 0;
  const isOwn = ({ cell }: IAnswer): boolean =>
    ofOthers || isOfThisPage(notebook, cell);
  const copies = answers.filter(each => isCopy(each) && isOwn(each));
  const plain = answers.filter(each => isPlain(each) && isOwn(each));
  const isLeft = answers.some(
    each => !isOwn(each) && (isCopy(each) || isPlain(each))
  );
  if (copies.length + plain.length === 0) {
    return isLeft;
  }
  notebook.transact(() => {
    /** The new ID of each copied question, for the copies of its tasks. */
    const copied = new Map<string, string>();
    for (const { id: before, record, cell, code, text } of copies) {
      const { task } = record;
      const question = task && copied.get(task.question);
      // A task that is copied without its question becomes an ordinary answer.
      const id = question ? taskId({ ...task!, question }) : newId();
      copied.set(before, id);
      if (record.prompt) {
        setPrompt(cell, { id, prompt: record.prompt });
      } else {
        splice(cell, [spliceId(cell.getSource(), id)]);
      }
      [...code, ...text].forEach(each =>
        setCodeRecord(each, { ...codeRecord(each)!, answer_to: id })
      );
    }
    for (const answer of plain) {
      codeBelow(notebook, answer).forEach(cell => {
        setCodeRecord(cell, { answer_to: answer.id });
        if (cell.execution_count !== null) {
          setCodeRun(cell, cell.getSource());
        }
      });
    }
  }, false);
  return isLeft;
}

function isOfThisPage(
  notebook: ISharedNotebook,
  cell: ISharedMarkdownCell
): boolean {
  const writer = (cell as YMarkdownCell).ymodel._item?.id.client;
  return writer === (notebook as YNotebook).ydoc.clientID;
}

/** The code that `normalizeAnswers` links to an answer without code. */
export function codeToLink(
  notebook: ISharedNotebook,
  answer: IAnswer
): ISharedCodeCell[] {
  const { cell, code, record } = answer;
  return !record.prompt && code.length === 0 && canHaveCode(cell.getSource())
    ? codeBelow(notebook, answer)
    : [];
}

/** The cells directly below a question that belong to no answer. */
function codeBelow(
  notebook: ISharedNotebook,
  { index }: IAnswer
): ISharedCodeCell[] {
  const below = notebook.cells.slice(index + 1);
  const end = below.findIndex(
    cell => cell.cell_type !== 'code' || codeRecord(cell) !== undefined
  );
  return (end === -1 ? below : below.slice(0, end)).filter(
    (cell): cell is ISharedCodeCell => cell.getSource().trim() !== ''
  );
}

/** From the end, because each change moves the text after it. */
function splice(cell: ISharedCell, splices: ISplice[]): void {
  [...splices]
    .sort((a, b) => b.start - a.start)
    .forEach(({ start, end, text }) => cell.updateSource(start, end, text));
}

/** Null marks the question as answered. */
export function setPrompt(
  cell: ISharedCell,
  waiting: IPromptRecord | null
): void {
  if (waiting) {
    cell.setMetadata(METADATA_KEY, waiting as unknown as PartialJSONValue);
  } else {
    cell.deleteMetadata(METADATA_KEY);
  }
}

function setCodeRecord(cell: ISharedCell, record: IAnswerRecord): void {
  cell.setMetadata(METADATA_KEY, record as unknown as PartialJSONValue);
}

export function codeAbove(
  notebook: ISharedNotebook,
  answer: Pick<IAnswer, 'index'>
): ISharedCodeCell[] {
  return notebook.cells
    .slice(0, answer.index)
    .filter(
      (cell): cell is ISharedCodeCell =>
        cell.cell_type === 'code' &&
        !isTaskCode(cell) &&
        cell.getSource().trim() !== ''
    );
}

export function hasFailed(cell: ISharedCodeCell): boolean {
  return (
    errorOf(cell.getOutputs()) !== null &&
    codeRun(cell)?.code === hashOf(cell.getSource())
  );
}

/** A failed answer stops at its error, unless this answer builds on it. */
export function cellsBefore(
  notebook: ISharedNotebook,
  answer: Pick<IAnswer, 'index'> & { record?: IAnswer['record'] }
): ISharedCodeCell[] {
  const answers = readAnswers(notebook);
  const sources = new Set<string>();
  const add = (record?: IAnswer['record']): void =>
    record?.builds_on?.forEach(({ id, notebook: other }) => {
      if (!other && !sources.has(id)) {
        sources.add(id);
        add(answers.find(each => each.id === id)?.record);
      }
    });
  add(answer.record);
  const failed = new Set(
    answers
      .filter(({ id }) => !sources.has(id))
      .flatMap(({ code }) => {
        const first = code.findIndex(hasFailed);
        return first === -1 ? [] : code.slice(first).map(cell => cell.id);
      })
  );
  return codeAbove(notebook, answer).filter(cell => !failed.has(cell.id));
}

/** Empty cells at the end stay last. */
export function endOf(notebook: ISharedNotebook): number {
  let index = notebook.cells.length;
  while (index > 0 && notebook.cells[index - 1].getSource().trim() === '') {
    index -= 1;
  }
  return index;
}

function whybookMetadata(
  question: string,
  record: IQuestionRecord,
  assumptions: string[]
): PartialJSONValue {
  return {
    question: { id: `${METADATA_KEY}:${record.id}`, text: question },
    asked_by: 'user',
    written_by: 'agent',
    ...(record.agent ? { generated_by: { agent: record.agent } } : {}),
    assumptions: assumptions.map(text => ({ text, kind: 'data' }))
  };
}

export interface IWritten {
  answer: IAnswer;
  kept: number;
  keptText: boolean;
}

/** Tells later which pieces of the text a person added. */
export function hashesOf(source: string): string[] {
  return piecesOf(source).map(hashOf);
}

function addedText(answer: IAnswer): string {
  const source = answer.cell.getSource();
  const { written } = questionRun(answer);
  // Without the hashes, only text outside of the assumptions counts as added.
  const added = written
    ? piecesOf(source).filter(piece => !written.includes(hashOf(piece)))
    : paragraphsOf(source);
  return added.join('\n\n');
}

/** Replaces the answer with the same ID. One undo takes it back. */
export function writeAnswer(
  notebook: ISharedNotebook,
  answer: INewAnswer
): IWritten {
  const cell = UUID.uuid4();
  const { record } = answer;
  const question = oneLine(answer.question);
  const texts = record.assumes.map(assumption => assumption.options[0].text);
  const codeCell = (source: string, marks = {}): SharedCell.Cell => ({
    cell_type: 'code',
    source,
    metadata: {
      [METADATA_KEY]: {
        answer_to: record.id,
        written: hashOf(source),
        ...marks
      },
      [WHYBOOK_KEY]: whybookMetadata(question, record, texts),
      ...(answer.fold ? { jupyter: { source_hidden: true } } : {})
    }
  });
  const textCell = (source: string): SharedCell.Cell => ({
    cell_type: 'markdown',
    source,
    metadata: {
      [METADATA_KEY]: { answer_to: record.id, written: hashOf(source) }
    }
  });
  const writtenCell = (requested: RequestedCell): SharedCell.Cell => {
    const [text] = textIn([requested]);
    return text === undefined
      ? codeCell(sourceOf(requested))
      : // A comment can make the text a question.
        textCell(text.replace(/<!--/g, '<! --'));
  };
  const { setup, evidence = [] } = answer;
  const cells: SharedCell.Cell[] = [
    { id: cell, cell_type: 'markdown' },
    ...(setup ? [codeCell(setup)] : []),
    ...evidence.map(check => codeCell(check, { evidence: true })),
    ...answer.cells.map(each => writtenCell(each))
  ];
  let kept = 0;
  const old = findAnswer(notebook, record.id);
  // The answer of a task can arrive while the person works, so undo skips it.
  const canUndo = !record.task || old?.code.some(isEdited) === true;
  // The person resolved a dispute about the old answer only.
  const disputes = old
    ? readDisputes(old.cell.getSource()).map(each => ({
        ...each,
        resolved: false
      }))
    : [];
  cells[0].source = disputes.reduce(
    (text, dispute) => {
      const { start, end, text: added } = spliceDispute(text, dispute);
      return text.slice(0, start) + added + text.slice(end);
    },
    writeQuestion(question, record)
  );
  const written = hashesOf(cells[0].source as string);
  cells[0].metadata = questionMetadata({ cell_id: cell, written });
  const added = old ? addedText(old) : '';
  if (added) {
    cells.push({ cell_type: 'markdown', source: added });
  }
  notebook.transact(() => {
    const index = old?.index ?? answer.index ?? endOf(notebook);
    if (old) {
      kept = removeAnswer(notebook, old);
    }
    notebook.insertCells(index, cells);
  }, canUndo);
  return {
    answer: findAnswer(notebook, record.id)!,
    kept,
    keptText: added !== ''
  };
}

export function isEdited(cell: ISharedCell): boolean {
  const written = codeRecord(cell)?.written;
  return written !== undefined && written !== hashOf(cell.getSource());
}

/** Keeps the cells that a person changed, except those of a task. */
function removeAnswer(notebook: ISharedNotebook, answer: IAnswer): number {
  const isOfPerson = (cell: ISharedCell): boolean =>
    codeRecord(cell)?.written === undefined || isEdited(cell);
  const own = [...answer.code, ...answer.text];
  const kept = answer.record.task ? [] : own.filter(isOfPerson);
  const placeOf = (cell: ISharedCell): number => notebook.cells.indexOf(cell);
  // From the end, because the places change after the transaction.
  for (const cell of own.sort((a, b) => placeOf(b) - placeOf(a))) {
    if (kept.includes(cell)) {
      cell.deleteMetadata(METADATA_KEY);
      cell.deleteMetadata(WHYBOOK_KEY);
    } else {
      notebook.deleteCell(placeOf(cell));
    }
  }
  notebook.deleteCell(answer.index);
  return kept.length;
}

export interface IShownFact extends IFact {
  /** Whether the person keeps the assumption although the data disagree. */
  kept: boolean;
}

/** What the outputs show about each assumption, in the words of the option in use. */
export function factsOf({
  code,
  lines,
  record
}: IAnswer): (IShownFact | null)[] {
  if (record.assumes.length === 0) {
    return [];
  }
  const output = wholeTextOf(code.flatMap(cell => cell.getOutputs()));
  return record.assumes.map((assumption, i) => {
    const { text } = assumption.options[usedOption(assumption)];
    const fact = factIn(output, text);
    return fact && { ...fact, kept: lines[i].kept?.words === fact.line };
  });
}

/** A new notebook has no language before its kernel starts. */
export function languageIn(notebook: ISharedNotebook): string {
  const { kernelspec, language_info } = notebook.getMetadata() as {
    kernelspec?: { language?: string };
    language_info?: { name?: string };
  };
  return kernelspec?.language ?? language_info?.name ?? 'python';
}

export function keepAssumption(
  notebook: ISharedNotebook,
  id: string,
  assumption: number
): void {
  const answer = findAnswer(notebook, id);
  const fact = answer && factsOf(answer)[assumption];
  if (fact?.against) {
    const kept = spliceKept(answer!.lines[assumption], fact.line);
    notebook.transact(() => splice(answer!.cell, [kept]));
  }
}

export function dataDisagree(answer: IAnswer): boolean {
  return factsOf(answer).some(fact => fact?.against && !fact.kept);
}

/** Writes only the facts that changed. */
export function setRun({ cell }: IAnswer, run: IQuestionRun): void {
  const metadata = questionMetadata(run);
  Object.keys(cell.getMetadata())
    .filter(key => key.startsWith(`${METADATA_KEY}:`) && !(key in metadata))
    .forEach(key => cell.deleteMetadata(key));
  Object.entries(metadata).forEach(([key, value]) =>
    // The cell does not write a value that it has.
    cell.setMetadata(key, value as PartialJSONValue)
  );
}

export function writeStopped(
  notebook: ISharedNotebook,
  id: string,
  stopped: string | undefined,
  failed?: ISharedCell
): void {
  const answer = findAnswer(notebook, id);
  if (!answer) {
    return;
  }
  const { code_stopped, failed_cell, ...run } = questionRun(answer);
  if (code_stopped !== stopped || failed_cell !== failed?.id) {
    const reason = {
      ...(stopped ? { code_stopped: stopped } : {}),
      ...(failed ? { failed_cell: failed.id } : {})
    };
    notebook.transact(() => setRun(answer, { ...run, ...reason }), false);
  }
}

export function writeUndecided(
  notebook: ISharedNotebook,
  id: string,
  undecided: string[] | undefined
): void {
  const answer = findAnswer(notebook, id);
  if (answer) {
    const { undecided: _, ...run } = questionRun(answer);
    notebook.transact(() => {
      setRun(answer, undecided ? { ...run, undecided } : run);
    }, false);
  }
}

export function writeCodeRun(
  notebook: ISharedNotebook,
  cell: ISharedCodeCell,
  code: string
): void {
  notebook.transact(() => setCodeRun(cell, code), false);
}

function setCodeRun(cell: ISharedCodeCell, source: string): void {
  const { sent: _, ...before } = runRecord(cell);
  const code = { code: hashOf(source), at: new Date().toISOString() };
  setRunRecord(cell, runOf(cell, code, before));
}

function setRunRecord(cell: ISharedCodeCell, record: CodeRunRecord): void {
  cell.setMetadata(RUN_KEY, record as unknown as PartialJSONValue);
}

/** Before the kernel gets the code of a cell, so that any page can see its end. */
export function noteSent(
  notebook: ISharedNotebook,
  cell: ISharedCodeCell
): void {
  const code = hashOf(cell.getSource());
  const sent = { code, at: new Date().toISOString() };
  notebook.transact(() => {
    // A cell keeps its old count until the server starts it.
    cell.execution_count = null;
    setRunRecord(cell, { ...runRecord(cell), sent });
  }, false);
}

/** Null when the code has changed, so that the option does not apply. */
export function codeWithOption(
  answer: IAnswer,
  assumption: number,
  option: number
): string[] | null {
  const { assumes } = answer.record;
  if (!assumes[assumption] || !hasCode(assumes[assumption], option)) {
    return null;
  }
  const used = assumes.map(usedOption);
  used[assumption] = option;
  return changeOptions(
    resultCode(answer).map(cell => cell.getSource()),
    assumes,
    used
  );
}

/** Null when the code uses none of the options. */
export function optionInCode(
  answer: IAnswer,
  assumption: number
): number | null {
  const choice = answer.record.assumes[assumption];
  const used = usedOption(choice);
  const optionsWithCode = choice.options
    .map((_, option) => option)
    .filter(option => hasCode(choice, option));
  const others = optionsWithCode.filter(option => option !== used);
  if (
    others.length === 0 ||
    others.some(option => codeWithOption(answer, assumption, option))
  ) {
    return used;
  }
  const code = resultCode(answer).map(cell => cell.getSource());
  const editsOf = (option: number): IEdit[] =>
    choice.options[option].edits ?? [];
  const isFirst = optionsWithCode.some(
    option => option > 0 && applyEdits(code, editsOf(option)) !== null
  );
  return (
    optionsWithCode.find(option =>
      option === 0
        ? isFirst
        : applyEdits(code, backwards(editsOf(option))) !== null
    ) ?? null
  );
}

export function correctOption(
  notebook: ISharedNotebook,
  id: string,
  assumption: number,
  option: number
): void {
  const answer = findAnswer(notebook, id);
  const line = answer?.lines[assumption];
  if (answer && line) {
    const source = answer.cell.getSource();
    const choice = answer.record.assumes[assumption];
    notebook.transact(() =>
      splice(answer.cell, spliceOption(source, choice, line, option))
    );
  }
}

/** One undo restores the text and the code. */
export function takeOption(
  notebook: ISharedNotebook,
  id: string,
  assumption: number,
  option: number
): boolean {
  const answer = findAnswer(notebook, id);
  const line = answer?.lines[assumption];
  const code = answer && codeWithOption(answer, assumption, option);
  if (!answer || !line || !code) {
    return false;
  }
  const { record } = answer;
  const splices = spliceOption(
    answer.cell.getSource(),
    record.assumes[assumption],
    line,
    option
  );
  const texts = record.assumes.map((each, i) => {
    const used = i === assumption ? option : usedOption(each);
    return each.options[used].text;
  });
  notebook.transact(() => {
    splice(answer.cell, splices);
    resultCode(answer).forEach((cell, i) => {
      if (cell.getSource() !== code[i]) {
        const edited = isEdited(cell);
        cell.setSource(code[i]);
        if (!edited) {
          const written = hashOf(code[i]);
          setCodeRecord(cell, { ...codeRecord(cell)!, written });
        }
      }
    });
    answer.code.forEach(cell => {
      const kept = cell.getMetadata(WHYBOOK_KEY) as
        { [key: string]: PartialJSONValue } | undefined;
      cell.setMetadata(WHYBOOK_KEY, {
        ...kept,
        ...(whybookMetadata(answer.question, record, texts) as object)
      });
    });
  });
  return true;
}

/** Compares execution counts, because every kernel gives them. */
export function ranAbove(notebook: ISharedNotebook, answer: IAnswer): boolean {
  // The person can run only one of the cells again.
  const first = Math.min(
    ...answer.code.flatMap(cell => cell.execution_count ?? [])
  );
  return codeAbove(notebook, answer).some(
    cell => !isAnswerCode(cell) && (cell.execution_count ?? 0) > first
  );
}

export type Outdated =
  | { kind: 'not run' }
  | { kind: 'code changed' }
  | { kind: 'cell above' }
  | { kind: 'older'; questions: string[] }
  | { kind: 'tasks older'; questions: string[]; tasks: string[] }
  | { kind: 'disputed'; questions: string[] }
  | { kind: 'data disagree'; questions: string[] };

export interface ISourceState {
  /** When it last gave another result. */
  changed?: string;
  isDisputed: boolean;
  /** The questions whose data disagree, among this one and what it builds on. */
  disagreeing: string[];
}

/** An answer that another one builds on. */
interface ISource {
  question: string;
  changed: string;
  state?: ISourceState;
}

export function sourceState(answer: IAnswer, answers: IAnswer[]): ISourceState {
  const isUsed = ({ id }: IAnswer): boolean =>
    id === answer.id ||
    dependentsOf(answers, id).some(each => each.id === answer.id);
  return {
    changed: lastChange(answer),
    isDisputed: hasOpenDispute(answer),
    disagreeing: answers
      .filter(each => dataDisagree(each) && isUsed(each))
      .map(each => each.question)
  };
}

/** `elsewhere` gives the state of an answer in another notebook. */
export function outdated(
  answer: IAnswer,
  answers: IAnswer[],
  elsewhere: (notebook: string, id: string) => ISourceState | undefined
): Outdated | null {
  const sources = (answer.record.builds_on ?? []).map(
    ({ id, notebook, question }) => {
      const source = answers.find(each => each.id === id);
      const state = notebook
        ? elsewhere(notebook, id)
        : source && sourceState(source, answers);
      return { question, changed: state?.changed ?? '', state };
    }
  );
  if (answer.record.split) {
    return olderTasks(answer, sources) ?? doubtful(sources);
  }
  if (answer.code.length === 0) {
    return null;
  }
  const runs = answer.code.map(codeRun);
  if (runs.some(run => !run)) {
    return { kind: 'not run' };
  }
  if (runs.some((run, i) => run!.code !== hashOf(answer.code[i].getSource()))) {
    return { kind: 'code changed' };
  }
  const own = firstRun(answer) ?? '';
  const older = sources.filter(({ changed }) => changed > own);
  return older.length > 0
    ? { kind: 'older', questions: older.map(each => each.question) }
    : doubtful(sources);
}

/** Whether an answer builds on one that is disputed, or that the data disagree with. */
function doubtful(sources: ISource[]): Outdated | null {
  const disputed = sources.filter(({ state }) => state?.isDisputed);
  if (disputed.length > 0) {
    return { kind: 'disputed', questions: disputed.map(each => each.question) };
  }
  const disagreeing = sources.flatMap(({ state }) => state?.disagreeing ?? []);
  return disagreeing.length > 0
    ? { kind: 'data disagree', questions: [...new Set(disagreeing)] }
    : null;
}

/** The tasks whose code ran before the last change of what they build on. */
function olderTasks(answer: IAnswer, sources: ISource[]): Outdated | null {
  const done = Object.entries(questionRun(answer).tasks ?? {})
    .filter(([, { state }]) => state === 'done')
    .map(([name, { at, ran }]) => {
      const own = answer.tasks?.find(each => each.record.task!.name === name);
      return { name, ran: (own ? firstRun(own) : ran) ?? at ?? '' };
    });
  const older = done.filter(({ ran }) =>
    sources.some(({ changed }) => changed > ran)
  );
  const questions = sources
    .filter(({ changed }) => older.some(({ ran }) => changed > ran))
    .map(each => each.question);
  return older.length === 0
    ? null
    : { kind: 'tasks older', questions, tasks: older.map(({ name }) => name) };
}

function openDisputes(answer: IAnswer): IDispute[] {
  return readDisputes(answer.cell.getSource()).filter(each => !each.resolved);
}

export function hasOpenDispute(answer: IAnswer): boolean {
  return (
    openDisputes(answer).length > 0 ||
    Object.values(newsOfTasks(answer)).some(
      ({ disputes }) => disputes.length > 0
    )
  );
}

/** Leaves out memory addresses, which differ each time. */
export function resultHash(outputs: IOutput[]): string {
  const text = `${textOf(outputs)}\n${errorOf(outputs) ? 'failed' : ''}`;
  return hashOf(text.replace(/0x[0-9a-f]+/gi, ''));
}

export function newsOfTasks(answer: IAnswer): { [task: string]: ITaskNews } {
  const news: { [task: string]: ITaskNews } = {};
  const { disputes: here = {}, tasks: states = {} } = questionRun(answer);
  for (const [name, state] of Object.entries(states)) {
    const own = answer.tasks?.find(each => each.record.task!.name === name);
    if (state.state === 'done') {
      const { disputes = [], ...known }: ITaskNews = own
        ? newsOf(state, {
            outputs: own.code.flatMap(cell => cell.getOutputs()),
            ran: lastRun(own),
            disputes: openDisputes(own)
          })
        : (state.news ?? { disputes: [] });
      const about = Object.values(here)
        .filter(each => each.task === name && each.finding_at === state.at)
        .map(({ by, text }) => ({ by, text, resolved: false }));
      const settled = state.settled ?? [];
      news[name] = {
        ...known,
        disputes: [...disputes, ...about].filter(
          ({ text }) => !settled.includes(text)
        )
      };
    }
  }
  return news;
}

export interface ITaskWork {
  outputs: IOutput[];
  ran?: string;
  disputes: IDispute[];
}

export function newsOf(
  { at, revised = at, result }: ITaskState,
  { outputs, ran, disputes }: ITaskWork
): ITaskNews {
  const isLater = ran !== undefined && revised !== undefined && ran > revised;
  if (!isLater || !result || result === resultHash(outputs)) {
    return { disputes };
  }
  return { changed: errorOf(outputs) ? 'failed' : 'ran', ran, disputes };
}

/** Includes the answers that build on it through others. */
export function dependentsOf(answers: IAnswer[], id: string): IAnswer[] {
  const known = new Set([id]);
  let found = 0;
  while (found < known.size) {
    found = known.size;
    for (const answer of answers) {
      const links = answer.record.builds_on ?? [];
      if (links.some(link => !link.notebook && known.has(link.id))) {
        known.add(answer.id);
      }
    }
  }
  known.delete(id);
  return answers.filter(answer => known.has(answer.id));
}

export interface IOtherChoice {
  id: string;
  assumption: number;
  option: number;
}

/** A choice is the same when its options have the same words. */
export function otherChoices(
  answers: IAnswer[],
  { id, record }: IAnswer,
  assumption: number
): IOtherChoice[] {
  const choice = record.assumes[assumption];
  const words = (options: { text: string }[]): string =>
    options
      .map(option => option.text.toLowerCase())
      .sort()
      .join('\n');
  const wanted = choice.options[usedOption(choice)].text.toLowerCase();
  return answers.flatMap(other =>
    other.id === id
      ? []
      : other.record.assumes.flatMap((each, i) => {
          const option = each.options.findIndex(
            ({ text }) => text.toLowerCase() === wanted
          );
          return words(each.options) === words(choice.options) &&
            option !== usedOption(each) &&
            codeWithOption(other, i, option)
            ? [{ id: other.id, assumption: i, option }]
            : [];
        })
  );
}

/** When the cell finished that waits the longest for another run. */
function firstRun({ code }: IAnswer): string | undefined {
  return code.flatMap(cell => codeRun(cell)?.at ?? []).sort()[0];
}

/** When its last cell finished, or when one of its tasks changed. */
export function lastRun(answer: IAnswer): string | undefined {
  return latest([
    ...answer.code.map(cell => codeRun(cell)?.at),
    ...taskChanges(answer)
  ]);
}

/** Like `lastRun`, without the runs that gave the same result as before. */
function lastChange(answer: IAnswer): string | undefined {
  const isShown = (cell: ISharedCodeCell): boolean =>
    cell.getOutputs().length > 0;
  const shown =
    latest(answer.code.filter(isShown).map(cell => codeRun(cell)?.at)) ?? '';
  const changes = answer.code.map(cell => {
    const { at = '' } = codeRun(cell) ?? {};
    // Only a later output shows whether a cell without one gave other values.
    return isShown(cell) || at <= shown ? lastChangeOf(cell) : at;
  });
  return latest([...changes, ...taskChanges(answer)]);
}

function taskChanges(answer: IAnswer): (string | undefined)[] {
  const states = Object.values(questionRun(answer).tasks ?? {});
  const news = Object.values(newsOfTasks(answer));
  return [
    ...states.map(({ at, revised }) => revised ?? at),
    ...news.map(({ ran }) => ran)
  ];
}

function latest(times: (string | undefined)[]): string | undefined {
  return times
    .filter(at => at !== undefined && at !== '')
    .sort()
    .pop();
}

export function addDispute(
  notebook: ISharedNotebook,
  id: string,
  dispute: IDispute
): boolean {
  const cell = findAnswer(notebook, id)?.cell;
  if (!cell) {
    return false;
  }
  const text = oneLine(dispute.text);
  const known = readDisputes(cell.getSource());
  if (known.some(each => each.text === text && !each.resolved)) {
    throw new Error('Someone disputed this answer in the same words.');
  }
  const cleaned = { ...dispute, by: plainName(dispute.by), text };
  notebook.transact(() => {
    splice(cell, [spliceDispute(cell.getSource(), cleaned)]);
  });
  return true;
}

export function resolveDispute(
  notebook: ISharedNotebook,
  id: string,
  index: number,
  resolved: boolean
): void {
  const cell = findAnswer(notebook, id)?.cell;
  const change = cell && spliceResolved(cell.getSource(), index, resolved);
  if (cell && change) {
    notebook.transact(() => splice(cell, [change]));
  }
}
