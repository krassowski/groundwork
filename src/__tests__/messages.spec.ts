import type { IMessage, ITaskState } from '../format';
import type { IConversation, ILink } from '../messages';
import {
  groupsOf,
  linkIn,
  linksOf,
  readerFinder,
  sentenceAbout,
  shownTime,
  spansOf,
  splitAtNames,
  timeAt,
  worksOf
} from '../messages';

/** The time so many seconds after the start of the first agent. */
const at = (seconds: number): string =>
  new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
const seconds = (time: number | null): number | null =>
  time === null ? null : (time - Date.UTC(2026, 0, 1)) / 1000;

const says = (
  task: string,
  when: number,
  text: string,
  more: Partial<IMessage> = {}
): IMessage => ({ task, text, at: at(when), ...more });

/** Reads all messages at 60 s, and gives its finding at 100 s. */
const task = (name: string, more: Partial<ITaskState> = {}) => ({
  name,
  state: 'done' as const,
  finding: 'It keeps 2015.',
  started: at(0),
  at: at(100),
  read_at: [at(60)],
  ...more
});

const talk = (
  tasks: IConversation['tasks'],
  messages: IMessage[],
  more: Partial<IConversation> = {}
): IConversation => ({ tasks, messages, options: [], bothRight: [], ...more });

/** Such as `Greece > Italy: follows`. */
const shown = (links: ILink[]): string[] =>
  links.map(({ from, to, kind }) => `${from} > ${to}: ${kind}`);

const KEEP = says('Greece', 30, 'Keep 2015.');

