import type { TranslationBundle } from '@jupyterlab/translation';
import * as React from 'react';

import { LinkButton } from './controls';
import type { Asked } from './format';

export interface IBylineProps {
  question: string;
  agent?: string;
  asked?: Asked;
  /** A question that the person sent and that got no answer. */
  draft?: string;
  /** Settles with false when no agent got the question. */
  onChange?: (question: string) => Promise<boolean>;
  trans: TranslationBundle;
}

export function Byline(props: IBylineProps): JSX.Element {
  const { question, agent, asked, draft, onChange, trans } = props;
  const [text, setText] = React.useState<string | null>(null);
  if (text !== null && onChange) {
    const send = (): void => {
      const changed = text.trim();
      if (changed) {
        void onChange(changed).then(isSent => isSent && setText(null));
      }
    };
    return (
      <span className="groundwork-edit-question">
        <input
          type="text"
          className="jp-mod-styled"
          value={text}
          aria-label={trans.__('Question')}
          autoFocus
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              send();
            } else if (event.key === 'Escape') {
              setText(null);
            }
          }}
          data-lm-suppress-shortcuts="true"
        />
        <span>
          {trans.__('The new answer replaces this one.')}{' '}
          <LinkButton onClick={send}>{trans.__('Send')}</LinkButton>
          <LinkButton onClick={() => setText(null)}>
            {trans.__('Keep the question as it is')}
          </LinkButton>
        </span>
      </span>
    );
  }
  const words = {
    'in the chat': trans.__('Asked in the chat'),
    'outside JupyterLab': trans.__('Asked outside JupyterLab')
  };
  return (
    <>
      {onChange && (
        <span className="groundwork-on-hover">
          <LinkButton onClick={() => setText(draft ?? question)}>
            {trans.__('Edit the question')}
          </LinkButton>
        </span>
      )}
      {asked && <span>{words[asked]}</span>}
      {agent && <AiMark agent={agent} trans={trans} />}
    </>
  );
}

/** Whybook has the same label beside what a model wrote. */
function AiMark(props: {
  agent: string;
  trans: TranslationBundle;
}): JSX.Element {
  const { agent, trans } = props;
  const words = trans.__('Written by %1', agent);
  return (
    <span
      className="groundwork-ai-mark"
      role="img"
      title={words}
      aria-label={words}
    >
      {trans.__('AI')}
    </span>
  );
}
