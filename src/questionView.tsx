import type { ISharedNotebook } from '@jupyter/ydoc';
import type { MarkdownCell } from '@jupyterlab/cells';
import type { IEditorLanguageRegistry } from '@jupyterlab/codemirror';
import type { IOutput } from '@jupyterlab/nbformat';
import type { NotebookPanel } from '@jupyterlab/notebook';
import { NotebookActions } from '@jupyterlab/notebook';
import type { TranslationBundle } from '@jupyterlab/translation';
import type { IDisposable } from '@lumino/disposable';
import type { ISignal } from '@lumino/signaling';
import * as React from 'react';
import { createPortal } from 'react-dom';
import type { Root } from 'react-dom/client';
import { createRoot } from 'react-dom/client';

import type { Answers } from './answers';
import { failureOf, lacksVariable } from './answers';
import type { AutoStart } from './autoStart';
import type { IAnswer, IOtherChoice, IShownFact } from './cells';
import {
  codeWithOption,
  correctOption,
  dependentsOf,
  factsOf,
  findAnswer,
  isEdited,
  keepAssumption,
  otherChoices,
  questionRun,
  readAnswers,
  resolveDispute,
  resultCode,
  optionInCode
} from './cells';
import { Byline } from './byline';
import {
  AssumptionControls,
  Drawing,
  LinkButton,
  stopReasonText,
  RunNote
} from './controls';
import { renderQuestion } from './follow';
import type { IAnswerLink, IDispute } from './format';
import { hasCode, taskId, usedOption, withoutMarks } from './format';
import { TaskActions } from './taskActions';
import type { ShownTask } from './taskCells';
import { cellsOfTasks, shownTask, showTask } from './taskCells';
import type { ITask } from './tasks';
import type { Picked } from './messages';
import { linksOf } from './messages';
import {
  conversationOf,
  decideTask,
  doubleCheckOf,
  forgetDoubleCheck,
  takenMessage,
  isSilent,
  messagesOf,
  workLimitsOf,
  readTasks,
  refreshFindings,
  releaseTask,
  splitOf,
  tablePath,
  toDoubleCheck,
  optionsOf,
  levelsWhy,
  willCompare,
  writerOf
} from './tasks';
import { TasksGrid } from './tasksView';
import { Problem, Progress } from './progress';
import {
  assumeRequest,
  changedQuestion,
  correctRequest,
  doubleCheckRequest,
  failedRequest
} from './prompt';
import type { IAboutOptions, IReply, Prompts } from './prompts';
import type { ISettings } from './settings';
import type { HeadingMark } from './tableOfContents';
import { readDisputes } from './text';
import { dismissReviewerQuestion, reviewerQuestions } from './whybook';

const QUESTION_CLASS = 'groundwork-question';
/** On the words that name the option that the agent chose. */
const CHANGED_CLASS = 'groundwork-changed';
/** The longest time between the two clicks, in milliseconds. */
const DOUBLE_CLICK = 600;
const UNDECIDED_CLASS = 'groundwork-undecided';
const DISPUTE_CLASS = 'groundwork-dispute';
const RESOLVED_CLASS = 'groundwork-resolved';

/** What the person wants to see of a question whose tasks agents do. */
export interface IWantedTask {
  notebook: string;
  id: string;
  /** Not set when no finding opens. */
  name?: string;
  /** Lists only the findings that need the person, or only the stuck tasks. */
  filter?: 'open' | 'stuck';
}

export interface IViewOptions {
  answers: Answers;
  autoStart: AutoStart;
  /** The answer can be in another notebook. */
  openLink: (panel: NotebookPanel, link: IAnswerLink) => void;
  copy: (text: string) => Promise<void>;
  loadTask: (panel: NotebookPanel, task: ITask) => Promise<IOutput[]>;
  openTask: (panel: NotebookPanel, task: ITask) => void;
  /**
   * Also stops the code that waits. Returns whether there was any, because its
   * agent gets the message as the result.
   */
  stopTask: (
    panel: NotebookPanel,
    question: string,
    task: ITask,
    message: string
  ) => boolean;
  /** Another page can have the question too, and only this one is stopped. */
  onStop: () => void;
  /** Runs without an agent. Gives the tasks whose code did not run. */
  runTasks: (
    panel: NotebookPanel,
    question: string,
    tasks: ITask[]
  ) => Promise<string[]>;
  /** Emitted when the person opens a task from the side bar. */
  taskWanted: ISignal<unknown, IWantedTask>;
  showTask: (task: IWantedTask) => void;
  goTo: (panel: NotebookPanel, id: string) => void;
  openPanels: () => NotebookPanel[];
  /** When the agent of a task last called a tool, in milliseconds. */
  lastSign: (
    notebook: ISharedNotebook,
    id: string,
    task: string
  ) => number | undefined;
  saveFindings: (panel: NotebookPanel, id: string) => void;
  /** Shows the agents and their messages over time. */
  showMessages: (panel: NotebookPanel, id: string, picked?: Picked) => void;
  /** The keys are the IDs of the cells with the questions. */
  markTableOfContents: (
    panel: NotebookPanel,
    marks: Map<string, HeadingMark>
  ) => void;
  runCell: (panel: NotebookPanel, index: number) => void;
  /** `table` is a path from the folder of the notebook. */
  openTable: (panel: NotebookPanel, table: string) => void;
  languages: IEditorLanguageRegistry;
  prompts: Prompts;
  settings: () => Pick<ISettings, 'agentsPanel' | 'tasksView'>;
  settingsChanged: ISignal<unknown, void>;
  trans: TranslationBundle;
}