describe('linksOf', () => {
  it('has the tasks that an agent names in its lists', () => {
    const tasks = [
      task('Greece'),
      task('Italy', { follows: ['Greece'] }),
      task('Spain', { disagrees_with: ['Greece'] })
    ];
    expect(shown(linksOf(talk(tasks, [KEEP])))).toEqual([
      'Greece > Italy: follows',
      'Greece > Spain: does not fit'
    ]);
  });

  it('leaves out a task that an agent names only in its words', () => {
    const tasks = [
      task('Greece'),
      task('Italy', { finding: 'Kept, as Greece says.' })
    ];
    expect(linksOf(talk(tasks, [KEEP]))).toEqual([]);
  });

  it('reads each time only a few times', () => {
    const messages = Array.from({ length: 400 }, (_, i) => {
      const [own, other] = i % 2 ? ['Greece', 'Italy'] : ['Italy', 'Greece'];
      return says(own, i, 'I keep it.', { follows: [other] });
    });
    const read_at = messages.map(message => message.at);
    const tasks = [task('Greece', { read_at }), task('Italy', { read_at })];
    const parse = jest.spyOn(Date, 'parse');
    linksOf(talk(tasks, messages));
    const { length } = parse.mock.calls;
    parse.mockRestore();
    expect(length).toBeLessThan(10 * messages.length);
  });

  it('ends when the agent read the message', () => {
    const tasks = [
      task('Greece'),
      task('Italy', { follows: ['Greece'], read_at: [at(20), at(60), at(90)] })
    ];
    const [{ read }] = linksOf(talk(tasks, [KEEP]));
    expect(seconds(read)).toBe(60);
  });

  it('starts at the last message that the agent had read', () => {
    const messages = [
      KEEP,
      says('Greece', 40, 'Keep 2016 too.'),
      says('Greece', 70, 'Keep 2017 too.')
    ];
    const tasks = [task('Greece'), task('Italy', { follows: ['Greece'] })];
    const [{ message }] = linksOf(talk(tasks, messages));
    expect(message.text).toBe('Keep 2016 too.');
  });

  it('takes the last word of an agent that changed its mind', () => {
    const messages = [
      KEEP,
      says('Italy', 70, 'I keep it.', { follows: ['Greece'] })
    ];
    const tasks = [
      task('Greece'),
      task('Italy', { disagrees_with: ['Greece'] })
    ];
    expect(shown(linksOf(talk(tasks, messages)))).toEqual([
      'Greece > Italy: does not fit'
    ]);
  });

  it('has the words of the agent, and not those of the person', () => {
    const tasks = [
      task('Greece'),
      task('Italy', {
        decision: 'corrected',
        finding: 'Remove it.',
        before: 'As Greece.',
        follows: ['Greece']
      })
    ];
    const [{ words }] = linksOf(talk(tasks, [KEEP]));
    expect(words).toBe('As Greece.');
  });

  it('has the first words of the agent about it', () => {
    const own = says('Italy', 70, 'I keep it.', { follows: ['Greece'] });
    const tasks = [task('Greece'), task('Italy', { follows: ['Greece'] })];
    const [{ words }] = linksOf(talk(tasks, [KEEP, own]));
    expect(words).toBe('I keep it.');
  });

  it('has a name in a list when the clock of the other page is ahead', () => {
    const early = { read_at: [at(10)], at: at(20) };
    const tasks = [
      task('Greece'),
      task('Italy', { follows: ['Greece'], ...early })
    ];
    expect(shown(linksOf(talk(tasks, [KEEP])))).toEqual([
      'Greece > Italy: follows'
    ]);
  });

  describe('for a task that an agent does again', () => {
    const tasks = [
      task('Greece'),
      {
        name: 'Italy',
        state: 'working' as const,
        started: at(200),
        earlier: [{ started: at(0), ended: at(100), read_at: [at(60)] }],
        last: task('Italy', { follows: ['Greece'] })
      }
    ];
    const links = linksOf(talk(tasks, [KEEP]));

    it('has the links of its last finding', () => {
      expect(shown(links)).toEqual(['Greece > Italy: follows']);
    });

    it('does not have them as words of an earlier agent', () => {
      expect(links[0].isEarlier).toBe(false);
    });
  });

  it('knows which words are of an earlier agent', () => {
    const follows = ['Greece'];
    const messages = [KEEP, says('Italy', 70, 'I keep it.', { follows })];
    const earlier = [{ started: at(0), ended: at(100), read_at: [at(60)] }];
    const again = { started: at(200), read_at: [at(200)], at: at(300) };
    const tasks = [task('Greece'), task('Italy', { ...again, earlier })];
    const [{ isEarlier }] = linksOf(talk(tasks, messages));
    expect(isEarlier).toBe(true);
  });

  describe('for tasks with different options', () => {
    const tasks = [task('Greece'), task('Italy', { follows: ['Greece'] })];
    const options = [
      { choice: 'which year', text: 'keep 2015', tasks: ['Greece'] },
      { choice: 'which year', text: 'remove 2015', tasks: ['Italy'] },
      { choice: 'which average', text: 'mean', tasks: ['Greece', 'Italy'] }
    ];

    it('chose differently', () => {
      expect(shown(linksOf(talk(tasks, [KEEP], { options })))).toEqual([
        'Greece > Italy: chose differently'
      ]);
    });

    it('did not choose differently for a choice that both made alike', () => {
      const [link] = linksOf(talk(tasks, [KEEP], { options }));
      const kinds = ['which year', 'which average'].map(
        choice => linkIn(link, choice).kind
      );
      expect(kinds).toEqual(['chose differently', 'follows']);
    });

    it('names both options', () => {
      const [{ differences }] = linksOf(talk(tasks, [KEEP], { options }));
      expect(differences).toEqual([
        { choice: 'which year', from: 'keep 2015', to: 'remove 2015' }
      ]);
    });

    it('is no longer different once the person finds both right', () => {
      const bothRight = [{ tasks: ['Italy', 'Greece'], at: at(200) }];
      const links = linksOf(talk(tasks, [KEEP], { options, bothRight }));
      expect(shown(links)).toEqual(['Greece > Italy: follows']);
    });

    it('is different again after a new finding of one of them', () => {
      const bothRight = [{ tasks: ['Italy', 'Greece'], at: at(99) }];
      const [, italy] = tasks;
      const own = [task('Greece', { at: at(80) }), italy];
      const links = linksOf(talk(own, [KEEP], { options, bothRight }));
      expect(shown(links)).toEqual(['Greece > Italy: chose differently']);
    });
  });
});

