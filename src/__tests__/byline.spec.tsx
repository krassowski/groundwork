import { nullTranslator } from '@jupyterlab/translation';
import * as React from 'react';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import type { IBylineProps } from '../byline';
import { Byline } from '../byline';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('Byline', () => {
  const trans = nullTranslator.load('whybook_groundwork');
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
  });

  function draw(props: Partial<IBylineProps>): Element | null {
    act(() =>
      root.render(<Byline question="How long?" trans={trans} {...props} />)
    );
    return host.querySelector('.groundwork-ai-mark');
  }

  it('shows a label on an answer of an agent', () => {
    expect(draw({ agent: 'Claude' })?.textContent).toBe('AI');
  });

  it('names the agent in the tooltip of the label', () => {
    expect(draw({ agent: 'Claude' })?.getAttribute('title')).toBe(
      'Written by Claude'
    );
  });

  it('names the agent for a screen reader', () => {
    expect(draw({ agent: 'Claude' })?.getAttribute('aria-label')).toBe(
      'Written by Claude'
    );
  });

  it('shows no label without an agent', () => {
    expect(draw({})).toBeNull();
  });
});
