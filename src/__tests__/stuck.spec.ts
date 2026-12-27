import { nullTranslator } from '@jupyterlab/translation';

import { reasonFrom, stuckReasons, whyStuck } from '../stuck';

const trans = nullTranslator.load('whybook_groundwork');

describe('reasonFrom', () => {
  it('has no path that differs between the tasks', () => {
    const path = 'data/checks/chile.ipynb';
    expect(reasonFrom(`The code of ${path} is new.`, path)).toBe(
      "The code of the task's notebook is new."
    );
  });

  it('has the error at the end of a traceback', () => {
    const message = 'The setup code failed.\nTraceback:\n  x\nKeyError: 2015';
    expect(reasonFrom(message, null)).toBe(
      'The setup code failed. KeyError: 2015'
    );
  });
});

describe('whyStuck', () => {
  it('tells how long the page has seen no activity', () => {
    expect(whyStuck({}, trans)).toBe(
      'This page has seen no activity of the agent for more than 5 minutes.'
    );
  });

  it.each([
    ['No kernel. The person has to choose one.', 'You have to choose one.'],
    ['Ask the person to read it.', 'You have to read it.'],
    ['It needs cells that the person has not seen.', 'that you have not seen.']
  ])('tells the person what to do instead of the agent (%s)', (why, words) => {
    expect(whyStuck({ why }, trans)).toContain(words);
  });
});

describe('stuckReasons', () => {
  const tasks = (...reasons: string[]): { why: string }[] =>
    reasons.map(why => ({ why }));

  it('has the reason of several tasks once', () => {
    expect(stuckReasons(tasks('a', 'b', 'a'), trans)).toEqual([
      ['a', 2],
      ['b', 1]
    ]);
  });

  it('leaves many reasons to the tasks', () => {
    expect(stuckReasons(tasks('a', 'b', 'c', 'd'), trans)).toEqual([
      ['Click a task to read why.', 4]
    ]);
  });
});
