import { PathExt } from '@jupyterlab/coreutils';
import type { TranslationBundle } from '@jupyterlab/translation';
import { caretRightIcon, ReactWidget } from '@jupyterlab/ui-components';
import type { Message } from '@lumino/messaging';
import type { ISignal } from '@lumino/signaling';
import * as React from 'react';

import type { AgentState, IAgentRow } from './agents';
import { duration, questionsOf, STATES } from './agents';
import type { IAnswersListProps } from './answersList';
import { AnswersList } from './answersList';
import type { IActivity } from './format';
import { answerKey, shownCode } from './format';
import { agentsIcon } from './icons';
import type { IFolderAnswer } from './folderAnswers';
import { stuckReasons } from './stuck';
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
  /** Shows the agents of the question of a task over time. */
  onShowOverTime: (row: IAgentRow) => void;
  loadAnswers: () => Promise<IFolderAnswer[]>;
  onShowAnswer: IAnswersListProps['onShow'];
  onUseOption: IAnswersListProps['onUseOption'];
  onWriteSummary: IAnswersListProps['onWriteSummary'];
  trans: TranslationBundle;
}

type PanelTab = 'agents' | 'answers';

export class AgentsPanel extends ReactWidget {
  constructor(private _options: IAgentsPanelOptions) {
    super();
    const { changed, trans } = _options;
    this.id = 'groundwork-agents';
    this.title.icon = agentsIcon;
    this.title.caption = trans.__('Agents and Answers');
    this.addClass('groundwork-agents');
    changed.connect(this._onChange, this);
  }

  dispose(): void {
    if (!this.isDisposed) {
      this._options.changed.disconnect(this._onChange, this);
      super.dispose();
    }
  }

  /** Shows the agents, also after the person looked at the answers. */
  showAgents(): void {
    this._show('agents');
  }

  protected render(): JSX.Element {
    return (
      <Lists
        {...this._options}
        tab={this._tab}
        onTab={tab => this._show(tab)}
      />
    );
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

  private _show(tab: PanelTab): void {
    this._tab = tab;
    this.update();
  }

  private _tab: PanelTab = 'agents';
}

function Lists(
  props: IAgentsPanelOptions & {
    tab: PanelTab;
    onTab: (tab: PanelTab) => void;
  }
): JSX.Element {
  const { tab, onTab, trans } = props;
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
            onClick={() => onTab(id)}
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
  const questions = questionsOf(rows);
  const [now, setNow] = React.useState(Date.now());
  const [closed, setClosed] = React.useState<AgentState[]>(['done']);
  const isBusy = rows.some(row => row.state === 'working');
  React.useEffect(() => {
    if (!isBusy) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isBusy]);

  const titles: Record<AgentState, string> = {
    asks: trans.__('Need your answer'),
    stuck: trans.__('Stuck'),
    working: trans.__('Working'),
    critical: trans.__('Done, critical'),
    look: trans.__('Done, need a look'),
    stopped: trans.__('Stopped by you'),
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
      {questions.length > 0 && (
        <section>
          <h3 className="groundwork-agents-heading">
            {trans.__('Agents over time')}
          </h3>
          <ul className="groundwork-progress-list">
            {questions.map(tasks => (
              <QuestionRow
                {...props}
                key={answerKey(tasks[0].notebook, tasks[0].id)}
                tasks={tasks}
              />
            ))}
          </ul>
        </section>
      )}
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
            {isOpen &&
              state === 'stuck' &&
              stuckReasons(own, trans).map(([why]) => <p key={why}>{why}</p>)}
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

/** The states of a task, in the order of the parts of the bar. */
const BAR: AgentState[] = [
  'done',
  'look',
  'critical',
  'working',
  'stuck',
  'stopped',
  'waiting'
];

/** Opens the tab with the agents of a question. */
function QuestionRow(
  props: IAgentsPanelOptions & { tasks: IAgentRow[] }
): JSX.Element {
  const { tasks, onShowOverTime, trans } = props;
  const [first] = tasks;
  const { notebook } = first;
  const question = shownCode(first.question!);
  const count = (...states: AgentState[]): number =>
    tasks.filter(({ state }) => states.includes(state)).length;
  const stuck = count('stuck');
  return (
    <li>
      <button
        type="button"
        className="groundwork-progress"
        title={trans.__(
          'Show the agents for "%1" in %2 over time',
          question,
          notebook
        )}
        onClick={() => onShowOverTime(first)}
      >
        <agentsIcon.react tag="span" />
        <span className="groundwork-progress-question">{question}</span>
        <caretRightIcon.react tag="span" className="groundwork-caret" />
        <span className="groundwork-progress-bar">
          {BAR.filter(state => count(state) > 0).map(state => (
            <span
              key={state}
              data-state={state}
              style={{ flexGrow: count(state) }}
            />
          ))}
        </span>
        <span className="groundwork-progress-about">
          <span>{PathExt.basename(notebook)}</span>
          <span>
            {trans.__(
              '%1 of %2 done',
              count('done', 'look', 'critical'),
              tasks.length
            )}
            {stuck > 0 && (
              <>
                {' · '}
                <span className="groundwork-stuck">
                  {trans.__('%1 stuck', stuck)}
                </span>
              </>
            )}
          </span>
        </span>
      </button>
    </li>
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
    <li
      className={`groundwork-agent${row.task === undefined ? '' : ' groundwork-task-row'}`}
      data-state={state}
      data-notebook={row.notebook}
      data-question={row.id}
    >
      <button
        type="button"
        className="groundwork-agent-main"
        data-task={row.task}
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
