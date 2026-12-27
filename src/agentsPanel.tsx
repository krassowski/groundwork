import type { TranslationBundle } from '@jupyterlab/translation';
import { ReactWidget } from '@jupyterlab/ui-components';
import type { Message } from '@lumino/messaging';
import type { ISignal } from '@lumino/signaling';
import * as React from 'react';

import type { AgentState, IAgentRow } from './agents';
import { duration, STATES } from './agents';
import type { IAnswersListProps } from './answersList';
import { AnswersList } from './answersList';
import type { IActivity } from './format';
import { answerKey } from './format';
import { agentsIcon } from './icons';
import type { IFolderAnswer } from './folderAnswers';
import { throttled } from './throttled';

/** A copy of a notebook has the same IDs. */
function isSameQuestion(
  before: IAgentRow | undefined,
  { id, notebook }: IAgentRow
): boolean {
  return before?.id === id && before.notebook === notebook;
}

export interface IAgentsPanelOptions {
  /** Whether Jupyter AI is not installed. */
  isChatMissing: () => boolean;
  rows: () => IAgentRow[];
  changed: ISignal<unknown, void>;
  onShow: (row: IAgentRow) => void;
  onOpen: (row: IAgentRow) => void;
  loadAnswers: () => Promise<IFolderAnswer[]>;
  onShowAnswer: IAnswersListProps['onShow'];
  onUseOption: IAnswersListProps['onUseOption'];
  onWriteSummary: IAnswersListProps['onWriteSummary'];
  trans: TranslationBundle;
}

export class AgentsPanel extends ReactWidget {
  constructor(private _options: IAgentsPanelOptions) {
    super();
    const { changed, trans } = _options;
    this.id = 'groundwork-agents';
    this.title.icon = agentsIcon;
    this.title.caption = trans.__('Agents');
    this.addClass('groundwork-agents');
    changed.connect(this._onChange, this);
  }

  dispose(): void {
    if (!this.isDisposed) {
      this._options.changed.disconnect(this._onChange, this);
      super.dispose();
    }
  }

  protected render(): JSX.Element {
    return <Lists {...this._options} />;
  }

  protected onAfterShow(msg: Message): void {
    super.onAfterShow(msg);
    this.update();
  }

  private _onChange(): void {
    if (this.isVisible) {
      this.update();
    }
  }
}

