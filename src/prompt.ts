import type { ISharedNotebook } from '@jupyter/ydoc';
import type { PartialJSONValue } from '@lumino/coreutils';
import { UUID } from '@lumino/coreutils';

import type { IFailure } from './answers';
import type { IAnswer } from './cells';
import {
  cellsOf,
  endOf,
  findAnswer,
  hashesOf,
  newId,
  questionRun,
  readAnswers,
  setPrompt,
  setRun
} from './cells';
import type { IShownMessage } from './chat';
import type { IPrompt, IQuestionRecord, IQuestionRun, ISent } from './format';
import {
  escapeText,
  METADATA_KEY,
  oneLine,
  questionMetadata,
  usedOption
} from './format';
import { readFindingsMark, writeWordsAnswer } from './text';

const MAX_LABEL_LENGTH = 60;

export function isPrompt(answer: IAnswer): boolean {
  return answer.record.prompt !== undefined;
}

export function sentTo(answer: IAnswer): ISent | undefined {
  return isPrompt(answer) ? questionRun(answer).sent : undefined;
}

export function insertPrompt(
  notebook: ISharedNotebook,
  index: number,
  prompt: IPrompt,
  text = ''
): string {
  const cell = UUID.uuid4();
  const waiting = { id: newId(), prompt };
  notebook.insertCell(index, {
    id: cell,
    cell_type: 'markdown',
    source: text,
    metadata: {
      [METADATA_KEY]: waiting as unknown as PartialJSONValue,
      ...questionMetadata({ cell_id: cell })
    }
  });
  return waiting.id;
}

/** Below the whole answer, when the cell belongs to one. */
export function placeBelow(notebook: ISharedNotebook, index: number): number {
  const above = readAnswers(notebook)
    .filter(each => each.index <= index)
    .pop();
  const task = above?.record.task;
  const answer = task ? findAnswer(notebook, task.question) : above;
  const last = answer ? lastCellOf(notebook, answer) : -1;
  return Math.min(Math.max(index, last) + 1, notebook.cells.length);
}

function lastCellOf(notebook: ISharedNotebook, answer: IAnswer): number {
  const own = new Set(cellsOf(answer).map(cell => cell.id));
  let last = answer.index;
  for (let i = answer.index + 1; i < notebook.cells.length; i++) {
    const cell = notebook.cells[i];
    if (
      own.has(cell.id) ||
      (cell.cell_type === 'markdown' &&
        readFindingsMark(cell.getSource()) === answer.id)
    ) {
      last = i;
    }
  }
  return last;
}

