import { sentencesIn, showBefore, watchSentences } from '../sentence';

// The setup of JupyterLab's tests puts a range without methods here.
beforeAll(() => delete (document as Partial<Document>).createRange);

const TABLE = 'clinic  wait\nNorth     42';

/** The output that JupyterLab makes for a type of text. */
function output(type: string, html: string): HTMLElement {
  const host = document.createElement('div');
  const isMarkdown = type === 'text/markdown';
  host.innerHTML = `<div class="jp-Rendered${isMarkdown ? 'Markdown' : 'Text'}" data-mime-type="${type}">${html}</div>`;
  return host;
}

const printed = (html: string): HTMLElement =>
  output('application/vnd.jupyter.stdout', `<pre>${html}</pre>`);

describe('sentencesIn', () => {
  const sentences = (text: string): string[] =>
    sentencesIn(text).map(([start, end]) => text.slice(start, end));

  it.each([
    ['joins lines in a row', 'Half wait 42 min.\nThe rest wait more.\n', 1],
    ['joins lines around an empty line', 'Half wait.\n\nThe rest wait.', 1],
    ['separates lines around a table', `Half wait.\n\n${TABLE}\n\nAll wait.`, 2]
  ])('%s', (_, text, groups) => {
    expect(sentences(text)).toHaveLength(groups);
  });

  it('leaves out the table below a sentence', () => {
    expect(sentences(`The median wait of each clinic:\n${TABLE}`)).toEqual([
      'The median wait of each clinic:'
    ]);
  });

  it.each([
    ['a table', TABLE],
    ['the name of the index', 'clinic\nNorth   42'],
    ['a row with one space', `${TABLE}\nSouth West 7`],
    ['the type of a column', `${TABLE}\nName: wait, dtype: float64`],
    ['an indented line', '  North and South and East and West']
  ])('has no part of %s', (_, text) => {
    expect(sentences(text)).toEqual([]);
  });
});

describe('watchSentences', () => {
  const sentences = (host: HTMLElement): (string | null)[] =>
    [...host.querySelectorAll('.groundwork-sentences')].map(
      element => element.textContent
    );

  it('marks the sentences and not the table', () => {
    const host = printed(`Half wait.\n\n${TABLE}\n\nThe rest wait more.\n`);
    watchSentences(host);
    expect(sentences(host)).toEqual(['Half wait.', 'The rest wait more.']);
  });

  it('does not change the text', () => {
    const host = printed(`Half wait.\n\n${TABLE}\n\nThe rest wait more.\n`);
    const before = host.textContent;
    watchSentences(host);
    expect(host.textContent).toBe(before);
  });

  it('marks a sentence with a link', () => {
    const host = printed('Rates are from <a href="#">bank.org</a>.\n');
    watchSentences(host);
    expect(sentences(host)).toEqual(['Rates are from bank.org.']);
  });

  it.each(["'Half wait.'", '"Half wait."', '[1] "Half wait."'])(
    'marks a sentence that the kernel shows as a value: %s',
    text => {
      const host = output('text/plain', `<pre>${text}\n</pre>`);
      watchSentences(host);
      expect(sentences(host)).toEqual([text]);
    }
  );

  it('marks text that JupyterLab adds to the same element', async () => {
    const host = printed('Half wait.\n');
    watchSentences(host);
    host.querySelector('pre')!.append('The rest wait more.\n');
    await Promise.resolve();
    expect(sentences(host)).toEqual(['Half wait.\nThe rest wait more.']);
  });

  it('marks the text of a new output', async () => {
    const host = document.createElement('div');
    watchSentences(host);
    host.append(printed('Half wait.\n'));
    await Promise.resolve();
    expect(sentences(host)).toEqual(['Half wait.']);
  });

  it.each([
    ['a warning', output('application/vnd.jupyter.stderr', '<pre>Old.</pre>')],
    ['a value without quotes', output('text/plain', '<pre>Half wait.</pre>')],
    ['a list', output('text/plain', "<pre>['Half wait.']</pre>")],
    ['long text', printed('Half wait.\n'.repeat(2000))]
  ])('leaves %s as it is', (_, host) => {
    watchSentences(host);
    expect(sentences(host)).toEqual([]);
  });
});

describe('showBefore', () => {
  it('puts the earlier sentence below the first line', () => {
    const host = printed('Half wait 42 min.\nThe rest wait more.\n');
    showBefore(host, 'Before: 51 min.');
    expect(host.textContent).toBe(
      'Half wait 42 min.\nBefore: 51 min.\nThe rest wait more.\n'
    );
  });

  it('puts it below the first paragraph of Markdown', () => {
    const paragraph = '<p>Half wait <strong>42 min</strong>.</p>';
    const host = output('text/markdown', `<h3>Waits</h3>${paragraph}`);
    showBefore(host, 'Before: 51 min.');
    expect(host.querySelector('p')!.textContent).toBe(
      'Half wait 42 min.\nBefore: 51 min.'
    );
  });

  it('stays when the sentences are marked again', async () => {
    const host = printed('Half wait 42 min.\nThe rest wait more.\n');
    watchSentences(host);
    showBefore(host, 'Before: 51 min.');
    await Promise.resolve();
    expect(host.querySelector('.groundwork-before')).not.toBeNull();
  });

  it('removes the earlier sentence', () => {
    const host = printed('Half wait 42 min.\nThe rest wait more.\n');
    showBefore(host, 'Before: 51 min.');
    showBefore(host, null);
    expect(host.textContent).toBe('Half wait 42 min.\nThe rest wait more.\n');
  });
});
