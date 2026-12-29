import { factIn, withoutColours } from '../facts';

describe('factIn', () => {
  const words = 'all waits are in minutes';
  const found = (output: string): string | undefined =>
    factIn(output, words)?.text;

  it.each([
    ['(3 of 40 waits are below 1)', '3 of 40 waits are below 1'],
    ['3 of 40 waits are below 1.', '3 of 40 waits are below 1'],
    [
      'False (3 of 40 waits (7.5%) are short)',
      '3 of 40 waits (7.5%) are short'
    ],
    ['True, 3 of 40 (7.5%)', '3 of 40 (7.5%)'],
    ['False. 3 of 40', '3 of 40'],
    ['3 of 40, in these rooms:', '3 of 40, in these rooms'],
    ['True -0.26 and 0.033', '-0.26 and 0.033'],
    ['True', ''],
    ['np.False_', ''],
    ['Falsely noted 3 times', 'Falsely noted 3 times']
  ])('reads "%s" after the colon as "%s"', (after, text) => {
    expect(found(`all waits are in minutes: ${after}`)).toBe(text);
  });

  it.each([
    ['with other capitals', 'All waits are in minutes: 3 of 40'],
    ['in a list', '- all waits are in minutes: 3 of 40'],
    ['that Python shows as a value', "'all waits are in minutes: 3 of 40'"],
    ['that R shows as a value', '[1] "all waits are in minutes: 3 of 40"'],
    ['between other lines', 'a  b\nall waits are in minutes: 3 of 40\n1  2']
  ])('finds the line %s', (_, output) => {
    expect(found(output)).toBe('3 of 40');
  });

  it.each([
    ['no colon', 'all waits are in minutes'],
    ['nothing after the colon', 'all waits are in minutes:\n3 of 40'],
    ['the head of a table', 'all waits are in minutes: desk\nTaxes  3'],
    ['other words', 'most waits are in minutes: 3 of 40'],
    ['more words before', 'not all waits are in minutes: 3 of 40']
  ])('finds no line with %s', (_, output) => {
    expect(factIn(output, words)).toBeNull();
  });

  it('finds the words of an assumption that has a colon', () => {
    const fact = factIn('the unit: minutes: False', 'the unit: minutes');
    expect(fact?.against).toBe(true);
  });

  it.each([
    ['False', true],
    ['FALSE (3 of 40)', true],
    ['TRUE (0 of 40)', false],
    ['3 of 40', false]
  ])('reads whether the data disagree from "%s"', (after, against) => {
    expect(factIn(`${words}: ${after}`, words)?.against).toBe(against);
  });

  it('prefers the line that the data disagree with', () => {
    const output = ['True (A)', 'False (B)', 'True (C)']
      .map(after => `${words}: ${after}`)
      .join('\n');
    expect(found(output)).toBe('B');
  });

  it('has no text when it is too long to stand beside the assumption', () => {
    expect(found(`${words}: False (${'x'.repeat(200)})`)).toBe('');
  });

  it('is null for an assumption without letters', () => {
    expect(factIn(': 3', '?')).toBeNull();
  });
});

describe('withoutColours', () => {
  it('removes the colours of a traceback', () => {
    const esc = String.fromCharCode(27);
    expect(withoutColours(`${esc}[0;31mNameError${esc}[0m: x`)).toBe(
      'NameError: x'
    );
  });
});
