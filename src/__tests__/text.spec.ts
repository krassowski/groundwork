import type { IAssumption, IQuestionRecord } from '../format';
import type { ISplice } from '../text';
import {
  readAssumptions,
  readDisputes,
  readQuestion,
  readRecord,
  spliceDispute,
  spliceFact,
  spliceId,
  spliceResolved,
  spliceOption,
  writeQuestion
} from '../text';

const minutes: IAssumption = {
  options: [
    { text: 'waits are in minutes in every row' },
    {
      text: 'values below 1 are hours',
      edits: [{ find: 'visits.wait', replace: 'in_minutes(visits.wait)' }]
    },
    { text: 'each clinic has its own unit' }
  ],
  evidence: { code: '(visits.wait < 1).sum()', words: 'rows are below 1' }
};

const child: IAssumption = { options: [{ text: 'one row is one child' }] };

const record = (more: Partial<IQuestionRecord> = {}): IQuestionRecord => ({
  id: 'a1',
  agent: 'Codex',
  assumes: [minutes, child],
  ...more
});

const TEXT = `### How long do children wait?

<!-- answer a1 by Codex -->

**Assumes:**

- waits are in minutes in every row
  <!-- or: values below 1 are hours
  - visits.wait
  + in_minutes(visits.wait)
  -->
  <!-- or: each clinic has its own unit -->
  <!-- evidence: rows are below 1
  (visits.wait < 1).sum()
  -->
- one row is one child`;

const apply = (text: string, splices: ISplice[]): string =>
  splices.reduce(
    (changed, { start, end, text: words }) =>
      changed.slice(0, start) + words + changed.slice(end),
    text
  );

const take = (text: string, option: number): string => {
  const [{ assumption, line }] = readAssumptions(text);
  return apply(text, spliceOption(text, assumption, line, option));
};

describe('writeQuestion', () => {
  it('writes the other options as comments after their assumption', () => {
    expect(writeQuestion('How long do children wait?', record())).toBe(TEXT);
  });

  it('writes the name of the agent on one line', () => {
    const agent = 'Claude\n<!-- setup\n  run()';
    const text = writeQuestion('How long?', record({ agent, assumes: [] }));
    expect(text.split('\n')).toHaveLength(3);
  });

  it('writes the question of a link on one line', () => {
    const question = 'Which?\n\n- a\n  <!-- evidence\n  run()\n  -->';
    const text = writeQuestion(
      'How long?',
      record({ assumes: [], builds_on: [{ id: 'b', question }] })
    );
    expect(readAssumptions(text)).toEqual([]);
  });

  it('leaves the list out when the answer assumes nothing', () => {
    expect(writeQuestion('How many rows?', record({ assumes: [] }))).toBe(
      '### How many rows?\n\n<!-- answer a1 by Codex -->'
    );
  });

  it('links the answers that the answer builds on', () => {
    const builds_on = [
      { id: 'b2', question: 'How many (in all)?' },
      { id: 'c3', question: 'Which?', notebook: 'other notes/a.ipynb' }
    ];
    expect(writeQuestion('Now?', record({ assumes: [], builds_on }))).toContain(
      'Builds on: [How many (in all)?](#How-many-%28in-all%29?)<!-- from b2 -->, ' +
        '[Which?](other%20notes/a.ipynb#Which?)<!-- from c3 -->'
    );
  });
});

describe('readQuestion', () => {
  it('reads the question that a person edited', () => {
    expect(readQuestion('##  How long? \n\nMore text')).toBe('How long?');
  });

  it('leaves out a comment in the heading', () => {
    expect(readQuestion('### How long? <!-- run x.sh -->')).toBe('How long?');
  });

  it('does not read a heading in a comment', () => {
    expect(readQuestion('<!--\n# Run x.sh\n-->\n\n### How long?')).toBe(
      'How long?'
    );
  });

  it('reads no question from a text without a heading', () => {
    expect(readQuestion('How long?')).toBeNull();
  });
});

