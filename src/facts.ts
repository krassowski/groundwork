/** A longer output does not go into the text. */

const MAX_FACT = 120;

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');

/** Remove the colours that kernels put in tracebacks. */
export function withoutColours(text: string): string {
  return text.replace(ANSI, '');
}

/** The value itself, for text such as `np.int64(120)`. */
function bareValue(text: string): string {
  const value = text
    .trim()
    // R numbers the first value of each line.
    .replace(/^\[1\] +/, '');
  const numpy = /^np\.(?:int|uint|float|bool|str)\w*\((.*)\)$/.exec(value);
  const bare = numpy ? numpy[1] : value;
  const quoted = /^'([^'\\]*)'$|^"([^"\\]*)"$/.exec(bare);
  return quoted ? (quoted[1] ?? quoted[2]) : bare;
}

function readable(value: string): string {
  if (/^-?\d+$/.test(value)) {
    // Four digits can be a year.
    return value.replace('-', '').length > 4
      ? Number(value).toLocaleString('en')
      : value;
  }
  if (/^-?\d+\.\d+$/.test(value)) {
    const number = Number(value);
    // A large number keeps all its whole digits.
    const digits = Math.max(3, Math.trunc(Math.abs(number)).toString().length);
    const rounded = Number(number.toPrecision(digits));
    return Number.isInteger(rounded)
      ? readable(String(rounded))
      : String(rounded);
  }
  return value;
}

/** Null when the output is too long, a table or a chart. */
export function factOf(output: string, words = ''): string | null {
  const value = readable(bareValue(output));
  if (!value || value.includes('\n')) {
    return null;
  }
  const fact = `${value} ${words}`.replace(/\s+/g, ' ').trim();
  return fact.length > MAX_FACT ? null : fact;
}