export class QuestionView implements IDisposable {
  constructor(cell: MarkdownCell, panel: NotebookPanel, options: IViewOptions) {
    this._cell = cell;
    this._panel = panel;
    this._options = options;
    const root = createRoot(document.createElement('div'));
    // Without the tiles, nothing would open the cells of a task.
    const showTasks = (): void => showTask(panel, this._answer!.id, true);
    this._root = {
      render: view =>
        root.render(<Drawing onError={showTasks}>{view}</Drawing>),
      unmount: () => root.unmount()
    };
    this._byline = document.createElement('span');
    this._byline.className = 'groundwork-byline';
    this._end = document.createElement('div');
    this._end.className = 'groundwork-end';
    cell.addClass(QUESTION_CLASS);
    options.taskWanted.connect(this._onTaskWanted, this);
    cell.node.addEventListener('dblclick', this._onDoubleClick);
    // JupyterLab renders the text again after each edit, without a signal.
    this._observer = new MutationObserver(() => this._place());
    this._observer.observe(cell.node, { childList: true, subtree: true });
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    this._observer.disconnect();
    this._options.taskWanted.disconnect(this._onTaskWanted, this);
    this._cell.node.removeEventListener('dblclick', this._onDoubleClick);
    this._root.unmount();
    this._byline.remove();
    this._end.remove();
    if (!this._cell.isDisposed) {
      this._cell.removeClass(QUESTION_CLASS);
    }
  }

  private _showTask(task: ShownTask): void {
    const { id } = this._answer!;
    if (shownTask(this._panel, id) !== task) {
      showTask(this._panel, id, task);
      this._root.render(this._render(this._answer!));
    }
  }

  private _onTaskWanted(_: unknown, wanted: IWantedTask): void {
    const { localPath } = this._panel.context;
    if (this._answer?.id === wanted.id && wanted.notebook === localPath) {
      this._wanted = wanted;
      this._root.render(this._render(this._answer));
    }
  }

  update(answer: IAnswer, answers: IAnswer[]): void {
    const text = answer.cell.getSource();
    if (!this._answer) {
      this._options.prompts.follow(this._panel, answer.id);
    } else if (text !== this._text && this._cell.rendered) {
      // JupyterLab renders an undone change after a second, and the numbers beside it change now.
      this._cell.update();
    }
    this._text = text;
    this._answer = answer;
    this._answers = answers;
    // The code can change before the text is rendered again.
    this._inCode = answer.record.assumes.map((_, i) => optionInCode(answer, i));
    this._facts = this._readFacts(answer);
    this._place();
    this._hideUndecided();
    this._root.render(this._render(answer));
  }

  /** The numbers stay on the page while the code runs again. */
  private _readFacts(answer: IAnswer): (IShownFact | null)[] {
    const { sharedModel } = this._panel.content.model!;
    const before = this._options.answers.isRunning(sharedModel, answer)
      ? this._facts
      : [];
    return factsOf(answer).map((fact, i) => {
      const { options, used = 0 } = answer.record.assumes[i];
      const start = `${options[used].text}: `;
      return fact ?? before.find(each => each?.line.startsWith(start)) ?? null;
    });
  }

  /** The next finding opens with the click, so the page must not wait. */
  private _drawNow(): void {
    const answers = readAnswers(this._panel.content.model!.sharedModel);
    const answer = answers.find(({ id }) => id === this._answer!.id);
    if (answer) {
      this.update(answer, answers);
    }
  }