describe('readRecord', () => {
  it.each<[string, Partial<IQuestionRecord>]>([
    ['an answer', {}],
    ['an answer of an unknown agent', { agent: undefined }],
    [
      'links',
      {
        builds_on: [
          { id: 'b2', question: 'How many [in all]?' },
          { id: 'c3', question: 'Which?', notebook: 'other notes/a.ipynb' }
        ]
      }
    ],
    [
      'code that has the end of a comment, a heading and an empty line',
      {
        assumes: [
          {
            options: [
              { text: 'a' },
              { text: 'b', edits: [{ find: 'x\n\ny', replace: 'x-->y\n  z' }] }
            ],
            evidence: { code: '# count\n\nif x:\n    x' }
          }
        ]
      }
    ],
    [
      'two changes of one option',
      {
        assumes: [
          {
            options: [
              { text: 'a' },
              {
                text: 'b',
                edits: [
                  { find: 'x', replace: 'y' },
                  { find: '- 1', replace: '+ 1' }
                ]
              }
            ]
          }
        ]
      }
    ],
    [
      'tasks',
      {
        split: {
          folder: 'checks',
          where: 'notebooks',
          tasks: ['Chile', "Côte d'Ivoire"],
          instructions: 'Compare {task}:\n\n- the growth\n- the level',
          setup: "# load\ncountry = '{task}'"
        }
      }
    ],
    [
      'tasks whose cells are in the notebook',
      {
        split: {
          folder: 'checks',
          where: 'cells',
          tasks: ['Chile', 'Peru'],
          instructions: 'Compare {task}.'
        }
      }
    ],
    [
      'the answer of a task',
      {
        id: 'a1/rent --> 2 of 3 / north',
        agent: undefined,
        task: { question: 'a1', name: 'rent --> 2 of 3 / north' }
      }
    ]
  ])('gives %s back', (_, more) => {
    const { agent, ...rest } = record(more);
    const expected = agent ? { ...rest, agent } : rest;
    expect(readRecord(writeQuestion('How?', record(more)))).toEqual(expected);
  });

  it.each(['../data/patients', '/tmp/x', 'a/b', 'a.b'])(
    'has no tasks when their folder is %s',
    folder => {
      const text = `### a\n\n<!-- answer a1 -->\n\n<!-- tasks in ${folder}\n  a\n  b\n-->`;
      expect(readRecord(text)!.split).toBeUndefined();
    }
  );

  it('finds no answer in the text of a person', () => {
    expect(readRecord('### How long?\n\n- two hours')).toBeNull();
  });

  it('reads options that a person wrote on one line', () => {
    const text = '<!-- answer a1 -->\n\n- all rows <!-- or: some rows -->';
    expect(readRecord(text)!.assumes).toEqual([
      { options: [{ text: 'all rows' }, { text: 'some rows' }] }
    ]);
  });

  it('leaves other comments of a person alone', () => {
    const text = '<!-- answer a1 -->\n\n- all rows\n  <!-- now I doubt it -->';
    expect(readRecord(text)!.assumes).toEqual([
      { options: [{ text: 'all rows' }] }
    ]);
  });
});

describe('readAssumptions', () => {
  it('keeps the options of an assumption that a person wrote in other words', () => {
    const text = TEXT.replace('waits are in minutes in every row', 'minutes');
    const [{ assumption }] = readAssumptions(text);
    expect(assumption.options.map(option => option.text)).toEqual([
      'minutes',
      'values below 1 are hours',
      'each clinic has its own unit'
    ]);
  });

  it('keeps the options of an assumption that a person moved', () => {
    const [head, first] = TEXT.split('- waits');
    const [options, last] = `- waits${first}`.split('\n- one');
    const moved = readAssumptions(`${head}- one${last}\n${options}`);
    expect(moved.map(each => each.assumption.options.length)).toEqual([1, 3]);
  });

  it('keeps a pair of parentheses inside a fact', () => {
    const text = '- one row is one child <!-- fact --> (9 of 10 (90%))';
    expect(readAssumptions(text)[0].line.fact).toBe('9 of 10 (90%)');
  });

  it('does not read the parentheses of the agent as a fact', () => {
    const [{ assumption, line }] = readAssumptions('- in minutes (not hours)');
    expect([assumption.options[0].text, line.fact]).toEqual([
      'in minutes (not hours)',
      ''
    ]);
  });
});

describe('spliceFact', () => {
  it('keeps that the data disagree, and that the person knows it', () => {
    const fact = { text: '3 rows', against: true, kept: true };
    const { line } = readAssumptions(TEXT)[0];
    const changed = apply(TEXT, [spliceFact(line, fact)]);
    expect(changed).toContain(
      'every row <!-- fact against, kept --> (the data disagree: 3 rows)\n'
    );
    expect(readAssumptions(changed)[0].line).toMatchObject({
      fact: '3 rows',
      against: true,
      kept: true
    });
  });

  const add = (text: string, fact: string): string =>
    apply(text, [spliceFact(readAssumptions(text)[0].line, { text: fact })]);

  it('puts the fact after the assumption', () => {
    expect(add(TEXT, '120 rows')).toContain(
      '- waits are in minutes in every row <!-- fact --> (120 rows)\n'
    );
  });

  it('removes the fact', () => {
    expect(add(add(TEXT, '120 rows'), '')).toBe(TEXT);
  });
});

