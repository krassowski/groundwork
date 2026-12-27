/**
 * The text of the Markdown cell of an answer. HTML comments beside the text
 * hold what JupyterLab needs, such as `<!-- or: ... -->` with the words and the
 * code of another option. Markdown renderers hide comments, and the comments stay
 * when a person edits or moves the lines.
 */

import type {
  Asked,
  IAnswerLink,
  IAssumption,
  IDispute,
  IEdit,
  IQuestionRecord,
  ISplit,
  IOption
} from './format';
import {
  commentsIn,
  escapeText,
  hasCode,
  oneLine,
  taskId,
  parseTaskId,
  plainName,
  shownText,
  usedOption
} from './format';

export interface IAssumptionLine {
  /** The index among all list items of the cell. */
  item: number;
  /** The text in the parentheses after the assumption. */
  fact: string;
  against: boolean;
  /** Whether the person keeps the assumption although the data disagree. */
  kept: boolean;
  unchecked: boolean;
  /** The words of the first option, when the page shows them. */
  changedFrom: string | null;
  start: number;
  wordsEnd: number;
  /** The end of the fact in parentheses, or of the words without a fact. */
  factEnd: number;
  /** The end of the visible line, before the comments. */
  lineEnd: number;
  /** The first option can have no comment. */
  heads: (IRange | null)[];
}

interface IRange {
  start: number;
  end: number;
}

export interface ISplice extends IRange {
  text: string;
}

interface IComment extends IRange {
  kind: string;
  /** The rest of its first line. */
  words: string;
  /** Where its first line ends. */
  headEnd: number;
  body: string | null;
}

const HEADING = /^#{1,6} +(.*)$/m;
const HEADINGS = new RegExp(HEADING.source, 'gm');
const ASSUMES = /^\*\*Assumes:\*\*$/m;
const LIST_ITEM = /^[-*+] +/;
const INDENT = '  ';

const ANSWER =
  /<!-- *answer +([\w-]+)(?: +by +(.+?))?(?:, asked (in the chat|outside JupyterLab))? *-->/;
const TASK = /<!-- *task +(.+) +of +([\w-]+)(?: +by +(.+?))? *-->/;
const FINDINGS = /<!-- *findings of +([\w-]+) *-->/;
const LINK = /\[((?:\\.|[^\]\\])*)\]\(([^)]*)\)<!-- *from +([\w-]+) *-->/g;
/** The comments with a body, or with words after a colon. */
const COMMENT =
  /<!-- *(or(?=:)|was(?=:)|now(?=[ \t]*\n)|evidence(?=:|[ \t]*\n)|holds when(?=:)|tasks in|tasks below, table|instructions(?=[ \t]*\n)|setup(?=[ \t]*\n)):?[ \t]*([^\n]*?)[ \t]*(?:\n([^]*?))?-->/g;
/** A quote with a comment at its end. */
const DISPUTE =
  /^> (?:Disputed|Resolved, was disputed) by (.+?): (.*) <!-- *dispute (open|resolved) *-->$/gm;
const FACT =
  /^ *<!-- *fact( against| unchecked)?(, kept)? *-->(?: \(((?:(?!<!--).)*)\))?/;
const DISAGREE = 'the data disagree';
const UNCHECKED = 'could not be checked';
/** The words that the result of a check puts before a fact. */
const VERDICT = new RegExp(`^(?:${DISAGREE}|${UNCHECKED})(?:: )?`);
const CHANGED = ' *Changed from: ';
const CHANGED_WORDS = / \*Changed from: (.*)\*$/;
/** The names that `Coordinator` gives, so that a path cannot leave the folder. */
const FOLDER = /^[\p{L}\p{N}_-]+$/u;

/** Code can have the characters that end a comment. */
function hide(text: string): string {
  return text.replace(/-->/g, '--&gt;');
}

function unhide(text: string): string {
  return text.replace(/--&gt;/g, '-->');
}

/** The body is indented, so that none of its lines is a heading. */
function writeComment(head: string, body?: string, indent = ''): string {
  if (body === undefined) {
    return `${indent}<!-- ${hide(head)} -->`;
  }
  const lines = hide(body)
    .split('\n')
    .map(line => (line ? INDENT + line : line));
  return [`${indent}<!-- ${hide(head)}`, ...lines, `${indent}-->`].join('\n');
}