  /** The elements stay the same, so what the person opened stays open. */
  private _place(): void {
    const output = this._cell.node.querySelector('.jp-MarkdownOutput');
    if (!output || this._end.parentElement === output) {
      return;
    }
    output.append(this._end);
    output.querySelector('h1, h2, h3, h4, h5, h6')?.after(this._byline);
    const items = [...output.querySelectorAll(':scope > ul > li')];
    this._hosts = items.map((item, i) => {
      const host = this._hosts[i] ?? document.createElement('span');
      item.insertBefore(host, markChange(item));
      return host;
    });
    this._followLinks(output);
    this._hideUndecided();
    if (this._answer) {
      this._placeDisputes(output);
      this._root.render(this._render(this._answer));
    }
    if (document.activeElement === document.body) {
      this._focused?.focus({ preventScroll: true });
    }
  }

  private _hideUndecided(): void {
    if (!this._answer) {
      return;
    }
    const { lines, record } = this._answer;
    const { undecided } = questionRun(this._answer);
    lines.forEach((line, i) => {
      const host = line && this._hosts[line.item];
      const item = host?.parentElement;
      const words = item?.querySelector(`:scope > .${UNDECIDED_CLASS}`);
      const isOpen = undecided?.includes(record.assumes[i].options[0].text);
      if (words && !isOpen) {
        words.replaceWith(...words.childNodes);
      } else if (item && !words && isOpen) {
        const hidden = document.createElement('span');
        hidden.className = UNDECIDED_CLASS;
        hidden.hidden = true;
        while (host.previousSibling) {
          hidden.prepend(host.previousSibling);
        }
        item.prepend(hidden);
      }
    });
  }

  /** How many tasks of the question above the answer sums up. */
  private _tasksSummedUp(): number | undefined {
    const { question, record } = this._answer!;
    const [link, ...others] = record.builds_on ?? [];
    const source = this._answers.find(each => each.id === link?.id);
    return !link?.notebook &&
      others.length === 0 &&
      source?.question === question
      ? source.record.split?.tasks.length
      : undefined;
  }

  /** JupyterLab does not find a heading outside of the view. */
  private _followLinks(output: Element): void {
    const { trans } = this._options;
    const links = this._answer?.record.builds_on ?? [];
    const last = output.querySelector(':scope > p:last-of-type');
    const anchors = [...(last?.querySelectorAll('a') ?? [])];
    if (anchors.length !== links.length) {
      return;
    }
    const tasks = this._answer && this._tasksSummedUp();
    if (tasks) {
      // The question above has the same words.
      const [anchor] = anchors;
      anchor.textContent = trans.__('Answer from the %1 findings above', tasks);
      last!.replaceChildren(anchor);
    }
    anchors.forEach((anchor, i) => {
      anchor.addEventListener(
        'click',
        event => {
          event.preventDefault();
          event.stopImmediatePropagation();
          this._options.openLink(this._panel, links[i]);
        },
        true
      );
    });
  }

  private _render(answer: IAnswer): JSX.Element {
    const { trans } = this._options;
    const { localPath } = this._panel.context;
    const { split, task } = answer.record;
    const canAsk = this._agent() !== null && !split && !task;
    const notebook = this._panel.content.model!.sharedModel;
    return (
      // React sends the key events of the portals through this element.
      <div
        onKeyDown={this._onKeyDown}
        onFocus={event => {
          this._focused = event.target;
        }}
        onBlur={event => {
          if (event.relatedTarget) {
            this._focused = null;
          }
        }}
        // JupyterLab opens the source of the cell after a double click.
        onDoubleClick={event => event.stopPropagation()}
      >
        {createPortal(
          <Byline
            question={answer.question}
            agent={writerOf(notebook, answer)}
            asked={answer.record.asked}
            draft={this._draft(answer, undefined)}
            onChange={
              canAsk
                ? question =>
                    this._send(changedQuestion(localPath, answer, question), {
                      own: { words: question }
                    })
                : undefined
            }
            trans={trans}
          />,
          this._byline
        )}
        {answer.lines.map((_, i) => this._renderLine(answer, i))}
        {this._renderDisputes(answer)}
        {createPortal(
          <>
            {resultCode(answer).some(isEdited) && (
              <RunNote
                text={trans.__(
                  'You changed the code of this answer, so the text above may not describe it any more.'
                )}
                quiet={true}
                trans={trans}
              />
            )}
            {this._renderReviewer(answer)}
            {this._renderRequest(answer)}
            {this._renderRun(answer) ?? this._renderDependents(answer)}
            {this._renderTasks(answer)}
          </>,
          this._end
        )}
      </div>
    );
  }

