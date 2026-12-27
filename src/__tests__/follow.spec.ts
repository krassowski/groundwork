import './silenceYjsWarning';

import { writeAnswer } from '../cells';
import { followAnswer, renderQuestion } from '../follow';
import { FakePanel } from './fakes';

describe('renderQuestion', () => {
  it('renders a changed text without waiting', () => {
    const panel = new FakePanel();
    writeAnswer(panel.notebook, {
      question: 'How long?',
      cells: [],
      record: { id: 'a', assumes: [] },
      fold: true
    });
    const [cell] = panel.content.widgets;
    const update = jest.fn();
    Object.assign(cell, { rendered: true, update });
    renderQuestion(panel.panel, 'a');
    expect(update).toHaveBeenCalled();
  });
});

describe('followAnswer', () => {
  let node: HTMLElement;
  let scrolls: number[];
  let showButton: jest.Mock;
  let panel: any;
  let end: () => void;
  let finished: Promise<void>;

  const write = (id: string): void => {
    writeAnswer(panel.content.model.sharedModel, {
      question: `Question ${id}?`,
      cells: ['1'],
      record: { id, assumes: [] },
      fold: true
    });
  };

  beforeEach(() => {
    node = document.createElement('div');
    scrolls = [];
    showButton = jest.fn();
    const content = {
      model: { sharedModel: new FakePanel().notebook },
      mode: 'command',
      activeCell: { model: { id: 'typed' } },
      scrollToItem: async (index: number) => {
        scrolls.push(index);
      }
    };
    panel = { node, content, isVisible: true };
    finished = new Promise(resolve => {
      end = resolve;
    });
    write('a');
    write('b');
  });

  it('shows the question again when the code has ended', async () => {
    const followed = followAnswer(panel, 'b', finished, showButton);
    end();
    await followed;
    expect(scrolls).toEqual([2, 2]);
  });

  it('stays where the person scrolled meanwhile', async () => {
    const followed = followAnswer(panel, 'b', finished, showButton);
    node.dispatchEvent(new Event('wheel'));
    end();
    await followed;
    expect(scrolls).toEqual([2]);
  });

  it('does not scroll while the person types', async () => {
    const input = document.createElement('input');
    node.append(input);
    document.body.append(node);
    input.focus();
    panel.content.mode = 'edit';
    window.dispatchEvent(new Event('keydown'));
    end();
    await followAnswer(panel, 'b', finished, showButton);
    node.remove();
    expect(scrolls).toEqual([]);
    expect(showButton).toHaveBeenCalled();
  });

  it('shows the answer when the cursor has been idle for a while', async () => {
    const input = document.createElement('input');
    node.append(input);
    document.body.append(node);
    input.focus();
    panel.content.mode = 'edit';
    window.dispatchEvent(new Event('keydown'));
    const now = performance.now();
    const clock = jest.spyOn(performance, 'now').mockReturnValue(now + 60_000);
    end();
    await followAnswer(panel, 'b', finished, showButton);
    clock.mockRestore();
    node.remove();
    expect(scrolls).toEqual([2, 2]);
  });

  it('follows only the newest answer', async () => {
    const first = followAnswer(panel, 'a', finished, showButton);
    const second = followAnswer(panel, 'b', finished, showButton);
    end();
    await Promise.all([first, second]);
    expect(scrolls).toEqual([0, 2, 2]);
  });
});
