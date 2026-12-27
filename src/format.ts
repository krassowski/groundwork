/** The data of an answer. `text.ts` writes and reads them as Markdown. */

import type { IOutput } from '@jupyterlab/nbformat';
import type { PartialJSONObject } from '@lumino/coreutils';

/** Cell metadata for what has no place in the text of a question. */
export const METADATA_KEY = 'groundwork';

/** The cell metadata that changes each time code runs. Undo skips it. */
export const RUN_KEY = 'groundwork:run';

/** Facts of a question with a key for each name, such as `groundwork:task:Oslo`. */
const DISPUTE_KEY = 'groundwork:dispute:';
const EVIDENCE_KEY = 'groundwork:evidence:';
const MESSAGE_KEY = 'groundwork:message:';
const TASK_KEY = 'groundwork:task:';

export interface IEdit {
  find: string;
  replace: string;
}

export interface IOption {
  text: string;
  /** The changes to the code of the first option. */
  edits?: IEdit[];
  /** Runs after the evidence, and is false when the data disagree. */
  holds?: string;
}

/** Code whose output can show that an assumption is wrong. */
export interface IEvidence {
  code: string;
  /** What a number in the output counts, such as "rows are below 1". */
  words?: string;
  /** Like `holds` of an option, for the first option. */
  holds?: string;
}

export interface IAssumption {
  /** The option that the agent chose comes first. */
  options: IOption[];
  /** The index of the option in use. By default, the first one. */
  used?: number;
  evidence?: IEvidence;
}

/** Where the person asked, when it was not in the notebook. */
export type Asked = 'in the chat' | 'outside JupyterLab';

export interface IAnswerLink {
  id: string;
  question: string;
  /** Only set when the answer is in another notebook. */
  notebook?: string;
}

export interface IQuestionRecord {
  id: string;
  agent?: string;
  asked?: Asked;
  assumes: IAssumption[];
  builds_on?: IAnswerLink[];
  split?: ISplit;
  /** Set when this is the answer of a task. */
  task?: ITaskKey;
  prompt?: IPrompt;
}

export interface IPrompt {
  /** By default, the question is about the whole notebook. */
  cell?: string;
}

export interface ITaskKey {
  question: string;
  name: string;
}

/** The IDs of answers and of cells go to agents, so none can be a sentence. */
export function isId(id: unknown): id is string {
  return typeof id === 'string' && /^[\w-]{1,64}$/.test(id);
}

/** Only the IDs of tasks have a slash. */
export function taskId({ question, name }: ITaskKey): string {
  return `${question}/${name}`;
}

/** Null for the ID of an ordinary answer. */
export function parseTaskId(id: string): ITaskKey | null {
  const end = id.indexOf('/');
  return end === -1
    ? null
    : { question: id.slice(0, end), name: id.slice(end + 1) };
}

export interface IActivity {
  what: 'started' | 'wrote' | 'tried' | 'told' | 'finished';
  at: number;
}

export interface ISent {
  agent?: string;
  at: string;
  /** How the person ended the work, or `closed` when no page was open for it. */
  ended?: 'stopped' | 'rejected' | 'closed';
}

/** Parses `data/visits.ipynb#a1b2`. A name can have a `#` too. */
export function parseAnswerKey(key: string): {
  path: string | null;
  id: string;
} {
  const [, path, id] = /^(.+\.ipynb)#(.+)$/.exec(key) ?? [];
  return path ? { path, id } : { path: null, id: key };
}

export function answerKey(path: string, id: string): string {
  return `${path}#${id}`;
}

export type TasksWhere = 'cells' | 'notebooks';

export interface ISplit {
  instructions: string;
  tasks: string[];
  /** The folder of the notebooks, or the name of the table with findings. */
  folder: string;
  where: TasksWhere;
  /** The first code of each task. `{task}` stands for its name. */
  setup?: string;
}