  private _renderReviewer(answer: IAnswer): JSX.Element[] {
    const { prompts, trans } = this._options;
    const notebook = this._panel.content.model!.sharedModel;
    const agent = this._agent();
    return reviewerQuestions(notebook, answer).map(
      ({ id, text, why, cell }) => (
        <div className="groundwork-reply" key={id} title={why}>
          <strong>{trans.__('Whybook asks')}</strong> {text}{' '}
          {agent !== null && (
            <LinkButton
              onClick={() =>
                void prompts.add(this._panel, { cell: cell! }, text)
              }
            >
              {trans.__('Ask %1', agent)}
            </LinkButton>
          )}
          <LinkButton
            onClick={() => dismissReviewerQuestion(notebook, answer.id, id)}
          >
            {trans.__('Dismiss')}
          </LinkButton>
        </div>
      )
    );
  }

  private _renderRequest(answer: IAnswer): JSX.Element | null {
    const { goTo, prompts, trans } = this._options;
    const { chats } = prompts;
    const { id } = answer;
    const agent = this._agent();
    if (agent === null) {
      return null;
    }
    const problem = prompts.problem(this._panel, id);
    const state = chats.state(id, this._panel.context.localPath);
    if (problem) {
      return <Problem text={problem} trans={trans} />;
    }
    if (state) {
      const request = prompts.openRequest(this._panel, id);
      const asked = request?.agent ?? agent;
      const { double_checks: count } = request ?? {};
      return (
        <div className="groundwork-request">
          <Progress
            state={state}
            replaces={true}
            words={prompts.ownWords(this._panel, answer)?.words}
            doing={
              count === undefined
                ? undefined
                : trans._n(
                    '%2 is double-checking %1 finding.',
                    '%2 is double-checking %1 findings.',
                    count,
                    asked
                  )
            }
            agent={asked}
            chats={chats}
            path={this._panel.context.localPath}
            onGoTo={question => goTo(this._panel, question)}
            onCancel={() => prompts.cancel(this._panel, id)}
            onStop={() => this._actions.stopAll()}
            stopsAll={answer.record.split && count === undefined}
            trans={trans}
          />
        </div>
      );
    }
    const reply = prompts.reply(this._panel, answer);
    return reply ? (
      <Reply
        {...reply}
        agent={agent}
        isSplit={answer.record.split !== undefined}
        onClose={() => prompts.forgetReply(this._panel, id)}
        trans={trans}
      />
    ) : null;
  }

  private _renderDependents(answer: IAnswer): JSX.Element | null {
    const { answers, trans } = this._options;
    const notebook = this._panel.content.model!.sharedModel;
    const older = dependentsOf(this._answers, answer.id).filter(
      each =>
        !answers.isRunning(notebook, each) &&
        answers.outdated(this._panel, each, this._answers)?.kind === 'older'
    );
    return older.length === 0 ? null : (
      <RunNote
        text={trans._n(
          '%1 answer that builds on this one is out of date.',
          '%1 answers that build on this one are out of date.',
          older.length
        )}
        onRun={() =>
          // Answers that build on these run after them.
          dependentsOf(this._answers, answer.id).forEach(each =>
            answers.runAgain(this._panel, each.id)
          )
        }
        label={trans._n('Run it again', 'Run them again', older.length)}
        trans={trans}
      />
    );
  }

