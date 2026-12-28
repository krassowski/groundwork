import type { MarkdownCell } from '@jupyterlab/cells';
import type { NotebookPanel } from '@jupyterlab/notebook';
import type { TranslationBundle } from '@jupyterlab/translation';
import { closeIcon } from '@jupyterlab/ui-components';
import type { IDisposable } from '@lumino/disposable';
import * as React from 'react';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import type { Answers } from './answers';
import type { IAnswer } from './cells';
import { questionRun } from './cells';
import type { SentState } from './chat';
import { LinkButton, Outputs } from './controls';
import type { ISent } from './format';
import type { Prompts } from './prompts';
import { MAX_FILES } from './prompts';
import { Problem, Progress } from './progress';
import { aboutLabel, askAboutAll, keepWords, sentTo } from './prompt';
import { stoppedMessage } from './tasks';

const PROMPT_CLASS = 'groundwork-prompt';
const EMPTY_CLASS = 'groundwork-empty';
const SENT_CLASS = 'groundwork-sent';

export interface IPromptViewOptions {
  answers: Pick<Answers, 'stop'>;
  prompts: Prompts;
  goTo: (panel: NotebookPanel, id: string) => void;
  trans: TranslationBundle;
}

/**
 * Turns a Markdown cell into a prompt cell. An extension cannot add a type of cell:
 * https://github.com/jupyterlab/jupyterlab/issues/1937
 */
export class PromptView implements IDisposable {
  constructor(
    cell: MarkdownCell,
    panel: NotebookPanel,
    options: IPromptViewOptions
  ) {
    this._cell = cell;
    this._panel = panel;
    this._options = options;
    this._host = document.createElement('div');
    this._host.className = 'groundwork-prompt-footer';
    this._root = createRoot(this._host);
    cell.renderedChanged.connect(this._onRendered, this);
    // JupyterLab creates the input of a cell when the cell comes into view.
    void cell.ready.then(() => this._answer && this.update(this._answer));
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    this._root.unmount();
    this._host.remove();
    if (!this._cell.isDisposed) {
      this._cell.renderedChanged.disconnect(this._onRendered, this);
      [PROMPT_CLASS, EMPTY_CLASS, SENT_CLASS].forEach(name =>
        this._cell.removeClass(name)
      );
    }
  }

  update(answer: IAnswer): void {
    this._answer = answer;
    if (this._isDisposed) {
      return;
    }
    const { answers, goTo, prompts, trans } = this._options;
    const { localPath } = this._panel.context;
    const { node } = this._cell;
    const sent = sentTo(answer);
    const { words } = questionRun(answer);
    this._isSent = sent !== undefined;
    this._cell.toggleClass(PROMPT_CLASS, !sent);
    this._cell.toggleClass(SENT_CLASS, !!sent);
    this._cell.toggleClass(EMPTY_CLASS, !sent && answer.question === '');
    if (this._cell.rendered !== this._isSent) {
      this._cell.rendered = this._isSent;
    }
    this._placeHint();
    // Inside the input area, the bar on the left is next to the whole question.
    const area = node.querySelector('.jp-InputArea');
    if (area && this._host.parentElement !== area) {
      area.append(this._host);
    }
    this._root.render(
      sent ? (
        <SentFooter
          sent={sent}
          state={
            words || sent.ended
              ? null
              : prompts.chats.state(answer.id, localPath)
          }
          hasChat={prompts.chats.hasChat(localPath)}
          words={words ?? null}
          problem={prompts.problem(this._panel, answer.id)}
          panel={this._panel}
          answer={answer}
          prompts={prompts}
          onGoTo={goTo}
          onStop={() => {
            answers.stop(this._panel, answer.id, stoppedMessage(answer));
            prompts.stop(this._panel, answer.id);
          }}
          trans={trans}
        />
      ) : (
        <OpenFooter
          key={answer.id}
          panel={this._panel}
          answer={answer}
          problem={prompts.problem(this._panel, answer.id)}
          prompts={prompts}
          onGoTo={goTo}
          trans={trans}
        />
      )
    );
  }

  /** "Run All Cells" also renders questions, and does not send them. */
  private _onRendered(): void {
    if (!this._isSent && this._cell.rendered) {
      this._cell.rendered = false;
    }
  }

  private _placeHint(): void {
    const { node } = this._cell;
    const { trans } = this._options;
    const area = node.querySelector<HTMLElement>('.jp-InputArea-editor');
    if (area) {
      area.dataset.hint = trans.__('Ask about your data');
    }
  }

  private _answer: IAnswer | null = null;
  private _cell: MarkdownCell;
  private _host: HTMLElement;
  private _isDisposed = false;
  private _isSent = false;
  private _options: IPromptViewOptions;
  private _panel: NotebookPanel;
  private _root: Root;
}

interface IFooterProps {
  panel: NotebookPanel;
  answer: IAnswer;
  problem: string | null;
  prompts: Prompts;
  onGoTo: (panel: NotebookPanel, id: string) => void;
  trans: TranslationBundle;
}

