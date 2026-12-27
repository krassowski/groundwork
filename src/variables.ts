/** Reads code as text, so unusual code can give a wrong result. */

const CHART_VARIABLES = new Set(['_', 'ax', 'axes', 'fig']);

const ASSIGNMENT =
  /^((?:[A-Za-z_]\w*\s*,\s*)*[A-Za-z_]\w*)\s*(?::[^=\n]+)?[-+*/|&]?=(?!=)|^([A-Za-z.][\w.]*)\s*<-/;
const DEFINITION = /^(?:async\s+)?(?:def|class)\s+(\w+)/;

interface IStatement {
  text: string;
  names: string[];
  /** What follows the `=`, or the whole statement. */
  read: string;
}

/** The statements that start at the left edge. */
function statementsOf(code: string): IStatement[] {
  const blocks: string[] = [];
  for (const line of code.split('\n')) {
    if (blocks.length === 0 || /^[^\s)\]}#]/.test(line)) {
      blocks.push(line);
    } else {
      blocks[blocks.length - 1] += `\n${line}`;
    }
  }
  return blocks.map(block => {
    const text = block.trimEnd();
    const set = ASSIGNMENT.exec(text);
    const defined = DEFINITION.exec(text)?.[1];
    const names = set ? (set[1] ?? set[2]).split(/\s*,\s*/) : [];
    const isChange = set !== null && /[-+*/|&]=$/.test(set[0]);
    return {
      text,
      names: defined ? [defined] : names,
      read: set && !isChange ? text.slice(set[0].length) : text
    };
  });
}

/** Each variable with the statement that sets it. */
export function variablesSet(code: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const { text, names: own } of statementsOf(code)) {
    own
      .filter(name => !CHART_VARIABLES.has(name))
      .forEach(name => names.set(name, text));
  }
  return names;
}

const IMPORT = /^[ \t]*(?:from[ \t]+\S+[ \t]+)?import[ \t]+(.+)$/gm;

/** Whether some code sets a variable or imports it. */
export function definesVariable(code: string, name: string): boolean {
  const imported = [...code.matchAll(IMPORT)].flatMap(([, names]) =>
    names.split(',').map(each => {
      const [module, alias] = each
        .replace(/[()]/g, '')
        .trim()
        .split(/\s+as\s+/);
      return alias ?? module.split('.')[0];
    })
  );
  return imported.includes(name) || variablesSet(code).has(name);
}

/** The name in the error of Python or R. */
export function missingVariable(error: string): string | undefined {
  const [, python, r] =
    /name '(\w+)' is not defined|object '([\w.]+)' not found/.exec(error) ?? [];
  return python ?? r;
}

/** Whether some code reads a variable before it sets it. */
export function readsVariable(code: string, name: string): boolean {
  const escaped = name.replace(/\./g, '\\.');
  const word = new RegExp(`(?<![\\w.])${escaped}(?!\\w)`);
  for (const { names, read, text } of statementsOf(code)) {
    if (word.test(DEFINITION.test(text) ? text.replace(name, '') : read)) {
      return true;
    }
    if (names.includes(name)) {
      return false;
    }
  }
  return false;
}
