/** Longer text does not go beside an assumption. */
const MAX_TEXT = 120;

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');

/** Remove the colours that kernels put in tracebacks. */
export function withoutColours(text: string): string {
  return text.replace(ANSI, '');
}

const LETTER = '\\p{L}\\p{M}\\p{N}';
const WORDS = new RegExp(`[${LETTER}]+`, 'gu');
/** Between two words of a line. */
const GAP = `[^${LETTER}\\n]`;
/** Such as `False (`, and `np.False_` when Python shows the value itself. */
const VERDICT = new RegExp(
  `^(?:np\\.)?(true|false)_?(?![${LETTER}_])(?:[\\s,;:]|[.\\p{Pd}]\\s)*`,
  'iu'
);
const IN_PARENTHESES = /^\(((?:[^()]|\([^()]*\))*)\)$/;

/** What a line of the output shows about an assumption. */
export interface IFact {
  /** The words of the assumption, a colon and what comes after them. */
  line: string;
  /** What comes after true or false, such as "3 of 40 waits are below 1". */
  text: string;
  /** Whether the line has the word false. */
  against: boolean;
}

/** The lines that start with the words of an assumption and a colon. */
export function linesAbout(output: string, words: string): RegExpExecArray[] {
  const known = words.match(WORDS);
  if (!known) {
    return [];
  }
  // R numbers the values that it shows.
  const lines = new RegExp(
    `^(?:\\[\\d+\\])?${GAP}*${known.join(`${GAP}+`)}${GAP}*?:(.*)$`,
    'gimu'
  );
  return [...output.matchAll(lines)];
}

/** What the output shows about an assumption, or null. */
export function factIn(output: string, words: string): IFact | null {
  const facts = linesAbout(output, words).flatMap(([, after]) => {
    // A text that the kernel shows as a value ends with a quote.
    const rest = after.trim().replace(/["']$/, '');
    const [verdict = '', value] = VERDICT.exec(rest) ?? [];
    const text = withoutParentheses(rest.slice(verdict.length));
    const shown = text.length > MAX_TEXT ? '' : text;
    // Without a number, the line can be the head of a table.
    return value || /\p{N}/u.test(shown)
      ? [
          {
            line: `${words}: ${rest}`,
            text: shown,
            against: value?.toLowerCase() === 'false'
          }
        ]
      : [];
  });
  return facts.find(({ against }) => against) ?? facts[0] ?? null;
}

function withoutParentheses(text: string): string {
  const line = text.replace(/\s+/g, ' ').replace(/[ .,;]+$/, '');
  return (IN_PARENTHESES.exec(line)?.[1] ?? line).replace(/[ .,;]+$/, '');
}
