import type { TranslationBundle } from '@jupyterlab/translation';
import * as React from 'react';

import type { Chats, IPermission, SentState } from './chat';
import { LinkButton } from './controls';
import { shownCode } from './format';

/** Agents of Jupyter AI, with the command that installs each one. */
const AGENTS = [
  ['Claude', 'npm install -g @agentclientprotocol/claude-agent-acp'],
  ['Codex', 'npm install -g @agentclientprotocol/codex-acp'],
  ['Pi', 'npm install -g pi-acp @earendil-works/pi-coding-agent']
];
const JUPYTER_AI_DOCS = 'https://jupyter-ai.readthedocs.io/';

export function Problem(props: {
  text: string;
  trans: TranslationBundle;
}): JSX.Element {
  const { text, trans } = props;
  return (
    <div className="groundwork-problem" role="alert">
      {text === 'no agent' ? (
        <>
          {trans.__(
            'Jupyter AI found no agent on this computer. Install one, sign in to it in a terminal, and start JupyterLab again:'
          )}
          <dl className="groundwork-install">
            {AGENTS.map(([name, command]) => (
              <React.Fragment key={name}>
                <dt>{name}</dt>
                <dd>
                  <code>{command}</code>
                </dd>
              </React.Fragment>
            ))}
          </dl>
          <a href={JUPYTER_AI_DOCS} target="_blank" rel="noopener noreferrer">
            {trans.__('Other agents, such as Copilot, Goose and OpenCode')}
          </a>
        </>
      ) : (
        text
      )}
    </div>
  );
}

export interface IProgressProps {
  state: SentState;
  agent: string;
  chats: Pick<Chats, 'open' | 'answer'>;
  /** Whether the agent works on an answer that is already in the notebook. */
  replaces?: boolean;
  /** What the person asked, when the notebook does not show it. */
  words?: string;
  /** Replaces "is working on this". */
  doing?: string;
  path: string;
  onGoTo: (id: string) => void;
  /** For a question that the agent has not started. */
  onCancel: () => void;
  onStop: () => void;
  /** By default, only the agent of the chat stops. */
  stopsAll?: boolean;
  trans: TranslationBundle;
}

export function Progress(props: IProgressProps): JSX.Element {
  const { words, trans } = props;
  return (
    <>
      {words && (
        <div className="groundwork-note">{trans.__('Asked: %1', words)}</div>
      )}
      <State {...props} />
    </>
  );
}

function State(props: IProgressProps): JSX.Element {
  const { state, agent, chats, path, onGoTo, onCancel, onStop, trans } = props;
  const chat = (
    <LinkButton onClick={() => void chats.open(path)}>
      {trans.__('Open the chat')}
    </LinkButton>
  );
  if (state.kind === 'permission') {
    return (
      <Permission
        agent={agent}
        permission={state.permission}
        replaces={props.replaces}
        onAnswer={option => void chats.answer(state.permission, option)}
        chat={chat}
        trans={trans}
      />
    );
  }
  if (state.kind === 'working') {
    return (
      <div className="groundwork-prompt-line" role="status">
        <span className="groundwork-working">
          {props.doing ?? trans.__('%1 is working on this.', agent)}
        </span>
        <span>
          {chat}
          <LinkButton onClick={onStop}>
            {props.stopsAll ? trans.__('Stop all agents') : trans.__('Stop')}
          </LinkButton>
        </span>
      </div>
    );
  }
  if (state.kind === 'stopping') {
    return (
      <div className="groundwork-prompt-line" role="status">
        <span>{trans.__('Stopping. %1 has not finished yet.', agent)}</span>
        <span>{chat}</span>
      </div>
    );
  }
  const { asks, before } = state;
  return (
    <div className="groundwork-prompt-line" role="status">
      <span>
        {!asks
          ? trans.__('Waiting for %1 to finish the previous question.', agent)
          : before
            ? trans.__('%1 needs an answer from you first.', agent)
            : trans.__('%1 needs an answer from you in the chat.', agent)}
      </span>
      <span>
        {before ? (
          <LinkButton onClick={() => onGoTo(before)}>
            {trans.__('Go to it')}
          </LinkButton>
        ) : (
          chat
        )}
        <LinkButton onClick={onCancel}>{trans.__('Cancel')}</LinkButton>
      </span>
    </div>
  );
}

function Permission(props: {
  agent: string;
  permission: IPermission;
  replaces?: boolean;
  onAnswer: (option: string) => void;
  chat: JSX.Element;
  trans: TranslationBundle;
}): JSX.Element {
  const { agent, permission, replaces, onAnswer, chat, trans } = props;
  const { cells, input, options, otherOptions, text, title } = permission;
  const isCode = input !== null && !input.startsWith('{');
  return (
    <div className="groundwork-permission" role="alert">
      <div>
        {cells && replaces
          ? trans.__('%1 wants to replace this answer and run it.', agent)
          : cells
            ? trans._n(
                '%2 wants to add %1 code cell here and run it.',
                '%2 wants to add %1 code cells here and run them.',
                cells.length,
                agent
              )
            : trans.__('%1 wants to use: %2', agent, title)}
      </div>
      {(cells || input) && (
        <details>
          <summary>
            {cells || isCode
              ? trans.__('Show the code')
              : trans.__('Show what it sends')}
          </summary>
          <pre>{shownCode(cells?.join('\n\n') ?? input ?? '')}</pre>
          {otherOptions.length > 0 && (
            <>
              <div>
                {trans.__('Changes to the code for the other options:')}
              </div>
              <pre>{shownCode(otherOptions.join('\n\n'))}</pre>
            </>
          )}
          {text.length > 0 && (
            <>
              <div>{trans.__('Text cells:')}</div>
              <pre>{shownCode(text.join('\n\n'))}</pre>
            </>
          )}
        </details>
      )}
      <div className="groundwork-buttons">
        {options.map(({ id, name }) => (
          <button
            type="button"
            key={id}
            className="jp-mod-styled jp-mod-minimal"
            onClick={() => onAnswer(id)}
            data-lm-suppress-shortcuts="true"
          >
            {name}
          </button>
        ))}
        {chat}
      </div>
    </div>
  );
}