  private _renderTasks(answer: IAnswer): JSX.Element | null {
    const { loadTask, openTask, openTable, prompts, stopTask, trans } =
      this._options;
    const { autoStart } = this._options;
    const tasks = readTasks(answer);
    const notebook = this._panel.content.model!.sharedModel;
    const { limit, halted, note } = workLimitsOf(answer);
    const { localPath } = this._panel.context;
    const { chats } = prompts;
    const isAsked =
      chats.isAvailable && chats.state(answer.id, localPath) !== null;
    // An answer that uses the findings comes after their comparison.
    const isAnswered = dependentsOf(this._answers, answer.id).length > 0;
    return tasks.length === 0 ? null : (
      <TasksGrid
        tasks={tasks}
        silent={tasks
          .filter(task =>
            isSilent(
              task,
              this._options.lastSign(notebook, answer.id, task.name)
            )
          )
          .map(task => task.name)}
        wanted={this._wanted}
        shown={
          splitOf(answer)!.where === 'cells'
            ? shownTask(this._panel, answer.id)
            : undefined
        }
        onShow={task => this._showTask(task)}
        limit={limit}
        halted={halted}
        startsAt={autoStart.startsAt(notebook, answer.id)}
        startsAfter={autoStart.seconds}
        hasStarted={autoStart.hasStarted(notebook, answer.id)}
        onPause={() => autoStart.pause(notebook, answer.id)}
        asked={isAsked}
        comparing={!isAnswered && willCompare(answer, isAsked)}
        why={levelsWhy(answer)}
        split={answer.record.split!}
        note={note}
        hiddenCells={cellsOfTasks(answer).flatMap(each => each.code).length}
        chat={chats.isAvailable}
        agent={this._agent() ?? undefined}
        doubleCheck={doubleCheckOf(answer)}
        onDoubleCheck={() => this._doubleCheck(answer)}
        onStart={added => this._actions.start(added)}
        onStop={() => this._actions.stopAll()}
        onStopTask={name => this._actions.stop(name)}
        onResume={name => this._actions.resume(name)}
        asList={this._options.settings().tasksView === 'list'}
        options={optionsOf(answer)}
        unasked={prompts.unaskedTasks(this._panel, answer)}
        messages={messagesOf(answer)}
        readLinks={() => linksOf(conversationOf(answer))}
        onShowMessages={picked =>
          this._options.showMessages(this._panel, answer.id, picked)
        }
        onReopen={(names, message, keepLimit) =>
          this._actions.reopen(names, message, { keepLimit })
        }
        onDecide={(task, finding) => {
          decideTask(notebook, answer.id, task.name, finding);
          this._drawNow();
          this._options.saveFindings(this._panel, answer.id);
        }}
        onUndo={task => {
          this._actions.undo(task.name);
          this._drawNow();
        }}
        onOpenTable={() => openTable(this._panel, tablePath(answer))}
        load={task => loadTask(this._panel, task)}
        onOpen={task => openTask(this._panel, task)}
        onRelease={released => {
          released.forEach(task => {
            stopTask(this._panel, answer.id, task, takenMessage(task));
            releaseTask(notebook, answer.id, task.name);
          });
          void this._actions.goOn(released.map(({ name }) => name));
        }}
        onResolve={(task, { by, text }) => {
          const place = taskId({ question: answer.id, name: task.name });
          const own = findAnswer(notebook, place);
          const index = readDisputes(own?.cell.getSource() ?? '').findIndex(
            each => each.by === by && each.text === text && !each.resolved
          );
          resolveDispute(notebook, place, index, true);
          refreshFindings(notebook, answer.id);
        }}
        rendermime={this._panel.content.rendermime}
        trans={trans}
      />
    );
  }

  private get _actions(): TaskActions {
    return new TaskActions(this._panel, this._answer!.id, this._options);
  }

  private async _doubleCheck(answer: IAnswer): Promise<void> {
    const { localPath } = this._panel.context;
    const { length } = toDoubleCheck(readTasks(answer));
    forgetDoubleCheck(this._panel.content.model!.sharedModel, answer.id);
    await this._send(doubleCheckRequest(localPath, answer, length), {
      doubleChecks: length
    });
  }

  private async _runTasks(answer: IAnswer, names: string[]): Promise<void> {
    const { runTasks, saveFindings } = this._options;
    const tasks = readTasks(answer).filter(({ name }) => names.includes(name));
    this._tasksRunning = tasks.length;
    this._root.render(this._render(answer));
    try {
      this._notRun = await runTasks(this._panel, answer.id, tasks);
      saveFindings(this._panel, answer.id);
    } finally {
      this._tasksRunning = 0;
      if (!this._isDisposed) {
        this._root.render(this._render(this._answer!));
      }
    }
  }

  private _placeDisputes(output: Element): void {
    const disputes = readDisputes(this._answer!.cell.getSource());
    const quotes = [...output.querySelectorAll(':scope > blockquote > p')];
    // Quotes of the person are above the disputes.
    const own =
      quotes.length < disputes.length
        ? []
        : quotes.slice(quotes.length - disputes.length);
    this._disputes = own.map((quote, i) => {
      const host = document.createElement('span');
      quote.classList.add(DISPUTE_CLASS);
      quote.classList.toggle(RESOLVED_CLASS, disputes[i].resolved);
      quote.append(' ', host);
      return { ...disputes[i], host };
    });
  }

  /** One request to the agent covers all open disputes. */
  private _renderDisputes(answer: IAnswer): JSX.Element[] {
    const { prompts, trans } = this._options;
    const { localPath } = this._panel.context;
    const notebook = this._panel.content.model!.sharedModel;
    const agent = this._agent();
    const open = this._disputes.filter(each => !each.resolved);
    const last = open[open.length - 1];
    const canAsk = agent !== null && !prompts.chats.state(answer.id, localPath);
    return this._disputes.map((dispute, i) =>
      createPortal(
        <>
          {canAsk && dispute === last && (
            <LinkButton
              onClick={() =>
                void this._send(correctRequest(localPath, answer, open))
              }
            >
              {open.length === 1
                ? trans.__('Ask %1 to check it', agent)
                : trans.__('Ask %1 to check them', agent)}
            </LinkButton>
          )}
          <LinkButton
            onClick={() => {
              resolveDispute(notebook, answer.id, i, !dispute.resolved);
              renderQuestion(this._panel, answer.id);
            }}
          >
            {dispute.resolved ? trans.__('Reopen') : trans.__('Resolve')}
          </LinkButton>
        </>,
        dispute.host,
        `dispute ${i}`
      )
    );
  }