function readComments(text: string, offset = 0): IComment[] {
  return [...text.matchAll(COMMENT)].map(match => {
    const [all, kind, words, body] = match;
    const start = offset + match.index!;
    const lineBreak = all.indexOf('\n');
    return {
      kind,
      words: unhide(words),
      start,
      end: start + all.length,
      headEnd: start + (lineBreak === -1 ? all.length : lineBreak),
      body: body === undefined ? null : readBody(body)
    };
  });
}

function readBody(body: string): string {
  const lines = body.split('\n');
  // The last line is only the indentation before the end of the comment.
  if (lines[lines.length - 1].trim() === '') {
    lines.pop();
  }
  return unhide(lines.map(line => line.replace(/^ {1,2}/, '')).join('\n'));
}

/** As a diff: `- ` before old code and `+ ` before new code. */
function writeDiff(edits: IEdit[]): string {
  const marked = (code: string, mark: string): string =>
    code
      .split('\n')
      .map(line => `${mark} ${line}`)
      .join('\n');
  return edits
    .map(({ find, replace }) => `${marked(find, '-')}\n${marked(replace, '+')}`)
    .join('\n');
}

function readDiff(diff: string): IEdit[] {
  const edits: { find: string[]; replace: string[] }[] = [];
  let last = '';
  for (const line of diff.split('\n')) {
    const mark = line[0];
    if (mark !== '-' && mark !== '+') {
      continue;
    }
    if (edits.length === 0 || (mark === '-' && last === '+')) {
      edits.push({ find: [], replace: [] });
    }
    const code = line.slice(line[1] === ' ' ? 2 : 1);
    edits[edits.length - 1][mark === '-' ? 'find' : 'replace'].push(code);
    last = mark;
  }
  return edits.map(({ find, replace }) => ({
    find: find.join('\n'),
    replace: replace.join('\n')
  }));
}

/** The matches that the page shows. The end of a match can have a comment. */
function shownMatches(source: string, pattern: RegExp): RegExpMatchArray[] {
  const comments = commentsIn(source);
  return [...source.matchAll(pattern)].filter(
    ({ index }) =>
      !comments.some(({ start, end }) => start < index! && index! < end)
  );
}

/** Null for a text without a heading. */
export function readQuestion(source: string): string | null {
  const [heading] = shownMatches(source, HEADINGS);
  return (heading && shownText(heading[1]).trim()) || null;
}