export function aboutLabel(
  notebook: ISharedNotebook,
  prompt: IPrompt
): string | null {
  const cell = notebook.cells.find(each => each.id === prompt.cell);
  const lines = cell?.getSource().split('\n') ?? [];
  const line = lines
    .map(each => each.trim())
    .find(each => each !== '')
    ?.replace(cell?.cell_type === 'markdown' ? /^#+ +/ : '', '');
  if (!line) {
    return null;
  }
  return line.length > MAX_LABEL_LENGTH
    ? `${line.slice(0, MAX_LABEL_LENGTH - 1)}…`
    : line;
}

export function askAboutAll(notebook: ISharedNotebook, id: string): void {
  const answer = findAnswer(notebook, id);
  if (answer) {
    setPrompt(answer.cell, { id, prompt: {} });
  }
}

/** An agent can forget the ID, so the words of the question count too. */
export function promptFor(
  notebook: ISharedNotebook,
  id: string | undefined,
  question: string
): IAnswer | undefined {
  const words = oneLine(question).toLowerCase();
  return readAnswers(notebook)
    .filter(isPrompt)
    .find(prompt =>
      id
        ? prompt.id === id
        : sentTo(prompt) && prompt.question.toLowerCase() === words
    );
}

/** Undo skips this, because the agent already has the question. */
export function markSent(
  notebook: ISharedNotebook,
  id: string,
  agent: string | undefined
): void {
  const answer = findAnswer(notebook, id);
  if (!answer) {
    return;
  }
  const { cell, question } = answer;
  const at = new Date().toISOString();
  notebook.transact(() => {
    cell.setSource(`### ${escapeText(oneLine(question))}`);
    setRun(answer, {
      cell_id: cell.id,
      sent: { at, ...(agent ? { agent } : {}) }
    });
  }, false);
}

export function changeSent(
  notebook: ISharedNotebook,
  id: string,
  change: (sent: ISent) => ISent
): void {
  const answer = findAnswer(notebook, id);
  const sent = answer && sentTo(answer);
  if (answer && sent) {
    const run = { ...questionRun(answer), sent: change(sent) };
    notebook.transact(() => setRun(answer, run), false);
  }
}

export function takeBack(notebook: ISharedNotebook, id: string): void {
  const answer = findAnswer(notebook, id);
  if (answer) {
    notebook.transact(() => {
      answer.cell.setSource(answer.question);
      setRun(answer, { cell_id: answer.cell.id });
    }, false);
  }
}

export function writeEnded(
  notebook: ISharedNotebook,
  id: string,
  { words, ending }: { words?: string; ending?: ISent['ended'] }
): void {
  const answer = findAnswer(notebook, id);
  const sent = answer && sentTo(answer);
  if (answer && sent) {
    const run: IQuestionRun = {
      ...questionRun(answer),
      ...(words ? { words } : {}),
      ...(ending ? { sent: { ...sent, ended: ending } } : {})
    };
    notebook.transact(() => setRun(answer, run), false);
  }
}

/** Keep what the agent wrote in the chat as the answer. */
export function keepWords(notebook: ISharedNotebook, id: string): void {
  const answer = findAnswer(notebook, id);
  const run = answer && questionRun(answer);
  if (!answer || !run?.words) {
    return;
  }
  const agent = run.sent?.agent;
  const record = { id, assumes: [], ...(agent ? { agent } : {}) };
  const text = writeWordsAnswer(answer.question, record, run.words);
  notebook.transact(() => {
    answer.cell.setSource(text);
    setPrompt(answer.cell, null);
    setRun(answer, { cell_id: answer.cell.id, written: hashesOf(text) });
  });
}

export function addWords(
  notebook: ISharedNotebook,
  {
    words,
    question,
    agent
  }: Pick<IShownMessage, 'words' | 'question' | 'agent'>
): string {
  const id = newId();
  const record: IQuestionRecord = {
    id,
    assumes: [],
    asked: 'in the chat',
    ...(agent ? { agent } : {})
  };
  const cell = UUID.uuid4();
  const text = writeWordsAnswer(oneLine(question), record, words);
  notebook.insertCell(endOf(notebook), {
    id: cell,
    cell_type: 'markdown',
    source: text,
    metadata: questionMetadata({ cell_id: cell, written: hashesOf(text) })
  });
  return id;
}

/** How each request about an answer names it for an agent. */
function nameForAgent(path: string, { id, question, record }: IAnswer): string {
  // The page shows only the heading, and the comment can have another name.
  const task = record.task?.name === question ? `, task="${id}"` : '';
  return record.task
    ? `the answer for "${question}" (notebook="${path}"${task})`
    : `the answer to "${question}" (notebook="${path}", replaces="${id}")`;
}

export function assumeRequest(
  path: string,
  answer: IAnswer,
  assumption: number,
  words: string
): string {
  const { options } = answer.record.assumes[assumption];
  const used = options[usedOption(answer.record.assumes[assumption])].text;
  return (
    `Change ${nameForAgent(path, answer)}. Instead of "${used}", assume: "${oneLine(words)}". ` +
    'Keep the old assumption in other_options if its code still works. ' +
    'If another question has to be answered first, answer it, and name it in builds_on.'
  );
}

export function changedQuestion(
  path: string,
  answer: IAnswer,
  question: string
): string {
  return `${question}\n\n*This replaces ${nameForAgent(path, answer)}.*`;
}

/** The agent reports each fault with a tool, so that its tile shows it. */
export function doubleCheckRequest(
  path: string,
  { id, question }: IAnswer,
  count: number
): string {
  const findings = count === 1 ? 'the finding' : `the ${count} findings`;
  return (
    `Double-check ${findings} of "${question}" against the output of their code (notebook="${path}").\n\n` +
    `Call \`read_answers(notebook="${path}", findings_of="${id}")\`, and go on until no finding is left. Do not run code and do not start agents. ` +
    `Report a finding with \`dispute_answer(notebook="${path}", answer_id=<its task_id>)\` only when its output shows something else than the finding says, with the numbers of both. ` +
    'A rounded number is right. A detail that is not in the output is not wrong, because the agent can have it from a chart or from an earlier step.'
  );
}

export function correctRequest(
  path: string,
  answer: IAnswer,
  disputes: { by: string; text: string }[]
): string {
  const [first, ...others] = disputes;
  return others.length === 0
    ? `${first.by} disputes ${nameForAgent(path, answer)}: "${first.text}" ` +
        'Check it with the data. If it is right, correct the answer. If not, give the reason in the chat.'
    : `There are ${disputes.length} disputes about ${nameForAgent(path, answer)}:\n\n` +
        disputes.map(({ by, text }) => `- ${by}: "${text}"\n`).join('') +
        '\nCheck each one with the data. If one is right, correct the answer. If not, give the reason in the chat.';
}

export function failedRequest(
  path: string,
  answer: IAnswer,
  { code, error }: IFailure
): string {
  return (
    `The code of ${nameForAgent(path, answer)} failed. Correct it, and replace the whole answer.\n\n` +
    `The code that failed:\n\n${fenced(code)}\n\nThe error:\n\n${fenced(error)}`
  );
}

/** A code block. The fence has to be longer than any fence in the code. */
function fenced(text: string): string {
  const inside = (text.match(/`{3,}/g) ?? []).map(each => each.length);
  const fence = '`'.repeat(Math.max(2, ...inside) + 1);
  return `${fence}\n${text}\n${fence}`;
}

export function withChanges(text: string, changes: string[]): string {
  return changes.length === 0
    ? text
    : `${text}\n\n*Since your last message, the person changed: ${changes.join(' ')}*`;
}

export function messageOf(
  notebook: ISharedNotebook,
  path: string,
  answer: IAnswer
): string {
  const { id, question, record } = answer;
  const label = aboutLabel(notebook, record.prompt ?? {});
  const about = label
    ? `, about the cell ${record.prompt!.cell} that starts with \`${label.replace(/`/g, "'")}\``
    : '';
  return (
    `${question}\n\n` +
    `*From ${path}${about}. An answer with code goes there: notebook="${path}", replaces="${id}".*`
  );
}
