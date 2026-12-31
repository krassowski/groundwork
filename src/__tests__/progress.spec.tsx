import { nullTranslator } from '@jupyterlab/translation';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { Problem } from '../progress';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('Problem', () => {
  it('installs the adapters of agents with pip', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const trans = nullTranslator.load('whybook_groundwork');
    act(() => root.render(<Problem text="no agent" trans={trans} />));
    const commands = [...host.querySelectorAll('code')].map(
      code => code.textContent
    );
    act(() => root.unmount());
    expect(commands).toEqual([
      'pip install jupyter-claude-acp',
      'pip install jupyter-codex-acp',
      'pip install jupyter-pi-acp'
    ]);
  });
});