describe('readerFinder', () => {
  it.each<[string, Partial<ITaskState>]>([
    ['an agent that ended before the message', { read_at: [at(20)] }],
    ['an agent that got no message', { read_at: undefined }],
    [
      'a task that no agent has started',
      { state: 'waiting', started: undefined }
    ]
  ])('leaves out %s', (_, spain) => {
    const tasks = [task('Greece'), task('Italy'), task('Spain', spain)];
    expect(readerFinder(talk(tasks, [KEEP]))(KEEP)).toEqual(['Italy']);
  });

  it('has an agent that had the task before', () => {
    const earlier = [{ started: at(0), ended: at(90), read_at: [at(60)] }];
    const now = { started: at(95), read_at: undefined };
    const italy = { state: 'working' as const, ...now };
    const tasks = [task('Greece'), task('Italy', { ...italy, earlier })];
    expect(readerFinder(talk(tasks, [KEEP]))(KEEP)).toEqual(['Italy']);
  });

  it('has only the tasks that a message of the person goes to', () => {
    const own = { text: 'Keep 2015.', at: at(30), to: ['Italy'] };
    const tasks = [task('Greece'), task('Italy')];
    expect(readerFinder(talk(tasks, [own]))(own)).toEqual(['Italy']);
  });
});

describe('worksOf', () => {
  it('has the time of each agent that had the task', () => {
    const works = worksOf({
      state: 'working',
      started: at(200),
      earlier: [{ started: at(0), ended: at(100) }]
    });
    expect(works.map(each => [each.start, each.end].map(seconds))).toEqual([
      [0, 100],
      [200, null]
    ]);
  });
});

describe('groupsOf', () => {
  const tasks = [task('Greece'), task('Italy'), task('Spain')];
  const messages = [says('Spain', 10, 'a'), KEEP];
  const compared = at(200);
  const REMOVE = { choice: 'year', text: 'remove', at: compared };
  const LEAVE = { choice: 'year', text: 'keep', at: compared };
  const titlesOf = (talked: IConversation): (string | null)[] =>
    groupsOf(talked, 'year').map(({ title }) => title);

  it('is one group without a title before anyone compared the findings', () => {
    expect(groupsOf(talk(tasks, messages))).toEqual([
      { title: null, tasks: ['Spain', 'Greece', 'Italy'], isNew: true }
    ]);
  });

  it('has the option first that the fewest tasks have', () => {
    const options = [
      { ...REMOVE, tasks: ['Spain', 'Italy'] },
      { ...LEAVE, tasks: ['Greece'] }
    ];
    expect(titlesOf(talk(tasks, messages, { options }))).toEqual([
      'keep',
      'remove'
    ]);
  });

  it('has a task without an option last', () => {
    const options = [
      { ...REMOVE, tasks: ['Spain'] },
      { ...LEAVE, tasks: ['Greece'] }
    ];
    const groups = groupsOf(talk(tasks, messages, { options }), 'year');
    const none = { title: null, tasks: ['Italy'], isNew: false };
    expect(groups[groups.length - 1]).toEqual(none);
  });

  it.each([
    ['that the person asked for again', { state: 'waiting' as const }],
    ['whose finding came after the comparison', { at: at(300) }]
  ])('has a task first %s', (_, change) => {
    const options = [
      { ...REMOVE, tasks: ['Spain'] },
      { ...LEAVE, tasks: ['Greece'] }
    ];
    const earlier = [{ started: at(0), ended: at(100) }];
    const again = task('Italy', { ...change, last: task('Italy'), earlier });
    const all = [task('Greece'), again, task('Spain')];
    const groups = groupsOf(talk(all, messages, { options }), 'year');
    expect(groups[0]).toEqual({ title: null, tasks: ['Italy'], isNew: true });
  });

  it('leaves out a task that no agent has started', () => {
    const waiting = { name: 'Peru', state: 'waiting' as const };
    const [{ tasks: names }] = groupsOf(talk([...tasks, waiting], []));
    expect(names).not.toContain('Peru');
  });

  it('keeps the order of the start while agents work', () => {
    const working = task('Peru', { state: 'working', started: at(5) });
    const [{ tasks: names }] = groupsOf(talk([...tasks, working], messages));
    expect(names).toEqual(['Greece', 'Italy', 'Spain', 'Peru']);
  });

  it('keeps the order of the start after the person stopped the agents', () => {
    const earlier = [{ started: at(5), ended: at(50) }];
    const stopped = { name: 'Peru', state: 'waiting' as const, earlier };
    const [{ tasks: names }] = groupsOf(talk([...tasks, stopped], messages));
    expect(names).toEqual(['Greece', 'Italy', 'Spain', 'Peru']);
  });

  it('keeps the place of a task without a message while it is done again', () => {
    const again = {
      name: 'Italy',
      state: 'working' as const,
      started: at(300),
      earlier: [{ started: at(0), ended: at(100) }],
      last: task('Italy')
    };
    const all = [again, task('Peru', { at: at(90) }), task('Spain')];
    const [{ tasks: names }] = groupsOf(talk(all, messages));
    expect(names).toEqual(['Spain', 'Peru', 'Italy']);
  });

  it('keeps the order while a task is done again', () => {
    const again = task('Greece', { state: 'working', last: task('Greece') });
    const all = [again, task('Italy'), task('Spain')];
    const [{ tasks: names }] = groupsOf(talk(all, messages));
    expect(names).toEqual(['Spain', 'Greece', 'Italy']);
  });
});

