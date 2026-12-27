import { showSentence } from '../sentence';

describe('showSentence', () => {
  let text: HTMLElement;

  // The setup of JupyterLab's tests puts a range without methods here.
  beforeAll(() => delete (document as Partial<Document>).createRange);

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
