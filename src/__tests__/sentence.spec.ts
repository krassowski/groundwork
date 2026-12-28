import { showChecks, showSentence } from '../sentence';

// The setup of JupyterLab's tests puts a range without methods here.
beforeAll(() => delete (document as Partial<Document>).createRange);

describe('showSentence', () => {
  let text: HTMLElement;

  beforeEach(() => {
    text = document.createElement('pre');
    text.innerHTML = 'Half wait <a href="#">42</a> min.\nThe rest wait more.\n';
  });

  const large = (): string | undefined =>
    text.querySelector('.groundwork-sentence')?.textContent ?? undefined;

  it('makes only the first line large', () => {
    showSentence(text, { isLarge: true, before: null });
    expect(large()).toBe('Half wait 42 min.');
  });

  it('puts the earlier sentence below the first line', () => {
    showSentence(text, { isLarge: true, before: 'Before: 51 min.' });
    expect(text.textContent).toBe(
      'Half wait 42 min.\nBefore: 51 min.\nThe rest wait more.\n'
    );
  });

  it('makes a text of one line large', () => {
    text.textContent = 'Half wait 42 min.';
    showSentence(text, { isLarge: true, before: null });
    expect(large()).toBe('Half wait 42 min.');
  });

  it('shows the text as before without a look', () => {
    const before = text.innerHTML;
    showSentence(text, { isLarge: true, before: 'Before: 51 min.' });
    showSentence(text, null);
    expect(text.innerHTML).toBe(before);
  });
});

describe('showChecks', () => {
  const PRINTED =
    'Waits are in minutes: True (0 of 9 are below 1)\nclinic  wait\nNorth   42\nNo wait is missing:\n';

  let text: HTMLElement;

  beforeEach(() => {
    text = document.createElement('pre');
    text.textContent = PRINTED;
  });

  const checks = (): (string | null)[] =>
    [...text.querySelectorAll('.groundwork-check')].map(
      line => line.textContent
    );

  it('marks the lines about assumptions', () => {
    showChecks(text, ['Waits are in minutes', 'No wait is missing']);
    expect(checks()).toEqual([
      'Waits are in minutes: True (0 of 9 are below 1)',
      'No wait is missing:'
    ]);
  });

  it('does not change the text', () => {
    showChecks(text, ['Waits are in minutes', 'No wait is missing']);
    expect(text.textContent).toBe(PRINTED);
  });

  it('marks a line with a link', () => {
    text.innerHTML = 'Rates\nRates are from <a href="#">bank.org</a>: 3\n';
    showChecks(text, ['Rates are from bank.org']);
    expect(checks()).toEqual(['Rates are from bank.org: 3']);
  });

  it('follows a change of the assumptions', () => {
    showChecks(text, ['Waits are in minutes']);
    showChecks(text, ['No wait is missing']);
    expect(checks()).toEqual(['No wait is missing:']);
  });

  it('marks a line that JupyterLab adds to the same element', () => {
    showChecks(text, ['No wait is missing', 'No wait is long']);
    text.append('No wait is long: True\n');
    showChecks(text, ['No wait is missing', 'No wait is long']);
    expect(checks()).toEqual(['No wait is missing:', 'No wait is long: True']);
  });

  it('keeps the large sentence', () => {
    text.textContent = 'Half wait 42 min.\nWaits are in minutes: True\n';
    showSentence(text, { isLarge: true, before: null });
    showChecks(text, ['Waits are in minutes']);
    expect(text.querySelector('.groundwork-sentence')?.textContent).toBe(
      'Half wait 42 min.'
    );
  });
});