export interface ITaskState {
  state: 'waiting' | 'working' | 'done';
  finding?: string;
  /** Whether the agent wants a person to look at the finding. */
  look?: boolean;
  /** What the agent assumed differently from what the question says. */
  assumed_differently?: string;
  agent?: string;
  started?: string;
  /** When the agent gave its finding. */
  at?: string;
  /** When the person last changed the finding. */
  revised?: string;
  /** When the last message was written that the agent has read. */
  read_until?: string;
  /** The finding before the person corrected it or asked for it again. */
  before?: string;
  /** The state before the person asked for the task again. */
  last?: ITaskState;
  decision?: 'corrected' | 'agreed';
  result?: string;
  /** When the code in the notebook of the task last ended. */
  ran?: string;
  /** What changed in the notebook of the task since the finding. */
  news?: ITaskNews;
  /** The texts of the disputes that were open when the person decided. */
  settled?: string[];
}

export interface ITaskNews {
  /** `ran` means that the code gave a different result. */
  changed?: 'ran' | 'failed';
  /** When the code ended that changed the result. */
  ran?: string;
  /** Only the open ones. */
  disputes: IDispute[];
}

export interface IDispute {
  by: string;
  text: string;
  resolved: boolean;
}

/** A dispute about the finding of a task that has its own notebook. */
export interface IFindingDispute {
  task: string;
  by: string;
  text: string;
  /** When the agent gave this finding. A later one has no dispute yet. */
  finding_at?: string;
}

/** The work of one agent that compares the findings with their output. */
export interface IDoubleCheck {
  /** By the names of the tasks, when each finding was given. */
  read: { [task: string]: string };
  /** The tasks whose findings the agent disputed. */
  disputed: string[];
  /** The name of the agent, once it has finished. */
  by?: string;
}

export interface IMessage {
  /** Not set for a message of the person. */
  task?: string;
  text: string;
  at: string;
}

export interface ITasksOption {
  choice?: string;
  text: string;
  tasks: string[];
}

export interface IAnswerRecord {
  answer_to: string;
  /** The hash of the code as the agent wrote it, with the options in use. */
  written?: string;
}

/** What a question has in its metadata. The README describes the keys. */
export interface IQuestionRun {
  /** The ID of this cell. A copy of the cell has another ID. */
  cell_id?: string;
  /** The hashes of the pieces of the text as the agent wrote it. */
  written?: string[];
  /** The outputs of the evidence, by the hash of its code. */
  evidence?: { [code: string]: IOutput[] };
  /** The hashes of the evidence that needs a variable of the answer. */
  late_evidence?: string[];
  /** The `StopReason` of code that did not run to its end. */
  code_stopped?: string;
  /** The ID of the cell whose error stopped the code. */
  failed_cell?: string;
  /** By the names of the tasks. A task that no agent has taken is missing. */
  tasks?: { [task: string]: ITaskState };
  /** By their IDs. */
  messages?: { [id: string]: IMessage };
  /** By their IDs. */
  disputes?: { [id: string]: IFindingDispute };
  double_check?: IDoubleCheck;
  /** What the agents of the tasks chose differently. */
  differences?: ITasksOption[];
  /** How many tasks agents can take. By default, all of them. */
  task_limit?: number;
  tasks_stopped?: true;
  /** What the person adds for the agents that start later. */
  note?: string;
  /** The assumptions to choose. The code waits even when the list is empty. */
  undecided?: string[];
  /** The IDs of the questions of Whybook's reviewer. */
  dismissed_questions?: string[];
  sent?: ISent;
  /** What the agent answered in the chat. */
  words?: string;
}

/** The last run of a code cell that has ended. */
export interface ICodeRun {
  /** The hash of the code that gave the outputs. */
  code: string;
  at: string;
  /** The hash of the outputs. */
  result?: string;
  /** When this code first gave these outputs, if it was in an earlier run. */
  since?: string;
}

/** Code that a page sent to the kernel, until a page notes its end. */
export interface ISentCode {
  code: string;
  at: string;
  /** Set when the end of the page does not end the run. */
  on_server?: true;
}

