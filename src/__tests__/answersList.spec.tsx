import './silenceYjsWarning';

import { YNotebook } from '@jupyter/ydoc';
import { nullTranslator } from '@jupyterlab/translation';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { AnswersList } from '../answersList';
import { writeAnswer } from '../cells';
import type { IAnswerLink } from '../format';
import { readFolderAnswers } from '../folderAnswers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('AnswersList', () => {
  it('names both directions of a link between two answers', () => {
    const notebook = new YNotebook();
    const add = (id: string, builds_on?: IAnswerLink[]): void => {
      const record = { id, assumes: [], ...(builds_on ? { builds_on } : {}) };
      writeAnswer(notebook, { question: id, cells: ['1'], record, fold: true });
    };
    add('price');
    add('cost', [{ id: 'price', question: 'price' }]);
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() =>
      root.render(
        <AnswersList
          answers={readFolderAnswers([{ path: 'a.ipynb', notebook }])}
          onShow={() => undefined}
          onUseOption={async () => undefined}
          onWriteSummary={async () => undefined}
          trans={nullTranslator.load('whybook_groundwork')}
        />
      )
    );
    const links = [...host.querySelectorAll('[aria-pressed]')];
    const words = links.map(each => each.textContent);
    act(() => root.unmount());
    expect(words).toEqual(['1 answer builds on this', 'builds on 1 answer']);
  });
});