describe('spansOf', () => {
  const spansAt = (
    now: number,
    tasks: IConversation['tasks'],
    isAtWork?: (name: string) => boolean
  ): (number | null)[][] =>
    spansOf(talk(tasks, []), Date.parse(at(now)), isAtWork).map(
      ({ start, end }) => [start, end].map(seconds)
    );
  const spans = (...tasks: IConversation['tasks']): (number | null)[][] =>
    spansAt(9000, tasks);

  it('leaves out a pause between two rounds of agents', () => {
    const later = { started: at(5000), at: at(5100), read_at: undefined };
    expect(spans(task('Greece'), task('Italy', later))).toEqual([
      [0, 100],
      [5000, 5100]
    ]);
  });

  it('keeps a long time in which an agent works', () => {
    const long = { at: at(500), read_at: undefined };
    expect(spans(task('Greece', long))).toEqual([[0, 500]]);
  });

  describe('for an agent that gave its last sign long ago', () => {
    const silent = task('Greece', { state: 'working', at: undefined });

    it('has the time of a long cell', () => {
      expect(spansAt(7200, [silent])).toEqual([[0, 7200]]);
    });

    it('leaves out a night', () => {
      expect(spansAt(36_000, [silent])).toEqual([
        [0, 60],
        [36_000, 36_000]
      ]);
    });

    it('has all of the time while the page knows that it works', () => {
      const isAtWork = (name: string): boolean => name === 'Greece';
      expect(spansAt(36_000, [silent], isAtWork)).toEqual([[0, 36_000]]);
    });

    it('leaves out a night in which another agent works', () => {
      const italy = task('Italy', { started: at(35_990), at: undefined });
      const tasks = [silent, { ...italy, state: 'working' as const }];
      const isAtWork = (name: string): boolean => name === 'Italy';
      expect(spansAt(36_000, tasks, isAtWork)[0]).toEqual([0, 60]);
    });
  });

  describe('with a pause', () => {
    const two = [
      { start: 0, end: 100 },
      { start: 5000, end: 5100 }
    ];

    it('gives the time without it', () => {
      expect(shownTime(two, 5050)).toEqual({ time: 150, pauses: 1 });
    });

    it('finds the time after it', () => {
      expect(timeAt(two, 150)).toBe(5050);
    });
  });
});

describe('splitAtNames', () => {
  it('finds whole words only', () => {
    const text = 'as class 10 does';
    expect(splitAtNames(text, ['class 1'])).toEqual([text]);
  });

  it('finds the longest name', () => {
    const names = ['South', 'South Africa'];
    expect(splitAtNames('like South Africa.', names)[1]).toBe('South Africa');
  });

  it('takes a name with a special character as it is', () => {
    expect(splitAtNames('abc (old), a.c (old)', ['a.c (old)'])).toEqual([
      'abc (old), ',
      'a.c (old)',
      ''
    ]);
  });

  it('has a name in every second piece', () => {
    expect(splitAtNames('As Greece, not Italy.', ['Greece', 'Italy'])).toEqual([
      'As ',
      'Greece',
      ', not ',
      'Italy',
      '.'
    ]);
  });

  it('has one piece without names', () => {
    const text = 'As Greece, I keep it.';
    expect(splitAtNames(text, [])).toEqual([text]);
  });
});

describe('sentenceAbout', () => {
  it('has only the sentence with the name', () => {
    const text =
      'The fall is an error. Unlike Greece, I remove it. Check 2016.';
    expect(sentenceAbout(text, 'Greece')).toBe('Unlike Greece, I remove it.');
  });

  it('has the whole text without the name', () => {
    expect(sentenceAbout('I remove it. Check 2016.', 'Greece')).toBe(
      'I remove it. Check 2016.'
    );
  });
});