  /** The second click would open the source of the cell. */
  private _onDoubleClick = (event: Event): void => {
    if (performance.now() - this._lastChoice < DOUBLE_CLICK) {
      event.stopPropagation();
    }
  };

  /** Chromium would undo the text of another cell. Z alone undoes as on a cell. */
  private _onKeyDown = (event: React.KeyboardEvent): void => {
    if (
      event.key.toLowerCase() !== 'z' ||
      event.altKey ||
      (event.target as HTMLElement).matches(':read-write')
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey) {
      NotebookActions.redo(this._panel.content);
    } else {
      NotebookActions.undo(this._panel.content);
    }
  };

  private _renderRun(answer: IAnswer): JSX.Element | null {
    const { answers, trans } = this._options;
    const { id } = answer;
    const notebook = this._panel.content.model!.sharedModel;
    if (answers.isRunning(notebook, answer)) {
      const text = answers.isWaiting(notebook, id)
        ? trans.__('The answer is waiting for the kernel.')
        : trans.__('The answer is running.');
      return <RunNote text={text} quiet={true} trans={trans} />;
    }
    if (this._tasksRunning > 0) {
      const text = trans._n(
        'The code of %1 task is running.',
        'The code of %1 tasks is running.',
        this._tasksRunning
      );
      return <RunNote text={text} quiet={true} trans={trans} />;
    }
    const { undecided } = questionRun(answer);
    if (undecided) {
      return (
        <RunNote
          text={
            undecided.length > 0
              ? trans.__('Choose what to assume, then run the answer.')
              : trans.__('Is this what you want to assume?')
          }
          onRun={
            undecided.length > 0
              ? undefined
              : () => answers.runChosen(this._panel, id)
          }
          label={trans.__('Run the answer')}
          trans={trans}
        />
      );
    }
    const failure = this._renderFailure(answer);
    if (failure) {
      return failure;
    }
    const reason = this._outdated(answer);
    const known = answers.outdated(this._panel, answer, this._answers);
    const kind = known?.kind;
    if (reason && known?.kind === 'tasks older') {
      const message = trans.__(
        'This changed, so do your task again: %1',
        known.questions.join(', ')
      );
      return (
        <RunNote
          text={reason}
          onRun={() => void this._runTasks(answer, known.tasks)}
          label={trans._n(
            'Run its code again',
            'Run their code again',
            known.tasks.length
          )}
          trans={trans}
        >
          <LinkButton
            onClick={() =>
              void this._actions.reopen(known.tasks, message, {
                keepLimit: true
              })
            }
          >
            {trans._n('Do it again', 'Do them again', known.tasks.length)}
          </LinkButton>
          {this._notRun.length > 0 && (
            <div>
              {trans.__(
                'This code did not run: %1. You can run it in the notebook of the task.',
                this._notRun.join(', ')
              )}
            </div>
          )}
        </RunNote>
      );
    }
    return reason ? (
      <RunNote
        text={reason}
        onRun={
          // Another run does not change the answer that it builds on.
          kind === 'disputed' || kind === 'data disagree'
            ? undefined
            : () => answers.runAgain(this._panel, id)
        }
        trans={trans}
      >
        {this._renderFailedAbove(answer)}
      </RunNote>
    ) : null;
  }

  private _renderFailedAbove(answer: IAnswer): JSX.Element | null {
    const { answers, goTo, trans } = this._options;
    if (answers.stopReason(answer) !== 'cell above failed') {
      return null;
    }
    const { failed_cell: failed } = questionRun(answer);
    const { cells } = this._panel.content.model!.sharedModel;
    return (
      <>
        {!answer.record.task && (
          <LinkButton
            onClick={() => answers.runAgain(this._panel, answer.id, false)}
          >
            {trans.__('Run only this answer')}
          </LinkButton>
        )}
        {failed !== undefined && cells.some(({ id }) => id === failed) && (
          <LinkButton onClick={() => goTo(this._panel, failed)}>
            {trans.__('Show the cell that failed')}
          </LinkButton>
        )}
      </>
    );
  }