function OpenFooter(props: IFooterProps): JSX.Element {
  const { panel, answer, problem, prompts, trans } = props;
  const notebook = panel.content.model!.sharedModel;
  const label = aboutLabel(notebook, answer.record.prompt!);
  const isSending = prompts.isSending(panel, answer.id);
  const agent = prompts.chats.agentOf(panel.context.localPath);
  const hasCode = notebook.cells.some(
    cell => cell.cell_type === 'code' && cell.getSource().trim() !== ''
  );
  return (
    <>
      <div className="groundwork-prompt-line">
        <span>
          {label ? (
            <>
              {trans.__('About the cell')} <code>{label}</code>
              <button
                type="button"
                className="groundwork-icon"
                title={trans.__('Ask about the whole notebook')}
                aria-label={trans.__('Ask about the whole notebook')}
                onClick={() => askAboutAll(notebook, answer.id)}
                data-lm-suppress-shortcuts="true"
              >
                <closeIcon.react tag="span" />
              </button>
            </>
          ) : (
            !hasCode && <StartFrom {...props} />
          )}
        </span>
        <span className="groundwork-prompt-send">
          {isSending ? (
            <span role="status">{trans.__('Opening the chat')}</span>
          ) : (
            <LinkButton onClick={() => void prompts.send(panel, answer.id)}>
              {agent ? trans.__('Send to %1', agent) : trans.__('Send')}
              <kbd>{trans.__('Shift+Enter')}</kbd>
            </LinkButton>
          )}
        </span>
      </div>
      {problem && <Problem text={problem} trans={trans} />}
    </>
  );
}

function StartFrom(props: IFooterProps): JSX.Element | null {
  const { panel, answer, prompts, trans } = props;
  const [files, setFiles] = React.useState<string[]>([]);
  React.useEffect(() => {
    void prompts.dataFiles(panel).then(setFiles, () => setFiles([]));
  }, []);
  return files.length === 0 ? null : (
    <>
      {trans.__('Start from')}{' '}
      {files.map(file => (
        <LinkButton
          key={file}
          onClick={() => prompts.startFrom(panel, answer.id, file)}
        >
          {file}
        </LinkButton>
      ))}
      {files.length === MAX_FILES &&
        trans.__('or right-click another file in the file browser')}
    </>
  );
}

function SentFooter(
  props: IFooterProps & {
    sent: ISent;
    state: SentState | null;
    hasChat: boolean;
    words: string | null;
    onStop: () => void;
  }
): JSX.Element {
  const { panel, answer, sent, state, words, prompts, trans } = props;
  const notebook = panel.content.model!.sharedModel;
  const path = panel.context.localPath;
  const isOpen = !state && !words && !sent.ended;
  React.useEffect(() => {
    if (isOpen) {
      prompts.follow(panel, answer.id);
    }
  }, [isOpen]);
  const agent = sent.agent ?? trans.__('The agent');
  const chat = (
    <LinkButton onClick={() => void prompts.chats.open(path)}>
      {trans.__('Open the chat')}
    </LinkButton>
  );
  if (state) {
    return (
      <Progress
        state={state}
        agent={agent}
        chats={prompts.chats}
        path={path}
        onGoTo={id => props.onGoTo(panel, id)}
        onCancel={() => prompts.cancel(panel, answer.id)}
        onStop={props.onStop}
        trans={trans}
      />
    );
  }
  const again = (
    <>
      <LinkButton onClick={() => void prompts.sendAgain(panel, answer.id)}>
        {trans.__('Ask again')}
      </LinkButton>
      <LinkButton onClick={() => prompts.change(panel, answer.id)}>
        {trans.__('Edit the question')}
      </LinkButton>
    </>
  );
  if (prompts.isSending(panel, answer.id)) {
    return (
      <div className="groundwork-prompt-line">
        <span role="status">{trans.__('Opening the chat')}</span>
      </div>
    );
  }
  const ended =
    sent.ended === 'stopped'
      ? trans.__('You stopped this.')
      : sent.ended === 'rejected'
        ? trans.__('You rejected this.')
        : sent.ended === 'closed'
          ? trans.__(
              'JupyterLab was closed or offline, so %1 could not use the notebook.',
              agent
            )
          : null;
  if (words) {
    const output = {
      output_type: 'display_data',
      data: { 'text/markdown': words },
      metadata: {}
    };
    return (
      <div className="groundwork-words">
        <span className="groundwork-note">
          {ended
            ? `${ended} ${trans.__('%1 wrote in the chat:', agent)}`
            : trans.__('%1 answered in the chat:', agent)}
        </span>
        <Outputs outputs={[output]} rendermime={panel.content.rendermime} />
        {!ended && (
          <LinkButton onClick={() => keepWords(notebook, answer.id)}>
            {trans.__('Keep in the notebook')}
          </LinkButton>
        )}
        {chat}
        {again}
      </div>
    );
  }
  return (
    <div className="groundwork-prompt-line">
      <span>
        {ended ??
          (props.hasChat
            ? trans.__('%1 has not answered this in the notebook.', agent)
            : trans.__(
                '%1 got this question. Open the chat to see if it is still working on it.',
                agent
              ))}
      </span>
      <span>
        {chat}
        {again}
      </span>
    </div>
  );
}