function Lists(props: IAgentsPanelOptions): JSX.Element {
  const { trans } = props;
  const [tab, setTab] = React.useState<'agents' | 'answers'>('agents');
  const tabs = [
    { id: 'agents' as const, title: trans.__('Agents') },
    { id: 'answers' as const, title: trans.__('Answers') }
  ];
  return (
    <>
      <div className="groundwork-tabs" role="tablist">
        {tabs.map(({ id, title }) => (
          <button
            type="button"
            role="tab"
            key={id}
            aria-selected={id === tab}
            onClick={() => setTab(id)}
          >
            {title}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === 'agents' ? <AgentsList {...props} /> : <Answers {...props} />}
      </div>
    </>
  );
}

function Answers(props: IAgentsPanelOptions): JSX.Element {
  const { loadAnswers, changed, onShowAnswer } = props;
  const [answers, setAnswers] = React.useState<IFolderAnswer[] | null>(null);
  React.useEffect(() => {
    let isShown = true;
    const read = async (): Promise<void> => {
      try {
        const found = await loadAnswers();
        if (isShown) {
          setAnswers(found);
        }
      } catch (reason) {
        console.error('The answers of the folder were not read.', reason);
      }
    };
    const reader = throttled(read, 1000);
    const readAgain = (): void => {
      // The throttler rejects the calls that wait when it is disposed.
      reader.invoke().catch(() => undefined);
    };
    void read();
    changed.connect(readAgain);
    return () => {
      isShown = false;
      changed.disconnect(readAgain);
      reader.dispose();
    };
  }, []);
  return <AnswersList {...props} answers={answers} onShow={onShowAnswer} />;
}

export function AgentsList(props: IAgentsPanelOptions): JSX.Element {
  const { isChatMissing, rows: read, trans } = props;
  const rows = read();
  const [now, setNow] = React.useState(Date.now());
  const [closed, setClosed] = React.useState<AgentState[]>(['done']);
  const isBusy = rows.some(
    row => row.state === 'working' || row.state === 'silent'
  );
  React.useEffect(() => {
    if (!isBusy) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isBusy]);

  const titles: Record<AgentState, string> = {
    asks: trans.__('Need your answer'),
    silent: trans.__('No activity for 10 minutes'),
    working: trans.__('Working'),
    look: trans.__('Done, need a look'),
    waiting: trans.__('Waiting for an agent'),
    done: trans.__('Done')
  };
  if (rows.length === 0) {
    return (
      <div className="groundwork-agents-empty">
        <p>
          {trans.__(
            'No agents yet. They appear here when you ask a question in a notebook, or when an agent splits a question into tasks.'
          )}
        </p>
        {isChatMissing() && (
          <p>
            {trans.__(
              'To ask a question in a notebook, install Jupyter AI with %1 and start JupyterLab again. An agent in a terminal needs no Jupyter AI.',
              'pip install "whybook-groundwork[chat]"'
            )}
          </p>
        )}
      </div>
    );
  }
  return (
    <>
      {STATES.map(state => {
        const own = rows.filter(row => row.state === state);
        const isOpen = !closed.includes(state);
        return own.length === 0 ? null : (
          <section key={state}>
            <button
              type="button"
              className="groundwork-agents-title"
              aria-expanded={isOpen}
              onClick={() =>
                setClosed(
                  isOpen
                    ? [...closed, state]
                    : closed.filter(each => each !== state)
                )
              }
            >
              {titles[state]} <span>{own.length}</span>
            </button>
            {isOpen && (
              <ul>
                {own.map((row, i) => (
                  <React.Fragment key={answerKey(row.notebook, row.key)}>
                    {row.question && !isSameQuestion(own[i - 1], row) && (
                      <li className="groundwork-agents-question">
                        {row.question}
                      </li>
                    )}
                    <AgentRow {...props} row={row} now={now} />
                  </React.Fragment>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}

function AgentRow(
  props: IAgentsPanelOptions & { row: IAgentRow; now: number }
): JSX.Element {
  const { row, now, onShow, onOpen, trans } = props;
  const { started, ended, state } = row;
  const took =
    started === undefined || state === 'waiting'
      ? null
      : duration((ended ?? now) - started);
  const last =
    row.last && state === 'working' ? lastWords(row.last, trans) : null;
  const about = [
    ...(row.question ? [] : [row.notebook]),
    ...(row.agent ? [row.agent] : []),
    ...(last ? [last] : [])
  ].join(' · ');
  return (
    <li className="groundwork-agent" data-state={state}>
      <button
        type="button"
        className="groundwork-agent-main"
        title={trans.__('Show in %1', row.notebook)}
        onClick={() => onShow(row)}
      >
        <span className="groundwork-agent-name">{row.title}</span>
        {took && <span className="groundwork-agent-time">{took}</span>}
        {about && <span className="groundwork-agent-about">{about}</span>}
      </button>
      {row.hasNotebook && state !== 'waiting' && (
        <button
          type="button"
          className="groundwork-link"
          onClick={() => onOpen(row)}
        >
          {trans.__('Notebook')}
        </button>
      )}
    </li>
  );
}

function lastWords(last: IActivity, trans: TranslationBundle): string | null {
  switch (last.what) {
    case 'started':
      // The time next to the name shows when it started.
      return null;
    case 'wrote':
      return trans.__('wrote an answer');
    case 'tried':
      return trans.__('tried some code');
    case 'told':
      return trans.__('wrote to the other agents');
    case 'finished':
      return trans.__('gave its finding');
  }
}