/** JupyterLab does not decode the address of a heading. */
export function headingAddress(question: string): string {
  const id = question.replace(/[`*]/g, '').replace(/ /g, '-');
  return `#${id.replace(/[()<>"%]/g, percentCode)}`;
}

function percentCode(character: string): string {
  return `%${character.charCodeAt(0).toString(16).toUpperCase()}`;
}

function writeLink(link: IAnswerLink): string {
  const path = (link.notebook ?? '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  const question = oneLine(link.question);
  const label = escapeText(question).replace(/(?<!\\)[[\]]/g, '\\$&');
  const address = path + headingAddress(question);
  return `[${label}](${address})<!-- from ${link.id} -->`;
}

function readLinks(source: string): IAnswerLink[] {
  return shownMatches(source, LINK).map(([, label, address, id]) => {
    const path = address.split('#')[0];
    const notebook = path.split('/').map(decodeURIComponent).join('/');
    const question = shownText(label);
    return { id, question, ...(notebook ? { notebook } : {}) };
  });
}

function writeHeader({ id, agent, asked, task }: IQuestionRecord): string {
  const by = agent ? ` by ${plainName(agent)}` : '';
  return writeComment(
    task
      ? `task ${task.name} of ${task.question}${by}`
      : `answer ${id}${by}${asked ? `, asked ${asked}` : ''}`
  );
}

function writeOption(kind: 'or' | 'now', option: IOption): string {
  const head = kind === 'or' ? `or: ${option.text}` : 'now';
  const diff = option.edits?.length ? writeDiff(option.edits) : undefined;
  return [writeComment(head, diff, INDENT), ...writeCheck(option.holds)].join(
    '\n'
  );
}

/** A check belongs to the option or the evidence in the comment before it. */
function writeCheck(holds: string | undefined): string[] {
  return holds ? [writeComment(`holds when: ${holds}`, undefined, INDENT)] : [];
}

function writeAssumption({ options, evidence }: IAssumption): string {
  const [first, ...others] = options;
  return [
    `- ${escapeText(first.text)}`,
    ...others.map(option => writeOption('or', option)),
    ...(evidence
      ? [
          writeComment(
            evidence.words ? `evidence: ${evidence.words}` : 'evidence',
            evidence.code,
            INDENT
          )
        ]
      : []),
    ...writeCheck(evidence?.holds)
  ].join('\n');
}

function writeSplitComments(split: ISplit): string[] {
  const { folder, tasks, instructions, setup, where } = split;
  const place = where === 'cells' ? 'tasks below, table' : 'tasks in';
  return [
    writeComment(`${place} ${folder}`, tasks.join('\n')),
    writeComment('instructions', instructions),
    ...(setup ? [writeComment('setup', setup)] : [])
  ];
}

export function writeQuestion(
  question: string,
  record: IQuestionRecord
): string {
  // In the table of contents, the tasks are below their question.
  const level = record.task ? '####' : '###';
  const paragraphs = [`${level} ${escapeText(question)}`, writeHeader(record)];
  if (record.assumes.length > 0) {
    paragraphs.push('**Assumes:**');
    paragraphs.push(record.assumes.map(writeAssumption).join('\n'));
  }
  if (record.builds_on?.length) {
    paragraphs.push(`Builds on: ${record.builds_on.map(writeLink).join(', ')}`);
  }
  if (record.split) {
    paragraphs.push(...writeSplitComments(record.split));
  }
  return paragraphs.join('\n\n');
}

export function writeWordsAnswer(
  question: string,
  record: IQuestionRecord,
  words: string
): string {
  return `${writeQuestion(question, record)}\n\n${words}`;
}

/** The text lists assumptions, or has only the question. */
export function canHaveCode(source: string): boolean {
  const record = readRecord(source);
  if (!record || record.split) {
    return false;
  }
  const items = readItems(source).map(({ start, end }) =>
    source.slice(start, end)
  );
  if (items.some(item => item.includes('<!--')) || ASSUMES.test(source)) {
    return true;
  }
  // An agent can answer in words with only a list.
  return (
    paragraphsOf(source).length === 0 && !(items.length > 0 && record.agent)
  );
}

export function wordsOf(source: string): string {
  return source
    .replace(HEADING, '')
    .replace(DISPUTE, '')
    .replace(/^>$/gm, '')
    .replace(/<!--[^]*?-->/g, '')
    .trim();
}

/** Without the question, its assumptions, its links and its disputes. */
export function paragraphsOf(source: string): string[] {
  const own = readItems(source).reduceRight(
    (text, { start, end }) =>
      text.slice(0, text.lastIndexOf('\n', start) + 1) + text.slice(end),
    source
  );
  return own
    .replace(HEADING, '')
    .replace(ASSUMES, '')
    .replace(/^Builds on: .*<!-- *from .*$/m, '')
    .replace(DISPUTE, '')
    .replace(/^>$/gm, '')
    .replace(/<!--[^]*?-->/g, '')
    .split(/\n\s*\n/)
    .map(paragraph => paragraph.trim())
    .filter(paragraph => paragraph !== '');
}

/** Each assumption in the words of its first option, and each paragraph. */
export function piecesOf(source: string): string[] {
  const items = readItems(source).map(({ start, end }, i) => {
    const [, ...more] = source
      .slice(start, end)
      .replace(/ *<!--[^]*?-->/g, '')
      .split('\n')
      .filter(line => line.trim() !== '');
    const [first] = readAssumptions(source)[i].assumption.options;
    return [`- ${escapeText(first.text)}`, ...more].join('\n');
  });
  return [...items, ...paragraphsOf(source)];
}

/** Each list item with the indented lines below it. */
function readItems(source: string): (IRange & { line: string })[] {
  const items: (IRange & { line: string })[] = [];
  let inComment = false;
  let isOpen = false;
  let position = 0;
  for (const line of source.split('\n')) {
    const end = position + line.length;
    const mark = inComment ? null : LIST_ITEM.exec(line);
    if (mark) {
      const start = position + mark[0].length;
      items.push({ start, end, line: line.slice(mark[0].length) });
      isOpen = true;
    } else if (isOpen && (inComment || /^[ \t]/.test(line))) {
      items[items.length - 1].end = end;
    } else if (line !== '') {
      isOpen = false;
    }
    const opened = line.lastIndexOf('<!--');
    const closed = line.lastIndexOf('-->');
    inComment = opened > closed || (inComment && closed === -1);
    position = end + 1;
  }
  return items;
}

/** Each item of a list in the text is an assumption. */
export function readAssumptions(
  source: string
): { assumption: IAssumption; line: IAssumptionLine }[] {
  return readItems(source).map(({ start, end, line: first }, item) => {
    const comments = readComments(source.slice(start, end), start);
    const wordsLength = firstOf(first, [' <!--', '<!--', CHANGED]);
    const words = shownText(first.slice(0, wordsLength)).trim();
    const fact = FACT.exec(first.slice(wordsLength).split(CHANGED)[0]);
    const wordsEnd = start + first.slice(0, wordsLength).trimEnd().length;
    const factEnd = fact ? start + wordsLength + fact[0].length : wordsEnd;

    const was = comments.find(({ kind }) => kind === 'was');
    const others = comments.filter(
      ({ kind }) => kind === 'or' || kind === 'now'
    );
    const used = others.findIndex(({ kind }) => kind === 'now') + 1;
    const checkAfter = (comment: IComment | undefined): string | undefined => {
      const next = comments[comments.indexOf(comment!) + 1];
      return comment && next?.kind === 'holds when' ? next.words : undefined;
    };
    const options: IOption[] = [
      { text: used ? (was?.words ?? words) : words },
      ...others.map((comment): IOption => {
        const { kind, words: other, body } = comment;
        const edits = body ? readDiff(body) : [];
        const holds = checkAfter(comment);
        return {
          text: kind === 'now' ? words : other,
          ...(edits.length ? { edits } : {}),
          ...(holds ? { holds } : {})
        };
      })
    ];
    const evidence = comments.find(({ kind }) => kind === 'evidence');
    const holds = checkAfter(evidence);
    const [, verdict, kept, shown = ''] = fact ?? [];
    const [, changedFrom] = CHANGED_WORDS.exec(first.trimEnd()) ?? [];
    return {
      assumption: {
        options,
        ...(used ? { used } : {}),
        ...(evidence?.body
          ? {
              evidence: {
                code: evidence.body,
                ...(evidence.words ? { words: evidence.words } : {}),
                ...(holds ? { holds } : {})
              }
            }
          : {})
      },
      line: {
        item,
        fact: shownText(verdict ? shown.replace(VERDICT, '') : shown),
        against: verdict === ' against',
        unchecked: verdict === ' unchecked',
        kept: kept !== undefined,
        changedFrom: changedFrom ? shownText(changedFrom) : null,
        start,
        wordsEnd,
        factEnd,
        lineEnd: start + first.length,
        heads: [was, ...others].map(each =>
          each ? { start: each.start, end: each.headEnd } : null
        )
      }
    };
  });
}

/** The position of the first mark, or the length of the text. */
function firstOf(text: string, marks: string[]): number {
  const places = marks.map(mark => text.indexOf(mark)).filter(i => i !== -1);
  return Math.min(text.length, ...places);
}

function readSplit(comments: IComment[]): ISplit | undefined {
  const tasks = comments.find(({ kind }) => kind.startsWith('tasks '));
  const instructions = comments.find(({ kind }) => kind === 'instructions');
  const setup = comments.find(({ kind }) => kind === 'setup');
  if (!tasks?.body || !FOLDER.test(tasks.words)) {
    return undefined;
  }
  return {
    folder: tasks.words,
    where: tasks.kind === 'tasks in' ? 'notebooks' : 'cells',
    tasks: tasks.body
      .split('\n')
      .map(plainName)
      .filter(name => name !== ''),
    instructions: instructions?.body ?? '',
    ...(setup?.body ? { setup: setup.body } : {})
  };
}

export function readRecord(source: string): IQuestionRecord | null {
  const [, name, question, writer] = TASK.exec(source) ?? [];
  const task = name ? { question, name: unhide(name) } : null;
  const [, id, agent, asked] = task
    ? ['', taskId(task), writer]
    : (ANSWER.exec(source) ?? []);
  if (!id) {
    return null;
  }
  const links = readLinks(source);
  const split = readSplit(readComments(source));
  return {
    id,
    ...(agent ? { agent: unhide(agent) } : {}),
    ...(asked ? { asked: asked as Asked } : {}),
    assumes: readAssumptions(source).map(({ assumption }) => assumption),
    ...(links.length ? { builds_on: links } : {}),
    ...(split ? { split } : {}),
    ...(task ? { task } : {})
  };
}

function writeDispute({ by, text, resolved }: IDispute): string {
  const words = resolved ? 'Resolved, was disputed' : 'Disputed';
  const state = resolved ? 'resolved' : 'open';
  return `> ${words} by ${escapeText(by)}: ${escapeText(text)} <!-- dispute ${state} -->`;
}

export function readDisputes(source: string): IDispute[] {
  return shownMatches(source, DISPUTE).map(([, by, text, state]) => ({
    by: shownText(by).trim(),
    text: shownText(text).trim(),
    resolved: state === 'resolved'
  }));
}

export function spliceDispute(source: string, dispute: IDispute): ISplice {
  const end = source.trimEnd().length;
  const last = source.slice(0, end).split('\n').pop()!;
  // Two quotes without a line between them would become one paragraph.
  const gap = last.startsWith('> ') ? '\n>\n' : '\n\n';
  return { start: end, end: source.length, text: gap + writeDispute(dispute) };
}

export function spliceResolved(
  source: string,
  index: number,
  resolved: boolean
): ISplice | null {
  const match = shownMatches(source, DISPUTE)[index];
  if (!match) {
    return null;
  }
  const dispute = { ...readDisputes(source)[index], resolved };
  const start = match.index!;
  return { start, end: start + match[0].length, text: writeDispute(dispute) };
}

/** A task can get the ID of an ordinary answer. */
export function spliceId(source: string, id: string): ISplice {
  const task = TASK.exec(source);
  if (task) {
    const { index: start } = task;
    const place = parseTaskId(id);
    const head = place
      ? `task ${place.name} of ${place.question}`
      : `answer ${id}`;
    const by = task[3] ? ` by ${unhide(task[3])}` : '';
    const text = writeComment(head + by);
    return { start, end: start + task[0].length, text };
  }
  const match = ANSWER.exec(source)!;
  const start = match.index + match[0].indexOf(match[1]);
  return { start, end: start + match[1].length, text: id };
}

export function writeFindingsMark(id: string): string {
  return writeComment(`findings of ${id}`);
}

export function readFindingsMark(source: string): string | undefined {
  return FINDINGS.exec(source)?.[1];
}

export interface IFact {
  text: string;
  against?: boolean;
  kept?: boolean;
  unchecked?: boolean;
}

export function spliceFact(
  line: IAssumptionLine,
  { text: fact, against, kept, unchecked }: IFact
): ISplice {
  const verdict = against ? [DISAGREE] : unchecked ? [UNCHECKED] : [];
  const shown = [...verdict, ...(fact ? [fact] : [])];
  const state = against ? ' against' : unchecked ? ' unchecked' : '';
  const mark = `fact${state}${kept ? ', kept' : ''}`;
  const text = shown.length
    ? ` <!-- ${mark} --> (${escapeText(shown.join(': '))})`
    : '';
  return { start: line.wordsEnd, end: line.factEnd, text };
}

/** The fact stays, but its verdict is only known for the earlier option. */
export function spliceOption(
  source: string,
  assumption: IAssumption,
  line: IAssumptionLine,
  option: number
): ISplice[] {
  const before = usedOption(assumption);
  if (option === before) {
    return [];
  }
  const { options } = assumption;
  const [was, ...others] = line.heads;
  const changed = `${CHANGED}${escapeText(options[0].text)}*`;
  const comment = `\n${writeComment(`was: ${options[0].text}`, undefined, INDENT)}`;
  const tail = option === 0 ? '' : was ? changed : changed + comment;
  const splices: ISplice[] = [
    {
      start: line.start,
      end: line.wordsEnd,
      text: escapeText(options[option].text)
    },
    ...(line.against || line.unchecked
      ? [spliceFact(line, { text: line.fact })]
      : []),
    { start: line.factEnd, end: line.lineEnd, text: tail }
  ];
  const head = (index: number, text: string): void => {
    const { start, end } = others[index - 1]!;
    const hasBody = hasCode(assumption, index);
    splices.push({
      start,
      end,
      text: `<!-- ${hide(text)}${hasBody ? '' : ' -->'}`
    });
  };
  if (before > 0) {
    head(before, `or: ${options[before].text}`);
  }
  if (option > 0) {
    head(option, 'now');
  }
  if (option === 0 && was) {
    // The comment is on its own line.
    const start = source.lastIndexOf('\n', was.start);
    splices.push({ start, end: was.end, text: '' });
  }
  return splices.sort((a, b) => b.start - a.start);
}