/** What a code cell has under `RUN_KEY`. */
export type CodeRunRecord = Partial<ICodeRun> & { sent?: ISentCode };

/**
 * Each fact has its own key, because a shared notebook keeps only one of two
 * values that are written to a key at the same moment.
 */
export function questionMetadata(run: IQuestionRun): PartialJSONObject {
  const { disputes, evidence, messages, tasks, ...facts } = run;
  const keyed = (prefix: string, values = {}): [string, unknown][] =>
    Object.entries(values).map(([name, value]) => [prefix + name, value]);
  const entries = [
    ...keyed(`${METADATA_KEY}:`, facts),
    ...keyed(DISPUTE_KEY, disputes),
    ...keyed(EVIDENCE_KEY, evidence),
    ...keyed(MESSAGE_KEY, messages),
    ...keyed(TASK_KEY, tasks)
  ];
  // A shared notebook saves a value that is not set as null.
  return JSON.parse(JSON.stringify(Object.fromEntries(entries)));
}

export function readQuestionRun(metadata: PartialJSONObject): IQuestionRun {
  const entries = Object.entries(metadata);
  const facts = entries.flatMap(([key, value]) => {
    const [, name] = /^groundwork:([^:]+)$/.exec(key) ?? [];
    return name ? [[name, value]] : [];
  });
  // A person can edit the file, so an entry can be anything.
  const named = (prefix: string): object =>
    Object.fromEntries(
      entries
        .filter(([key, value]) => key.startsWith(prefix) && isObject(value))
        .map(([key, value]) => [key.slice(prefix.length), value])
    );
  return {
    ...Object.fromEntries(facts),
    disputes: named(DISPUTE_KEY),
    evidence: named(EVIDENCE_KEY),
    messages: named(MESSAGE_KEY),
    tasks: named(TASK_KEY)
  };
}

function isObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null;
}

export function hashOf(code: string): string {
  let hash = 5381;
  for (let i = 0; i < code.length; i++) {
    hash = ((hash * 33) ^ code.charCodeAt(i)) >>> 0;
  }
  return `${code.length}-${hash.toString(36)}`;
}

/** A line break would end a heading or a list item. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const INVISIBLE = /(?:[^\P{C}\n\t]|\p{DI})+/gu;
/** Emoji and some languages need one of these between two letters. */
const JOINER = /^(?:\u200c|(?:\ufe0e|\ufe0f)?\u200d|\ufe0e|\ufe0f)$/;

/** Text for an agent, which reads characters that a page does not show. */
function visible(text: string): string {
  return text.replace(INVISIBLE, found => (JOINER.test(found) ? found : ''));
}

/** A name can come from a file or from an agent, so no part of it is markup. */
export function plainName(name: string): string {
  return visible(oneLine(name.replace(/\p{Cc}/gu, ' ')))
    .replace(/<!--/g, '<! --')
    .replace(/-->/g, '-- >');
}

const LINE_BREAKS = /[\r\n\v\f\x85\p{Zl}\p{Zp}]+/gu;