  private _renderFailure(answer: IAnswer): JSX.Element | null {
    const { answers, prompts, trans } = this._options;
    const { localPath } = this._panel.context;
    const failure = answers.stopReason(answer) ? null : failureOf(answer);
    if (!failure) {
      return null;
    }
    const text = trans.__('The code failed.');
    const { sharedModel } = this._panel.content.model!;
    const runAbove = lacksVariable(sharedModel, answer) && (
      <LinkButton
        onClick={() => answers.runAgain(this._panel, answer.id, true)}
      >
        {trans.__('Run the cells above and this answer')}
      </LinkButton>
    );
    const agent = this._agent();
    if (agent === null) {
      return (
        <RunNote
          text={text}
          onRun={() => answers.runAgain(this._panel, answer.id)}
          trans={trans}
        >
          {runAbove}
        </RunNote>
      );
    }
    const isAsked = prompts.chats.state(answer.id, localPath) !== null;
    return (
      <RunNote
        text={text}
        onRun={
          isAsked
            ? undefined
            : () => void this._send(failedRequest(localPath, answer, failure))
        }
        label={trans.__('Ask %1 to correct it', agent)}
        trans={trans}
      >
        {runAbove}
      </RunNote>
    );
  }

  private _outdated(answer: IAnswer): string | null {
    const { answers, trans } = this._options;
    const stopReason = answers.stopReason(answer);
    if (stopReason) {
      const result =
        stopReason === 'kernel stopped' || stopReason === 'interrupted'
          ? trans.__('This answer did not finish.')
          : trans.__('This answer did not run.');
      return `${stopReasonText(stopReason, trans)} ${result}`;
    }
    const reason = answers.outdated(this._panel, answer, this._answers);
    switch (reason?.kind) {
      case 'not run':
        return trans.__('This answer has not run.');
      case 'code changed':
        return trans.__('The code has changed since it ran.');
      case 'older':
        return trans.__(
          'This answer is out of date, because it builds on an answer that has changed: %1',
          reason.questions.join(', ')
        );
      case 'tasks older':
        return trans._n(
          '%1 task is out of date, because it builds on an answer that has changed: %2',
          '%1 tasks are out of date, because they build on an answer that has changed: %2',
          reason.tasks.length,
          reason.questions.join(', ')
        );
      case 'disputed':
        return trans.__(
          'It builds on an answer that is disputed: %1',
          reason.questions.join(', ')
        );
      case 'data disagree':
        return trans.__(
          'It builds on an answer with an assumption that the data contradict: %1',
          reason.questions.join(', ')
        );
      case 'cell above':
        return trans.__('A cell above ran after this answer.');
      default:
        return null;
    }
  }

  private _renderLine(
    answer: IAnswer,
    index: number
  ): React.ReactPortal | null {
    const line = answer.lines[index];
    const host = line && this._hosts[line.item];
    if (!line || !host) {
      return null;
    }
    const { answers, trans } = this._options;
    const { undecided } = questionRun(answer);
    const assumption = answer.record.assumes[index];
    const inCode = this._inCode[index];
    const isRunning = answers.isRunning(
      this._panel.content.model!.sharedModel,
      answer
    );
    const others =
      usedOption(assumption) > 0 ? this._others(answer, index) : [];
    return createPortal(
      <AssumptionControls
        label={withoutMarks(assumption.options[0].text)}
        icon={assumption.icon}
        options={assumption.options.map((option, i) => ({
          text: option.text,
          edits: option.edits ?? [],
          noCode: !hasCode(assumption, i),
          blocked: codeWithOption(answer, index, i)
            ? null
            : trans.__(
                'The code has changed, so this option cannot be applied any more.'
              )
        }))}
        used={
          undecided?.includes(assumption.options[0].text)
            ? null
            : usedOption(assumption)
        }
        choosing={undecided !== undefined}
        running={isRunning}
        fact={this._facts[index]}
        needsCellsAbove={() => answers.needsCellsAbove(this._panel)}
        onTake={option => {
          this._lastChoice = performance.now();
          if (answers.takeOption(this._panel, answer.id, index, option)) {
            this._noteChange(answer, index, assumption.options[option].text);
          }
        }}
        onKeep={() => this._keep(answer, index)}
        inCode={
          inCode === usedOption(assumption) || isRunning ? undefined : inCode
        }
        onCorrect={option =>
          correctOption(
            this._panel.content.model!.sharedModel,
            answer.id,
            index,
            option
          )
        }
        others={others.length}
        onTakeInOthers={() =>
          others.forEach(({ panel, id, assumption: place, option }) =>
            answers.takeOption(panel, id, place, option)
          )
        }
        agent={this._agent()}
        draft={this._draft(answer, index)}
        onAsk={words =>
          this._send(
            assumeRequest(this._panel.context.localPath, answer, index, words),
            { own: { words, assumption: index } }
          )
        }
        trans={trans}
      />,
      host,
      String(index)
    );
  }

