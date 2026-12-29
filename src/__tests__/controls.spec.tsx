import { nullTranslator } from '@jupyterlab/translation';
import * as React from 'react';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import type { IShownFact } from '../cells';
import type { IAssumptionControlsProps, IOptionChoice } from '../controls';
import { AssumptionControls, Marked } from '../controls';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const trans = nullTranslator.load('whybook_groundwork');

const minutes: IOptionChoice = {
  text: 'in minutes',
  edits: [],
  noCode: false,
  blocked: null
};
const hours: IOptionChoice = {
  text: 'in hours',
  edits: [{ find: 'wait', replace: 'wait * 60' }],
  noCode: false,
  blocked: null
};
const days: IOptionChoice = {
  text: 'in days',
  edits: [{ find: 'wait', replace: 'wait * 1440' }],
  noCode: false,
  blocked: 'You changed the code that this option changes.'
};
const unknown: IOptionChoice = {
  text: 'each has its own',
  edits: [],
  noCode: true,
  blocked: null
};

const fact: IShownFact = {
  line: 'in minutes: False (3 are below 1)',
  text: '3 are below 1',
  against: true,
  kept: false
};

describe('controls', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const draw = (props: Partial<IAssumptionControlsProps>): void => {
    act(() =>
      root.render(
        <AssumptionControls
          label="in minutes"
          options={[minutes, hours, days, unknown]}
          used={0}
          running={false}
          needsCellsAbove={async () => false}
          onTake={() => undefined}
          agent={null}
          onAsk={async () => true}
          trans={trans}
          {...props}
        />
      )
    );
  };

  const click = async (selector: string): Promise<void> => {
    await act(async () => host.querySelector<HTMLElement>(selector)!.click());
  };

  const radios = (): HTMLButtonElement[] => [
    ...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')
  ];

  it('shows the marks of Markdown in the text of an agent', () => {
    act(() => root.render(<Marked text="*TP53* in `rna` is **high** <b>" />));
    expect(host.innerHTML).toBe(
      '<em>TP53</em> in <code>rna</code> is <strong>high</strong> &lt;b&gt;'
    );
  });

  describe('AssumptionControls', () => {
    it('hides the options at first', () => {
      draw({});
      expect([host.textContent, radios()]).toEqual(['Change', []]);
    });

    it('has no button for the options when there is one option', () => {
      draw({ options: [minutes] });
      expect(host.querySelector('button')).toBeNull();
    });

    it('names what the icon is about in a tooltip', () => {
      draw({ icon: 'unit' });
      expect(host.querySelector('[title="Units"] svg')).not.toBeNull();
    });

    it('marks the option in use', async () => {
      draw({ used: 1 });
      await click('button');
      expect(radios().map(each => each.getAttribute('aria-checked'))).toEqual([
        'false',
        'true',
        'false'
      ]);
    });

    it('takes the option that the person chooses', async () => {
      const onTake = jest.fn();
      draw({ onTake });
      await click('button');
      await click('[aria-checked="false"]');
      expect(onTake).toHaveBeenCalledWith(1);
    });

    it('does not choose an option when an arrow moves the focus', async () => {
      const onTake = jest.fn();
      draw({ onTake });
      await click('button');
      radios()[0].focus();
      act(() => {
        const init = { key: 'ArrowDown', bubbles: true };
        radios()[0].dispatchEvent(new KeyboardEvent('keydown', init));
      });
      expect([document.activeElement, onTake.mock.calls]).toEqual([
        radios()[1],
        []
      ]);
    });

    it('tells why an option cannot be chosen', async () => {
      draw({});
      await click('button');
      expect(radios()[2].disabled).toBe(true);
      expect(host.textContent).toContain(days.blocked);
    });

    it('takes no option while the answer runs', async () => {
      draw({ running: true });
      await click('button');
      expect(radios().every(radio => radio.disabled)).toBe(true);
    });

    it('shows the code that an option changes', async () => {
      draw({});
      await click('button');
      expect(host.querySelector('pre')!.textContent).toBe('wait\nwait * 60');
    });

    it('shows the changed code of an option that is taken', () => {
      draw({ used: 1 });
      expect(host.querySelector('ins')!.textContent).toBe('wait * 60');
    });

    it('hides the options once the person has chosen one', async () => {
      draw({});
      await click('button');
      await click('[aria-checked="false"]');
      expect(radios()).toEqual([]);
    });

    it('does not tell what another choice does when no other option has code', async () => {
      draw({ options: [minutes, unknown] });
      await click('button');
      expect(host.textContent).not.toContain('Choosing another option');
    });

    it('copies a request for an option without code', async () => {
      const onAsk = jest.fn(async () => true);
      draw({ onAsk });
      await click('button');
      await click('.groundwork-no-code button');
      expect(onAsk).toHaveBeenCalledWith('each has its own');
      expect(host.textContent).toContain('Copied');
    });

    describe('with words of the person', () => {
      const askInSeconds = async (
        onAsk: IAssumptionControlsProps['onAsk']
      ): Promise<void> => {
        draw({ agent: 'Claude', onAsk });
        await click('button');
        const field = host.querySelector('input')!;
        const { set } = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value'
        )!;
        act(() => {
          set!.call(field, 'in seconds');
          field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await click('.groundwork-own-option button');
      };

      it('sends them to the agent', async () => {
        const onAsk = jest.fn(async () => true);
        await askInSeconds(onAsk);
        expect(onAsk).toHaveBeenCalledWith('in seconds');
      });

      it('keeps them in the field when no agent got them', async () => {
        await askInSeconds(async () => false);
        expect(host.querySelector('input')?.value).toBe('in seconds');
      });
    });

    it('lets the person keep an assumption when the data disagree', async () => {
      const onKeep = jest.fn();
      draw({ fact, onKeep });
      await click('.groundwork-against button');
      expect(onKeep).toHaveBeenCalled();
    });

    it.each([
      ['the data disagree: 3 are below 1', fact],
      ['3 are below 1', { ...fact, against: false }],
      ['the data disagree', { ...fact, text: '' }]
    ])('starts with "(%s)"', (words, shown) => {
      draw({ fact: shown });
      expect(host.textContent!.startsWith(` (${words})`)).toBe(true);
    });

    it('has no numbers before the person chooses', () => {
      draw({ used: null, choosing: true, fact });
      expect(host.textContent).not.toContain('3 are below 1');
    });

    it('offers a changed option to the answers with the same choice', async () => {
      const onTakeInOthers = jest.fn();
      draw({ used: 1, others: 2, onTakeInOthers });
      await click('.groundwork-others button');
      expect(host.textContent).toContain('2 other answers');
      expect(onTakeInOthers).toHaveBeenCalled();
    });

    it('does not show what the agent chose before the person chooses', () => {
      draw({ used: null, choosing: true, agent: null });
      expect([
        host.textContent!.startsWith('Not chosen yet'),
        host.querySelector('del'),
        host.querySelector('[aria-checked="true"]')
      ]).toEqual([true, null, null]);
    });

    it('fills the field with the words that gave no new answer', async () => {
      draw({ agent: 'Codex', draft: 'in seconds' });
      await click('button');
      expect(host.querySelector('input')!.value).toBe('in seconds');
    });

    it('tells that another choice runs the cells above', async () => {
      draw({ needsCellsAbove: async () => true });
      await click('button');
      expect(host.textContent).toContain('together with the cells above');
    });
  });
});