/** Code between backticks stays code. The text has no comments of its own. */
export function escapeText(text: string): string {
  return text
    .replace(LINE_BREAKS, ' ')
    .replace(/<!--/g, '<! --')
    .split(/(`[^`]+`)/)
    .map((piece, i) => (i % 2 === 1 ? piece : escapePiece(piece)))
    .join('');
}

function escapePiece(text: string): string {
  return (
    text
      .replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\')
      .replace(/\*(?=\S)|(?<=\S)\*/g, '\\*')
      .replace(/(?<!\w)_|_(?!\w)/g, '\\_')
      .replace(/<(?=[a-z/!?])/gi, '\\<')
      .replace(/\[(?=[^\]]*\]\()/g, '\\[')
      // JupyterLab reads $...$ as a formula, and "\$" too.
      .replace(/\$/g, '\\\\$')
  );
}

const CODE_SPAN = /(?<!`)(`+)(?!`)[^\n]*?[^`]\1(?!`)/;
const COMMENT = /<!--[^]*?-->/;
/** Such as `<!--`, `<![CDATA[` and `<?`, also without their end. */
const DECLARATION =
  /<!--[^]*?(?:-->|$)|<!\[[^]*?(?:\]>|$)|<![a-z][^]*?(?:>|$)|<\?[^]*?(?:\?>|$)/;
const FORMULA =
  /\$\$[^]*?\$\$|\$[^$\n]+\$|\\\\\([^]*?\\\\\)|\\\\\[[^]*?\\\\\]|\\begin\{[^]*?\\end\{[^}]*\}/;
/** Text such as `\*`, and `\\$` for a dollar sign. */
const ESCAPED = /\\{2}\$|\\[!-/:-@[-`{-~]/;
const LINK = /!?\[(?:\\.|[^\]\\])*\]\([^)]*\)/;
/** An address such as `<https://jupyter.org>` is not a tag. */
const TAG = /<\/?[a-z](?![\w+.-]*:)(?:"[^"]*"|'[^']*'|[^"'>])*>/;

const MARKUP = new RegExp(
  [CODE_SPAN, DECLARATION, FORMULA, ESCAPED, LINK, TAG]
    .map(each => each.source)
    .join('|'),
  'gi'
);

/** Elements without an end. */
const VOID_TAG = /^<(?:br|hr|img|input|wbr)\b/i;

/** The elements that show all their text. */
const TEXT_TAGS = new Set(
  'a abbr b big cite code del dfn div em i ins kbd li mark ol p pre q s samp small span strike strong sub sup table tbody td tfoot th thead tr tt u ul var'.split(
    ' '
  )
);

/** Other attributes can hide the text of an element. */
const PLAIN_TAG =
  /^<[a-z]+\d*(?:\s+(?:href|title)=(?:"[^"]*"|'[^']*'))*\s*\/?>$/i;

/** The commands of a formula that show all their text. */
const FORMULA_COMMANDS = new Set(
  'alpha approx bar begin beta bmatrix cases cdot cdots chi delta Delta div dots end epsilon equiv eta exp frac gamma Gamma ge geq hat in infty int kappa lambda Lambda ldots le left leq lim ln log mathbb mathbf mathcal mathit mathrm max mid min mu ne neq nu omega Omega operatorname overline partial phi Phi pi Pi pm prod propto psi Psi quad rho right rightarrow sigma Sigma sim sqrt subset sum tau text textbf textit theta Theta times to underline varepsilon varphi vec xi Xi zeta'.split(
    ' '
  )
);

/** What the page shows of a line of Markdown. What can hide its text is left out. */
export function shownText(markdown: string): string {
  let shown = '';
  let from = 0;
  for (const match of markdown.matchAll(MARKUP)) {
    const [found] = match;
    if (match.index! < from) {
      continue;
    }
    shown += markdown.slice(from, match.index);
    from = match.index! + found.length;
    if (found.startsWith('`')) {
      shown += found;
    } else if (/^(?:\$|\\(?:\\[([]|begin))/.test(found)) {
      shown += isPlainFormula(found) ? found : '';
    } else if (found.startsWith('\\')) {
      shown += found.slice(-1);
    } else if (found.startsWith('[')) {
      shown += shownText(found.slice(1, found.lastIndexOf('](')));
    } else if (/^<[a-z]/i.test(found) && !showsText(found)) {
      const [, name] = /^<([\w-]+)/.exec(found)!;
      const end = markdown.toLowerCase().lastIndexOf(`</${name.toLowerCase()}`);
      const close = end < from ? -1 : markdown.indexOf('>', end);
      from = close === -1 ? markdown.length : close + 1;
    }
  }
  return visible(shown + markdown.slice(from));
}

function showsText(tag: string): boolean {
  const name = /^<([\w-]+)/.exec(tag)![1].toLowerCase();
  return (
    VOID_TAG.test(tag) ||
    (TEXT_TAGS.has(name)
      ? PLAIN_TAG.test(tag)
      : // JupyterLab leaves out an unknown tag, such as in List<T>, but not the text.
        document.createElement(name) instanceof HTMLUnknownElement)
  );
}

function isPlainFormula(formula: string): boolean {
  const commands = formula.match(/\\[a-z]+/gi) ?? [];
  return (
    // A comment starts with a percent sign.
    !/(?<!\\)%/.test(formula) &&
    commands.every(each => FORMULA_COMMANDS.has(each.slice(1)))
  );
}

/** Where a page hides text of the Markdown. */
export function commentsIn(source: string): { start: number; end: number }[] {
  const pattern = new RegExp(`${CODE_SPAN.source}|${COMMENT.source}`, 'g');
  return [...source.matchAll(pattern)]
    .filter(([found]) => found.startsWith('<!--'))
    .map(({ 0: found, index }) => ({
      start: index!,
      end: index! + found.length
    }));
}

const HIDDEN_CHARACTER = /[^\P{C}\n\t]|[\p{Zl}\p{Zp}\p{DI}]/gu;

/** Code with the lines that Python reads, and with its invisible characters as text. */
export function shownCode(code: string): string {
  return escapeCharacters(code.replace(/\r\n?/g, '\n'), HIDDEN_CHARACTER);
}

/** Python, R and Julia read these escapes in all strings that are not raw. */
export function escapeCharacters(text: string, special: RegExp): string {
  return text.replace(special, character => {
    const code = character.codePointAt(0)!.toString(16);
    return code.length > 4
      ? `\\U${code.padStart(8, '0')}`
      : `\\u${code.padStart(4, '0')}`;
  });
}

export function usedOption(assumption: IAssumption): number {
  return assumption.used ?? 0;
}

/** Null unless the cells have the text exactly once. */
function findOnce(
  cells: string[],
  text: string
): { cell: number; start: number } | null {
  let place: { cell: number; start: number } | null = null;
  for (let cell = 0; cell < cells.length; cell++) {
    let start = cells[cell].indexOf(text);
    while (start !== -1) {
      if (place) {
        return null;
      }
      place = { cell, start };
      start = cells[cell].indexOf(text, start + 1);
    }
  }
  return place;
}

/** Null when the cells do not have the text of a change exactly once. */
export function applyEdits(cells: string[], edits: IEdit[]): string[] | null {
  const changed = [...cells];
  for (const { find, replace } of edits) {
    const place = find ? findOnce(changed, find) : null;
    if (!place) {
      return null;
    }
    const code = changed[place.cell];
    changed[place.cell] =
      code.slice(0, place.start) +
      replace +
      code.slice(place.start + find.length);
  }
  return changed;
}

/** Undoes the options in use first, as two of them can change one line. */
export function changeOptions(
  cells: string[],
  assumes: IAssumption[],
  used: number[]
): string[] | null {
  let changed: string[] | null = cells;
  for (const assumption of [...assumes].reverse()) {
    const { edits } = assumption.options[usedOption(assumption)];
    changed = changed && applyEdits(changed, backwards(edits ?? []));
  }
  assumes.forEach(({ options }, i) => {
    changed = changed && applyEdits(changed, options[used[i]].edits ?? []);
  });
  return changed;
}

export function backwards(edits: IEdit[]): IEdit[] {
  return [...edits]
    .reverse()
    .map(({ find, replace }) => ({ find: replace, replace: find }));
}

/** The code that checks the option in use against the data. */
export function checkOf(assumption: IAssumption): string | undefined {
  const used = usedOption(assumption);
  return used === 0
    ? assumption.evidence?.holds
    : assumption.options[used].holds;
}

/** The first option is the code as it is written. */
export function hasCode(assumption: IAssumption, option: number): boolean {
  return option === 0 || (assumption.options[option].edits ?? []).length > 0;
}