  /** The answers that use another option for the same choice. */
  private _others(
    answer: IAnswer,
    assumption: number
  ): (IOtherChoice & { panel: NotebookPanel })[] {
    return this._options
      .openPanels()
      .flatMap(panel =>
        otherChoices(
          readAnswers(panel.content.model!.sharedModel),
          answer,
          assumption
        ).map(other => ({ ...other, panel }))
      );
  }

  private _keep(answer: IAnswer, assumption: number): void {
    const { options, used = 0 } = answer.record.assumes[assumption];
    const { text } = options[used];
    keepAssumption(
      this._panel.content.model!.sharedModel,
      answer.id,
      assumption
    );
    this._options.prompts.noteChange(
      this._panel,
      `In "${answer.question}", the person keeps the assumption "${text}", although the data disagree.`
    );
  }

  private _noteChange(answer: IAnswer, assumption: number, to: string): void {
    const choice = answer.record.assumes[assumption];
    const from = choice.options[usedOption(choice)].text;
    this._options.prompts.noteChange(
      this._panel,
      `"${answer.question}" now assumes "${to}" instead of "${from}".`
    );
  }

  /** Null without a chat. */
  private _agent(): string | null {
    const { prompts, trans } = this._options;
    return prompts.chats.isAvailable
      ? (prompts.chats.agentOf(this._panel.context.localPath) ??
          trans.__('the agent'))
      : null;
  }

  private _send(text: string, options?: IAboutOptions): Promise<boolean> {
    return this._actions.send(text, options);
  }

  /** The words of a request that gave no new answer. */
  private _draft(answer: IAnswer, assumption?: number): string | undefined {
    const { prompts } = this._options;
    const { localPath } = this._panel.context;
    const own = prompts.ownWords(this._panel, answer);
    const isOpen = prompts.chats.state(answer.id, localPath) !== null;
    return own && !isOpen && own.assumption === assumption
      ? own.words
      : undefined;
  }

  private _answer: IAnswer | null = null;
  private _answers: IAnswer[] = [];
  private _byline: HTMLElement;
  private _disputes: (IDispute & { host: HTMLElement })[] = [];
  private _cell: MarkdownCell;
  private _end: HTMLElement;
  private _facts: (IShownFact | null)[] = [];
  /** The control that loses the focus each time the text is rendered. */
  private _focused: HTMLElement | null = null;
  private _hosts: HTMLElement[] = [];
  private _inCode: (number | null)[] = [];
  private _isDisposed = false;
  private _lastChoice = -Infinity;
  private _observer: MutationObserver;
  private _options: IViewOptions;
  private _panel: NotebookPanel;
  private _root: Root;
  private _notRun: string[] = [];
  private _tasksRunning = 0;
  private _text = '';
  private _wanted: IWantedTask | null = null;
}

function Reply(
  props: IReply & {
    agent: string;
    isSplit: boolean;
    onClose: () => void;
    trans: TranslationBundle;
  }
): JSX.Element {
  const { words, ending, agent, isSplit, onClose, trans } = props;
  const wrote = trans.__('%1 wrote in the chat:', agent);
  const first =
    ending === 'stopped'
      ? trans.__('You stopped this. The answer did not change.')
      : ending === 'rejected'
        ? trans.__('You rejected this. The answer did not change.')
        : ending === 'closed'
          ? isSplit
            ? trans.__(
                'JupyterLab was closed or offline, so %1 did not finish the double-check.',
                agent
              )
            : trans.__(
                'JupyterLab was closed or offline, so the answer did not change.'
              )
          : isSplit
            ? wrote
            : trans.__('%1 did not change this answer:', agent);
  return (
    <div className="groundwork-reply" role="status">
      <div>
        {first} {!ending && words}{' '}
        <LinkButton onClick={onClose}>{trans.__('Close')}</LinkButton>
      </div>
      {ending && words && (
        <div>
          {wrote} {words}
        </div>
      )}
    </div>
  );
}

/** Finds the words after an assumption that name its first option. */
function markChange(item: Element): Element | null {
  const last = item.lastElementChild;
  if (
    last?.tagName !== 'EM' ||
    !last.textContent?.startsWith('Changed from:')
  ) {
    return null;
  }
  last.classList.add(CHANGED_CLASS);
  return last;
}
