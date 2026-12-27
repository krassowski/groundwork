import './silenceYjsWarning';

import { YNotebook } from '@jupyter/ydoc';

import { writeAnswer } from '../cells';
import { requireAnswer, readAssumes } from '../request';

const cells = ['wait = visits.wait', 'wait.median()'];

const other = (find: string, replace: string) => [
  {
    text: 'waits are in minutes',
    other_options: [{ text: 'some are in hours', edits: [{ find, replace }] }]
  }
];

describe('readAssumes', () => {
  it('puts the option of the agent first', () => {
    const [assumption] = readAssumes(
      cells,
      other('visits.wait', 'minutes(visits.wait)')
    );
    expect(assumption.options).toEqual([
      { text: 'waits are in minutes' },
      {
        text: 'some are in hours',
        edits: [{ find: 'visits.wait', replace: 'minutes(visits.wait)' }]
      }
    ]);
  });

  it('writes a text on one line without its full stop', () => {
    const [assumption] = readAssumes(cells, [
      { text: 'one row is\n one child.' }
    ]);
    expect(assumption.options[0].text).toBe('one row is one child');
  });

  it('keeps the icon that the agent chose', () => {
    const [assumption] = readAssumes(cells, [{ text: 'a', icon: 'time' }]);
    expect(assumption.icon).toBe('time');
  });

  it('leaves out an icon that is not in the list', () => {
    const [assumption] = readAssumes(cells, [{ text: 'a', icon: 'alien' }]);
    expect(assumption).toStrictEqual({ options: [{ text: 'a' }] });
  });

  it('keeps an option without code', () => {
    const [assumption] = readAssumes(cells, [
      { text: 'a', other_options: [{ text: 'b' }] }
    ]);
    expect(assumption.options[1]).toEqual({ text: 'b' });
  });

  it('counts how often the text of an edit is there', () => {
    expect(() => readAssumes(cells, other('wait', 'w'))).toThrow(
      /exactly once, and it is there 3 times: "wait"/
    );
    expect(() => readAssumes(cells, other('nothing', 'w'))).toThrow(
      /it is there 0 times: "nothing"/
    );
  });

  it('refuses an edit that cannot be undone', () => {
    expect(() => readAssumes(cells, other('visits.wait', 'wait'))).toThrow(
      /cannot be undone/
    );
  });

  it('refuses an edit that only removes code', () => {
    expect(() => readAssumes(cells, other('visits.', ''))).toThrow(
      /has an empty text/
    );
  });

  it('refuses two options with the same text', () => {
    expect(() =>
      readAssumes(cells, [{ text: 'a', other_options: [{ text: 'a.' }] }])
    ).toThrow(/have the same text/);
  });
});

describe('readAssumes of two choices', () => {
  const code = ['long = visits.wait > 60'];
  const choices = (second: { find: string; replace: string }) => [
    other('visits.wait', 'minutes(visits.wait)')[0],
    {
      text: 'long is an hour',
      other_options: [{ text: 'two', edits: [second] }]
    }
  ];

  it('refuses two options that change the same code', () => {
    const second = { find: 'visits.wait > 60', replace: 'visits.wait > 120' };
    expect(() => readAssumes(code, choices(second))).toThrow(
      /change the same code/
    );
  });

  it('keeps two options that change neighbouring code', () => {
    const second = { find: '> 60', replace: '> 120' };
    expect(readAssumes(code, choices(second))).toHaveLength(2);
  });
});

describe('requireAnswer', () => {
  it('names the answers that there are', () => {
    const notebook = new YNotebook();
    writeAnswer(notebook, {
      question: 'How many?',
      cells: ['1'],
      record: { id: 'a1', assumes: [] },
      fold: false
    });
    expect(() => requireAnswer(notebook, 'zz')).toThrow(
      'No answer has the ID "zz". The answers in this notebook: a1 (How many?)'
    );
  });
});
