import './silenceYjsWarning';

import { nullTranslator } from '@jupyterlab/translation';
import { Signal } from '@lumino/signaling';
import { act } from 'react';

import { findAnswer } from '../cells';
import { insertPrompt, markSent, writeEnded } from '../prompt';
import { PromptView } from '../promptView';
import { FakePanel } from './fakes';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('PromptView', () => {
  let files: string[];
  let hasChat: boolean;
  let node: HTMLElement;
  let panel: FakePanel;
  let view: PromptView;

  const show = async (
    cell?: string,
    change: (id: string) => void = () => undefined
  ): Promise<string> => {
    const id = insertPrompt(panel.notebook, 0, { cell }, 'How long?');
    change(id);
    const { panel: notebookPanel } = panel;
    const prompts = {
      chats: {
        agentOf: () => 'Claude',
        hasChat: () => hasChat,
        state: () => null
      },
      dataFiles: async () => files,
      follow: () => undefined,
      isSending: () => false,
      problem: () => null
    };
    view = new PromptView(
      {
        node,
        ready: new Promise(() => undefined),
        renderedChanged: new Signal<object, boolean>({}),
        toggleClass: () => undefined,
        removeClass: () => undefined
      } as any,
      notebookPanel,
      {
        answers: { stop: () => undefined },
        prompts: prompts as any,
        goTo: () => undefined,
        trans: nullTranslator.load('whybook_groundwork')
      }
    );
    await act(async () => view.update(findAnswer(panel.notebook, id)!));
    return node.textContent!;
  };

  beforeEach(() => {
    files = [];
    hasChat = true;
    panel = new FakePanel();
    node = document.createElement('div');
    node.innerHTML = '<div class="jp-InputArea"></div>';
  });

  afterEach(async () => {
    await act(async () => view.dispose());
  });

  const addCode = (): string =>
    panel.notebook.insertCell(0, { cell_type: 'code', source: 'crashes' }).id;

  it('adds no words for a question about the whole notebook', async () => {
    addCode();
    expect(await show()).toBe('Send to ClaudeShift+Enter');
  });

  it('adds no words in a folder without data', async () => {
    expect(await show()).toBe('Send to ClaudeShift+Enter');
  });

  it('names the cell that the question is about', async () => {
    const cell = addCode();
    expect(await show(cell)).toContain('About the cell crashes');
  });

  it('offers the data files in an empty notebook', async () => {
    files = ['crashes.csv'];
    expect(await show()).toContain('Start from crashes.csv');
  });

  describe('after the question was sent', () => {
    const showSent = (end: (id: string) => void = () => undefined) =>
      show(undefined, id => {
        markSent(panel.notebook, id, 'Claude');
        end(id);
      });

    it('tells that the agent has not answered', async () => {
      expect(await showSent()).toContain('Claude has not answered this');
    });

    it('does not tell that when the chat is not open', async () => {
      hasChat = false;
      expect(await showSent()).toContain('Open the chat to see if it is still');
    });

    it('tells that no page was open for the agent', async () => {
      const end = (id: string): void =>
        writeEnded(panel.notebook, id, { words: '', ending: 'closed' });
      expect(await showSent(end)).toContain('JupyterLab was closed or offline');
    });
  });
});
