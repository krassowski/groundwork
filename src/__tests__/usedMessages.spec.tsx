import { nullTranslator } from '@jupyterlab/translation';
import * as React from 'react';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import type { ILink } from '../messages';
import type { IUsedMessagesProps } from '../usedMessages';
import { TaskNames, UsedMessages } from '../usedMessages';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const trans = nullTranslator.load('whybook_groundwork');

const link = (from: string, to: string, more: Partial<ILink> = {}): ILink => ({
  from,
  to,
  kind: 'follows',
  disagrees: false,
  message: { task: from, text: 'Leave 2015 out', at: '1' },
  read: 1,
  words: `As ${from}`,
  said: 2,
  isFinding: true,
  isEarlier: false,
  differences: [],
  isSettled: false,
  ...more
});
const other = {
  kind: 'chose differently' as const,
  differences: [{ from: 'Leave the year as it is', to: 'Repair the year' }]
};

describe('the lines below a finding', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    root = createRoot(host);
  });

  afterEach(() => act(() => root.unmount()));

  const draw = (
    links: ILink[],
    props: Partial<IUsedMessagesProps> = {}
  ): string[] => {
    act(() =>
      root.render(
        <UsedMessages
          name="Italy"
          links={links}
          hasChoices={false}
          onChoose={() => undefined}
          onCompare={() => undefined}
          trans={trans}
          {...props}
        />
      )
    );
    const lines = [...host.querySelectorAll('.groundwork-used > div')];
    return lines.map(each => each.textContent!);
  };

  it.each<[string, ILink[], string]>([
    [
      'names one agent whose message it used',
      [link('Greece', 'Italy')],
      'Used the message of Greece. Compare'
    ],
    [
      'names all agents whose messages it used',
      [
        link('Greece', 'Italy'),
        link('Ireland', 'Italy'),
        link('Spain', 'Italy')
      ],
      'Used the messages of Greece, Ireland and Spain.'
    ],
    [
      'gives the choice of an agent that chose differently',
      [link('Greece', 'Italy', other)],
      'Used the message of Greece, but Greece chose: Leave the year as it is. Compare'
    ],
    [
      'tells that the agent disagrees with one that chose differently',
      [link('Greece', 'Italy', { ...other, disagrees: true })],
      'Says that the rule of Greece does not fit, and Greece chose: Leave the year as it is. Compare'
    ],
    [
      'names an agent whose rule does not fit',
      [link('Greece', 'Italy', { kind: 'does not fit', disagrees: true })],
      'Says that the rule of Greece does not fit. Compare'
    ],
    [
      'names the agents that used its message',
      [link('Italy', 'Spain'), link('Italy', 'Greece')],
      'Its message was used by Spain and Greece.'
    ],
    [
      'gives the choice of the agents that used its message and chose differently',
      [link('Italy', 'Spain', other), link('Italy', 'Greece', other)],
      'Spain and Greece used its message, but chose: Repair the year.'
    ],
    [
      'compares it with one agent that used its message and chose differently',
      [link('Italy', 'Spain', other)],
      'Spain used its message, but chose: Repair the year. Compare'
    ],
    [
      'gives the choice of an agent that disagrees with its message',
      [link('Italy', 'Spain', { ...other, disagrees: true })],
      'Spain says that its rule does not fit, and chose: Repair the year. Compare'
    ],
    [
      'names the agents that disagree with its message',
      [link('Italy', 'Spain', { kind: 'does not fit', disagrees: true })],
      'Spain says that its rule does not fit.'
    ]
  ])('%s', (_, links, line) => {
    expect(draw(links)).toEqual([line]);
  });

  it('have one line for each choice of the agents that used its message', () => {
    const differences = [{ from: 'Leave the year as it is', to: 'Blank it' }];
    const lines = draw([
      link('Italy', 'Spain', other),
      link('Italy', 'Greece', { ...other, differences })
    ]);
    expect(lines).toHaveLength(2);
  });

  describe('of a question with several choices', () => {
    const of = (choice: string): Partial<ILink> => ({
      ...other,
      differences: [{ choice, from: 'No', to: 'Yes' }]
    });
    const several: Partial<ILink> = {
      ...other,
      differences: ['Is 2015 wrong?', 'Is 2016 wrong?'].map(choice => ({
        choice,
        from: 'No',
        to: 'Yes'
      }))
    };

    it('name the choice', () => {
      const own = link('Greece', 'Italy', of('Is 2015 wrong?'));
      expect(draw([own], { hasChoices: true })).toEqual([
        'Used the message of Greece, but Greece chose: No (for "Is 2015 wrong?"). Compare'
      ]);
    });

    it.each<[string, ILink[], string]>([
      [
        'of the agent whose message it used',
        [link('Greece', 'Italy', several)],
        'Used the message of Greece, but chose differently. Compare'
      ],
      [
        'of the agent that it disagrees with',
        [link('Greece', 'Italy', { ...several, disagrees: true })],
        'Says that the rule of Greece does not fit, and chose differently. Compare'
      ],
      [
        'of the agents that used its message',
        [link('Italy', 'Spain', several), link('Italy', 'Greece', several)],
        'Spain and Greece used its message, but chose differently.'
      ],
      [
        'of an agent that disagrees with its message',
        [link('Italy', 'Spain', { ...several, disagrees: true })],
        'Spain says that its rule does not fit, and chose differently. Compare'
      ]
    ])('leave out the choices %s when several differ', (_, links, line) => {
      expect(draw(links, { hasChoices: true })).toEqual([line]);
    });

    it('keep the agents of two choices apart', () => {
      const users = [
        link('Italy', 'Spain', of('Is 2015 wrong?')),
        link('Italy', 'Greece', of('Is 2016 wrong?'))
      ];
      expect(draw(users, { hasChoices: true })).toHaveLength(2);
    });
  });

  it('are not there without a link to another agent', () => {
    draw([link('Greece', 'Spain')]);
    expect(host.childElementCount).toBe(0);
  });

  it('leave out an agent that had the task before', () => {
    draw([link('Greece', 'Italy', { isEarlier: true })]);
    expect(host.childElementCount).toBe(0);
  });

  it('compare the agent with one whose message it used', () => {
    const onCompare = jest.fn();
    const own = link('Greece', 'Italy', other);
    draw([own], { onCompare });
    const button = host.querySelector<HTMLElement>(
      '[aria-label="Compare Greece and Italy"]'
    );
    act(() => button!.click());
    expect(onCompare).toHaveBeenCalledWith(own);
  });

  it('show the invisible characters of a name as text', () => {
    const name = `Gre${String.fromCharCode(0x200b)}ece`;
    expect(draw([link(name, 'Italy')])[0]).toContain('Gre\\u200bece');
  });

  it('count the names after the first ones', () => {
    const names = Array.from({ length: 12 }, (_, i) => `class ${i + 1}`);
    act(() =>
      root.render(
        <TaskNames names={names} onChoose={() => undefined} trans={trans} />
      )
    );
    expect(host.textContent).toMatch(/class 7 and 5 others$/);
  });
});