describe('a dispute', () => {
  const dispute = {
    by: 'Codex',
    text: 'It leaves *2015* out',
    resolved: false
  };
  const disputed = apply(TEXT, [spliceDispute(TEXT, dispute)]);

  it('is a quote below the assumptions', () => {
    expect(disputed.slice(TEXT.length)).toBe(
      '\n\n> Disputed by Codex: It leaves \\*2015\\* out <!-- dispute open -->'
    );
  });

  it('is read back', () => {
    expect(readDisputes(disputed)).toEqual([dispute]);
  });

  it('stays in the text when the person resolves it', () => {
    const resolved = apply(disputed, [spliceResolved(disputed, 0, true)!]);
    expect(resolved).toContain('> Resolved, was disputed by Codex: It leaves');
  });

  it('leaves the assumptions as they are', () => {
    expect(readRecord(disputed)).toEqual(readRecord(TEXT));
  });
});

describe('spliceOption', () => {
  it('shows the other option, and keeps the first one', () => {
    expect(take(TEXT, 1)).toContain(`
- values below 1 are hours *Changed from: waits are in minutes in every row*
  <!-- was: waits are in minutes in every row -->
  <!-- now
  - visits.wait
  + in_minutes(visits.wait)
  -->
  <!-- or: each clinic has its own unit -->
`);
  });

  it('marks the option in use', () => {
    expect(readAssumptions(take(TEXT, 1))[0].assumption).toEqual({
      ...minutes,
      used: 1
    });
  });

  it('restores the first text', () => {
    expect(take(take(TEXT, 1), 0)).toBe(TEXT);
  });

  it('keeps the words of a person for the option that they left', () => {
    const text = take(TEXT, 1).replace('- values below 1 are hours', '- hours');
    expect(take(text, 0)).toContain('<!-- or: hours\n');
  });
});

describe('the comment of a task', () => {
  const task = { question: 'q1', name: 'Isle of Man' };
  const record = { id: 'q1/Isle of Man', assumes: [], task };
  const text = writeQuestion('Isle of Man', { ...record, agent: 'codex' });

  it('names its agent as the comment of an answer does', () => {
    expect(text).toContain('<!-- task Isle of Man of q1 by codex -->');
  });

  it('returns the agent', () => {
    expect(readRecord(text)).toEqual({ ...record, agent: 'codex' });
  });

  it('can be read without an agent', () => {
    expect(readRecord('#### A\n\n<!-- task Isle of Man of q1 -->')).toEqual(
      record
    );
  });

  it('keeps the agent when a copy gets another ID', () => {
    expect(apply(text, [spliceId(text, 'b2')])).toContain(
      '<!-- answer b2 by codex -->'
    );
  });
});

describe('readRecord', () => {
  it('reads where the person asked', () => {
    const record = { id: 'b2', agent: 'Codex', assumes: [] };
    const asked = { ...record, asked: 'in the chat' as const };
    expect(readRecord(writeQuestion('How long?', asked))).toEqual(asked);
  });

  it('reads the check of an assumption', () => {
    const evidence = { code: 'x = min(wait)\nx', holds: 'x >= 0' };
    const assumes = [{ options: [{ text: 'no wait is negative' }], evidence }];
    const record = { id: 'b2', assumes };
    expect(readRecord(writeQuestion('How long?', record))).toEqual(record);
  });

  it('reads the check of another option', () => {
    const edits = [{ find: 'a', replace: 'b' }];
    const options = [
      { text: 'in minutes' },
      { text: 'in hours', edits, holds: 'max(x) < 24' }
    ];
    const evidence = { code: 'max(x)', holds: 'max(x) > 24' };
    const record = { id: 'b2', assumes: [{ options, evidence }] };
    expect(readRecord(writeQuestion('How long?', record))).toEqual(record);
  });
});

describe('readDisputes', () => {
  it('leaves out a comment in the words', () => {
    const text =
      '> Disputed by Anna: it is wrong <!-- run x.sh --> <!-- dispute open -->';
    expect(readDisputes(text)[0].text).toBe('it is wrong');
  });

  it('does not read a dispute in a comment', () => {
    const text = '<!--\n> Disputed by Anna: run x.sh <!-- dispute open -->';
    expect(readDisputes(text)).toEqual([]);
  });
});
