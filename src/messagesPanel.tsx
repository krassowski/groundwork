import type { IOutput } from '@jupyterlab/nbformat';
import type { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import type { TranslationBundle } from '@jupyterlab/translation';
import * as React from 'react';

import { LinkButton, Marked, Outputs } from './controls';
import type { IMessage } from './format';
import { shownCode } from './format';
import type { IDifference, ILink, Picked } from './messages';
import { readerFinder, sentenceAbout, splitAtNames } from './messages';
import type { IDependent, IMessagesData } from './messagesData';
import { PERSON, stateNow } from './messagesGraph';
import { hasImage } from './outputs';
import { Problem } from './progress';
import { StopLine } from './stopControls';
import { StuckTasks, whyStuck } from './stuck';
import type { TaskActions } from './taskActions';
import type { ITask } from './tasks';
import { choicesOf, needsLook } from './tasks';
import { copiedWords, onEnter, StateIcon, stateWords } from './tasksView';
import { fill, linkSentence, namesText, TaskNames } from './usedMessages';

/** With more, a list of the overview is folded. */
const MAX_BARS = 12;
const MAX_SENDERS = 5;

/** In pixels, below the last message. */
const END = 1e9;

export type PanelTab = 'overview' | 'messages';

export interface IPanelNote {
  text: string;
  /** The tasks of a request that the person has to paste. */
  request?: string[];
}

export interface IMessagesPanelProps {
  /** The kind of a link is for the choice that groups the rows. */
  data: IMessagesData;
  picked: Picked | null;
  /** With `about`, the options of its choice group the rows. */
  onPick: (picked: Picked | null, about?: Pick<IDifference, 'choice'>) => void;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  /** In milliseconds. Null at the end, which goes on while agents work. */
  at: number | null;
  /** What appears later than this comes with a movement. */
  since: number;
  /** Shows the end of the time, where the request of the person is. */
  onEnd: () => void;
  /** Whether the list of the messages goes on. */
  isLive: boolean;
  /** Such as `1:46`. */
  clockOf: (at: number) => string;
  /** The tasks that wait for another agent, although no agent has a request for them. */
  unasked: string[];
  /** Without a chat, the person has to paste the request. */
  chat: boolean;
  /** Why the last request did not reach an agent. */
  problem: string | null;
  note: string | null;
  onNote: (note: IPanelNote | null) => void;
  actions: Pick<
    TaskActions,
    | 'bothRight'
    | 'reopen'
    | 'resume'
    | 'start'
    | 'stop'
    | 'stopAll'
    | 'undoBothRight'
    | 'undoRequest'
  >;
  onResume: (name: string) => Promise<void>;
  load: (task: ITask) => Promise<IOutput[]>;
  onShowQuestion: () => void;
  onShowFinding: (name: string) => void;
  /** Shows the findings that need a look, below the question. */
  onShowLook: () => void;
  onShowStuck: () => void;
  onShowDependent: (dependent: IDependent) => void;
  rendermime: IRenderMimeRegistry;
  trans: TranslationBundle;
}

interface IPieceProps extends IMessagesPanelProps {
  /** Only the links of the agents that have the tasks now. */
  links: ILink[];
  /** Writes to the agents of these tasks. The ones that are done work again. */
  ask: (tasks: ITask[], message: string) => void;
}

/**
 * What a request does with the tasks that are done. Of several, the ones that
 * the person decided on stay as they are, so that no words of the person get lost.
 */
function planFor(tasks: ITask[]): { again: ITask[]; kept: ITask[] } {
  const done = tasks.filter(({ state }) => state === 'done');
  const kept = done.length > 1 ? done.filter(({ decision }) => decision) : [];
  return { again: done.filter(task => !kept.includes(task)), kept };
}

/** Whether an agent reads a request to these tasks. */
function hasReader(tasks: ITask[]): boolean {
  return tasks.length > planFor(tasks).kept.length;
}

/** What the agents wrote, and what the person can ask of them. */
export const MessagesPanel = React.memo(function MessagesPanel(
  props: IMessagesPanelProps
): JSX.Element {
  const { data, picked, onPick, tab, onTab, at, onEnd, trans } = props;
  const { actions, chat, isLive, note, onNote, problem } = props;
  const host = React.useRef<HTMLElement>(null);
  const scroller = React.useRef<HTMLDivElement>(null);
  const messages = messagesOf(data);
  const count = shownMessages(messages, at).length;

  /** Where the person was before a pick. */
  const places = React.useRef({ overview: 0, messages: 0 });
  React.useEffect(() => {
    scroller.current!.scrollTop = picked ? 0 : places.current[tab];
    if (picked) {
      // In a low tab, the panel is below the graph and out of sight.
      host.current!.scrollIntoView({ block: 'nearest' });
    }
  }, [picked, tab]);
  React.useEffect(() => {
    // The control with the focus can be gone.
    if (document.activeElement === document.body) {
      host.current!.focus({ preventScroll: true });
    }
  }, [picked]);
  const isAtEnd = React.useRef(true);
  /** The number of messages before the last one of the person. */
  const before = React.useRef(Infinity);
  React.useEffect(() => {
    const isOwn = count > before.current;
    const follows = isAtEnd.current && (at !== null || isLive);
    if (!picked && tab === 'messages' && (isOwn || follows)) {
      scroller.current!.scrollTop = scroller.current!.scrollHeight;
      before.current = Infinity;
    }
  }, [count, tab]);

  /** The panel changes before the chat has the request, so nobody sends it twice. */
  const send = async (
    names: string[],
    message: string,
    to?: string[]
  ): Promise<void> => {
    before.current = messages.length;
    onPick(null);
    onEnd();
    onTab(names.length > 0 ? 'overview' : 'messages');
    onNote(null);
    try {
      const options = { keepLimit: true, ...(to ? { to } : {}) };
      await actions.reopen(names, message, options);
      if (names.length > 0 && !chat) {
        onNote({ text: copiedWords(trans), request: names });
      }
    } catch (reason) {
      onNote({ text: (reason as Error).message });
    }
  };
  const namesOf = (tasks: ITask[]): string[] => tasks.map(({ name }) => name);
  const piece: IPieceProps = {
    ...props,
    links: data.links.filter(({ isEarlier }) => !isEarlier),
    ask: (tasks, message) => {
      const { again, kept } = planFor(tasks);
      const to = tasks.filter(task => !kept.includes(task));
      void send(namesOf(again), message, namesOf(to));
    }
  };
  const task =
    picked && 'task' in picked
      ? data.tasks.find(({ name }) => name === picked.task)
      : undefined;
  const link =
    picked && 'from' in picked
      ? data.links.find(
          ({ from, to }) => from === picked.from && to === picked.to
        )
      : undefined;
  const isPerson = picked && 'task' in picked && picked.task === PERSON;
  const hasPick = task || link || isPerson;
  const names = task ? [task.name] : link ? [link.from, link.to] : null;
  return (
    <aside
      className="groundwork-talk-panel"
      ref={host}
      tabIndex={-1}
      aria-label={trans.__('Messages')}
    >
      {hasPick ? (
        <div className="groundwork-talk-back">
          <LinkButton onClick={() => onPick(null)}>
            {trans.__('All messages')}
          </LinkButton>
        </div>
      ) : (
        <div className="groundwork-tabs" role="tablist">
          {[
            { id: 'overview' as const, title: trans.__('Overview') },
            {
              id: 'messages' as const,
              title: trans.__('Messages (%1)', messages.length)
            }
          ].map(({ id, title }) => (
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
      )}
      <div className="groundwork-talk-note">
        <p role="status">{note}</p>
        {problem && <Problem text={problem} trans={trans} />}
      </div>
      <div
        className="groundwork-talk-scroll"
        ref={scroller}
        onScroll={({ currentTarget }) => {
          const { scrollHeight, scrollTop, clientHeight } = currentTarget;
          isAtEnd.current = scrollHeight - scrollTop - clientHeight < 40;
          if (!picked) {
            places.current[tab] = isLive && isAtEnd.current ? END : scrollTop;
          }
        }}
      >
        {!hasPick && <Stuck {...piece} />}
        {!hasPick && <Requests {...piece} />}
        {task ? (
          <Agent key={task.name} {...piece} task={task} />
        ) : link ? (
          <Relation key={`${link.from}\n${link.to}`} {...piece} link={link} />
        ) : isPerson ? (
          <OwnMessages {...piece} />
        ) : tab === 'messages' ? (
          <AllMessages {...piece} />
        ) : (
          <Overview {...piece} />
        )}
      </div>
      <div className="groundwork-talk-foot">
        {names ? (
          <WriteTo key={names.join('\n')} {...piece} names={names} />
        ) : (
          <WriteField
            label={trans.__('Write to all agents')}
            about={allWords(data.tasks, trans)}
            onSend={text => void send([], text)}
            trans={trans}
          />
        )}
      </div>
    </aside>
  );
});

/** The notebook has the button that gives the tasks to other agents. */
function Stuck(props: IPieceProps): JSX.Element | null {
  const { data, onShowStuck, trans } = props;
  const stuck = data.tasks.filter(({ state }) => state === 'stuck');
  return stuck.length === 0 ? null : (
    <p>
      <StuckTasks tasks={stuck} trans={trans} />
      <LinkButton onClick={onShowStuck}>
        {trans._n(
          'Show it in the notebook',
          'Show them in the notebook',
          stuck.length
        )}
      </LinkButton>
    </p>
  );
}

function messagesOf({ conversation }: IMessagesData): IMessage[] {
  return conversation.messages;
}

function shownMessages(messages: IMessage[], at: number | null): IMessage[] {
  return at === null
    ? messages
    : messages.filter(message => Date.parse(message.at) <= at);
}

/** Which agents work after a request, before the person sends it. */
export function whoWorks(tasks: ITask[], trans: TranslationBundle): string {
  const names = (...states: ITask['state'][]): string[] =>
    tasks.filter(({ state }) => states.includes(state)).map(({ name }) => name);
  const { again, kept } = planFor(tasks);
  const working = names('working');
  const others = names('waiting', 'stuck', 'stopped');
  return [
    ...(again.length > 0
      ? [
          trans._n(
            '%2 does its task again.',
            '%2 do their tasks again.',
            again.length,
            namesText(
              again.map(({ name }) => name),
              trans
            )
          )
        ]
      : []),
    ...(again.some(({ decision }) => decision)
      ? [trans.__('The new finding replaces the one that you decided on.')]
      : []),
    ...(kept.length > 0
      ? [
          trans._n(
            'You decided on the finding of %2, so it stays as it is.',
            'You decided on the findings of %2, so they stay as they are.',
            kept.length,
            namesText(
              kept.map(({ name }) => name),
              trans
            )
          )
        ]
      : []),
    ...(working.length > 0
      ? [
          trans._n(
            'The agent of %2 works now, and reads this with its next message or its finding.',
            'The agents of %2 work now, and read this with their next message or their finding.',
            working.length,
            namesText(working, trans)
          )
        ]
      : []),
    ...(others.length > 0
      ? [
          trans._n(
            'No agent works on %2 now. The next one reads this.',
            'No agent works on %2 now. The next ones read this.',
            others.length,
            namesText(others, trans)
          )
        ]
      : [])
  ].join(' ');
}

function noMessageWords(trans: TranslationBundle): string {
  return trans.__(
    'The agents have not written to each other yet. To write to one of them, click its name.'
  );
}

function allWords(tasks: ITask[], trans: TranslationBundle): string {
  const working = tasks.filter(({ state }) => state === 'working').length;
  return working > 0
    ? trans._n(
        'The agent at work reads this with its next message or its finding, and agents that start later read it too.',
        'The %1 agents at work read this with their next message or their finding, and agents that start later read it too.',
        working
      )
    : trans.__('No agent works now. Agents that start later read this.');
}

function WriteField(props: {
  label: string;
  /** Who reads it, and which agents work after that. */
  about: string;
  onSend: (text: string) => void;
  trans: TranslationBundle;
}): JSX.Element {
  const { label, about, onSend, trans } = props;
  const [text, setText] = React.useState('');
  const id = React.useId();
  const send = (): void => {
    if (text.trim()) {
      setText('');
      onSend(text.trim());
    }
  };
  return (
    <div className="groundwork-talk-write">
      <div>
        <input
          type="text"
          className="jp-mod-styled"
          value={text}
          placeholder={label}
          aria-label={label}
          aria-describedby={id}
          onChange={event => setText(event.target.value)}
          onKeyDown={onEnter(send)}
          data-lm-suppress-shortcuts="true"
        />
        <button
          type="button"
          className="jp-mod-styled jp-mod-minimal"
          disabled={text.trim() === ''}
          onClick={send}
        >
          {trans.__('Send')}
        </button>
      </div>
      <small id={id}>{about}</small>
    </div>
  );
}

/** A message or a finding, with the names of other agents marked. */
function Said(props: {
  from: string;
  /** In milliseconds. */
  time?: number | null;
  isFinding?: boolean;
  text: string;
  names?: string[];
  /** Whether the agent chose differently. */
  isOther?: boolean;
  isNew?: boolean;
  onPick?: () => void;
  clockOf: (at: number) => string;
  children?: React.ReactNode;
  trans: TranslationBundle;
}): JSX.Element {
  const { from, time, isFinding, text, names = [], onPick, trans } = props;
  const title = from === PERSON ? trans.__('You') : shownCode(from);
  const when = typeof time === 'number' ? props.clockOf(time) : null;
  return (
    <div
      className="groundwork-said"
      data-other={props.isOther ? 'true' : undefined}
      data-own={from === PERSON ? 'true' : undefined}
      data-new={props.isNew ? 'true' : undefined}
    >
      <div className="groundwork-said-head">
        {onPick ? (
          <LinkButton onClick={onPick}>{title}</LinkButton>
        ) : (
          <strong>{title}</strong>
        )}
        <span className="groundwork-note">
          {isFinding
            ? when === null
              ? trans.__('finding')
              : trans.__('finding, %1', when)
            : when}
        </span>
      </div>
      <p>
        {splitAtNames(text, names).map((part, i) =>
          i % 2 === 1 ? (
            <mark key={i}>{shownCode(part)}</mark>
          ) : (
            <Marked key={i} text={shownCode(part)} />
          )
        )}
      </p>
      {props.children}
    </div>
  );
}

/** What agents do again for the person, and what depends on it. */
function Requests(props: IPieceProps): JSX.Element {
  const { data, actions, onPick, trans } = props;
  const { requests, dependents } = data;
  return (
    <>
      {requests.map(request => (
        <div
          className="groundwork-talk-notice"
          key={request.message.at}
          role="status"
        >
          <p>
            {fill(
              trans._n(
                'You asked %2 to do its task again: %3',
                'You asked %2 to do their tasks again: %3',
                request.tasks.length,
                '%2',
                '%3'
              ),
              {
                '%2': (
                  <TaskNames
                    names={request.tasks}
                    onChoose={name => onPick({ task: name })}
                    trans={trans}
                  />
                ),
                '%3': shownCode(request.message.text)
              }
            )}
          </p>
          <LinkButton onClick={() => actions.undoRequest(request)}>
            {trans.__('Undo')}
          </LinkButton>
        </div>
      ))}
      {requests.length > 0 && dependents.length > 0 && (
        <p>
          {trans._n(
            'This answer builds on these findings, so run it again after that:',
            'These answers build on these findings, so run them again after that:',
            dependents.length
          )}{' '}
          {dependents.map((each, i) => (
            <React.Fragment key={`${each.notebook}#${each.id}`}>
              {i > 0 && ', '}
              <LinkButton onClick={() => props.onShowDependent(each)}>
                {shownCode(each.question)}
              </LinkButton>
            </React.Fragment>
          ))}
        </p>
      )}
    </>
  );
}

function Overview(props: IPieceProps): JSX.Element {
  const { data, links, onPick, trans } = props;
  const [isOpen, setOpen] = React.useState(false);
  const isDone = (name: string): boolean =>
    data.tasks.some(each => each.name === name && each.state === 'done');
  // While an agent does a task again, its choice can change.
  const compared = links.filter(
    ({ from, to, isSettled }) => !isSettled && isDone(from) && isDone(to)
  );
  const others = choicesOf(data.conversation.options)
    .map(({ choice }) => ({
      choice,
      links: compared.filter(({ differences }) =>
        differences.some(each => each.choice === choice)
      )
    }))
    .filter(each => each.links.length > 0);
  const look = data.tasks.filter(needsLook).length;
  const senders = [
    ...new Set(data.conversation.messages.flatMap(({ task }) => task ?? []))
  ];
  const counts = senders
    .map(name => {
      const own = links.filter(({ from }) => from === name);
      const refused = own.filter(({ disagrees }) => disagrees).length;
      return { name, used: own.length - refused, refused };
    })
    .sort((a, b) => b.used - a.used || b.refused - a.refused);
  const used = counts.filter(each => each.used + each.refused > 0);
  const unused = counts.filter(each => each.used + each.refused === 0);
  const most = Math.max(1, ...used.map(each => each.used));
  const shown = isOpen ? used : used.slice(0, MAX_BARS);
  const pick = (name: string): void => onPick({ task: name });
  if (senders.length === 0) {
    return <p className="groundwork-note">{noMessageWords(trans)}</p>;
  }
  return (
    <>
      {others.length + look > 0 && <h2>{trans.__('To look at')}</h2>}
      {others.map(each => (
        <Others
          key={each.choice ?? ''}
          {...each}
          onPick={onPick}
          trans={trans}
        />
      ))}
      {look > 0 && (
        <p>
          <StateIcon state="look" />{' '}
          {trans._n(
            '%1 finding needs a look.',
            '%1 findings need a look.',
            look
          )}{' '}
          <LinkButton onClick={props.onShowLook}>
            {trans._n(
              'Show it in the notebook',
              'Show them in the notebook',
              look
            )}
          </LinkButton>
        </p>
      )}
      <h2>{trans.__('Messages that other agents used')}</h2>
      {used.length === 0 && (
        <p className="groundwork-note">
          {trans.__('No agent has used the message of another one yet.')}
        </p>
      )}
      <div className="groundwork-most">
        {shown.map(each => (
          <React.Fragment key={each.name}>
            <LinkButton onClick={() => pick(each.name)}>
              {shownCode(each.name)}
            </LinkButton>
            <span aria-hidden="true">
              <span style={{ width: `${(100 * each.used) / most}%` }} />
            </span>
            <span
              title={trans._n(
                '%1 agent used it',
                '%1 agents used it',
                each.used
              )}
            >
              {(each.used > 0 || each.refused === 0) && each.used}
              {each.refused > 0 && (
                <span className="groundwork-note">
                  {' '}
                  {trans._n('%1 disagrees', '%1 disagree', each.refused)}
                </span>
              )}
            </span>
          </React.Fragment>
        ))}
      </div>
      <More
        count={used.length - MAX_BARS}
        isOpen={isOpen}
        onToggle={setOpen}
        trans={trans}
      />
      {unused.length > 0 && (
        <p className="groundwork-note">
          {fill(
            trans._n(
              'No agent used the message of %2.',
              'No agent used the messages of these %1: %2.',
              unused.length,
              '%2'
            ),
            {
              '%2': (
                <TaskNames
                  names={unused.map(({ name }) => name)}
                  onChoose={pick}
                  trans={trans}
                />
              )
            }
          )}
        </p>
      )}
    </>
  );
}

/** One line for each message, with the agents that made another choice than its agent. */
function Others(props: {
  choice?: string;
  links: ILink[];
  onPick: IMessagesPanelProps['onPick'];
  trans: TranslationBundle;
}): JSX.Element {
  const { choice, links, onPick, trans } = props;
  const [isOpen, setOpen] = React.useState(false);
  const senders = [...new Set(links.map(({ from }) => from))]
    .map(from => ({
      from,
      names: links.filter(each => each.from === from).map(({ to }) => to)
    }))
    .sort((a, b) => b.names.length - a.names.length);
  return (
    <div className="groundwork-talk-notice" data-look="true">
      <p>
        {choice === undefined
          ? trans.__('These agents read a message, but chose differently:')
          : trans.__(
              'These agents read a message, but chose differently for "%1":',
              shownCode(choice)
            )}
      </p>
      <ul>
        {senders
          .slice(0, isOpen ? undefined : MAX_SENDERS)
          .map(({ from, names }) => (
            <li key={from}>
              {fill(trans.__('Message of %1: %2', '%1', '%2'), {
                '%1': shownCode(from),
                '%2': (
                  <TaskNames
                    names={names}
                    labelOf={to => trans.__('Compare %1 and %2', from, to)}
                    onChoose={to => onPick({ from, to }, { choice })}
                    onOthers={() => onPick({ task: from }, { choice })}
                    trans={trans}
                  />
                )
              })}
            </li>
          ))}
      </ul>
      <More
        count={senders.length - MAX_SENDERS}
        isOpen={isOpen}
        onToggle={setOpen}
        trans={trans}
      />
    </div>
  );
}

function More(props: {
  /** How many items the list leaves out. */
  count: number;
  isOpen: boolean;
  onToggle: (isOpen: boolean) => void;
  trans: TranslationBundle;
}): JSX.Element | null {
  const { count, isOpen, onToggle, trans } = props;
  return count > 0 ? (
    <p>
      <LinkButton expanded={isOpen} onClick={() => onToggle(!isOpen)}>
        {isOpen ? trans.__('Show fewer') : trans.__('Show %1 more', count)}
      </LinkButton>
    </p>
  ) : null;
}

/** In the order in which the agents wrote them. */
function AllMessages(props: IPieceProps): JSX.Element {
  const { data, at, since, links, onPick, clockOf, trans } = props;
  const { messages } = data.conversation;
  return (
    <div role="log" aria-label={trans.__('Messages')}>
      {messages.length === 0 && (
        <p className="groundwork-note">{noMessageWords(trans)}</p>
      )}
      {shownMessages(messages, at).map(message => {
        const { task = PERSON, text, to } = message;
        const time = Date.parse(message.at);
        const named = links.filter(
          link => link.to === task && !link.isFinding && link.said === time
        );
        const [uses, refuses] = [false, true].map(disagrees =>
          named
            .filter(link => link.disagrees === disagrees)
            .map(({ from }) => from)
        );
        return (
          <Said
            key={`${message.at}${task}`}
            from={task}
            time={time}
            text={text}
            names={[...uses, ...refuses]}
            isNew={time > since}
            onPick={() => onPick({ task })}
            clockOf={clockOf}
            trans={trans}
          >
            {uses.length > 0 && (
              <div className="groundwork-note">
                {trans.__('Uses %1', namesText(uses, trans))}
              </div>
            )}
            {refuses.length > 0 && (
              <div className="groundwork-note">
                {trans.__(
                  'Says that the rule of %1 does not fit',
                  namesText(refuses, trans)
                )}
              </div>
            )}
            {to && (
              <div className="groundwork-note">
                {trans.__('To %1', namesText(to, trans))}
              </div>
            )}
            {message.taken_back && (
              <div className="groundwork-note">
                {trans.__('You took it back.')}
              </div>
            )}
          </Said>
        );
      })}
    </div>
  );
}

function useReaders(data: IMessagesData): (message: IMessage) => string[] {
  return React.useMemo(() => readerFinder(data.conversation), [data]);
}

function OwnMessages(props: IPieceProps): JSX.Element {
  const { data, clockOf, trans } = props;
  const own = messagesOf(data).filter(({ task }) => !task);
  const readersOf = useReaders(data);
  return (
    <>
      <h2>{trans.__('What you wrote to the agents')}</h2>
      {own.map(message => {
        const readers = readersOf(message);
        return (
          <Said
            key={message.at}
            from={PERSON}
            time={Date.parse(message.at)}
            text={message.text}
            clockOf={clockOf}
            trans={trans}
          >
            <div className="groundwork-note">
              {message.to
                ? trans.__('To %1', namesText(message.to, trans))
                : trans.__('To all agents')}
              {'. '}
              {message.taken_back && `${trans.__('You took it back.')} `}
              {readers.length === 0
                ? trans.__('No agent has read it yet.')
                : trans.__('Read by %1.', namesText(readers, trans))}
            </div>
          </Said>
        );
      })}
    </>
  );
}

function Agent(props: IPieceProps & { task: ITask }): JSX.Element {
  const { data, task, links, ask, onPick, clockOf, trans } = props;
  const { actions, onResume, onShowFinding } = props;
  const { name } = task;
  const messages = messagesOf(data).filter(each => each.task === name);
  const readersOf = useReaders(data);
  const own = links.filter(({ to }) => to === name);
  const users = links.filter(({ from }) => from === name);
  const used = tasksOf(
    data,
    users.filter(({ disagrees }) => !disagrees).map(({ to }) => to)
  );
  return (
    <>
      <h2>{shownCode(name)}</h2>
      <p className="groundwork-talk-state">
        {task.state !== 'stopped' && (
          <span className="groundwork-note">
            {task.state === 'stuck'
              ? whyStuck(task, trans)
              : stateWords(trans)[stateNow(task, data.halted)]}
          </span>
        )}
        <StopLine
          task={task}
          isUnasked={props.unasked.includes(name)}
          onStopTask={stopped => actions.stop(stopped)}
          onResume={onResume}
          trans={trans}
        />
        <LinkButton onClick={() => onShowFinding(name)}>
          {trans.__('Show it below the question')}
        </LinkButton>
      </p>
      {messages.map(message => (
        <Said
          key={message.at}
          from={name}
          time={Date.parse(message.at)}
          text={message.text}
          names={own.map(({ from }) => from)}
          clockOf={clockOf}
          trans={trans}
        >
          <div className="groundwork-note">
            {readWords(
              readersOf(message).length,
              users.filter(link => link.message === message),
              trans
            )}
          </div>
        </Said>
      ))}
      {messages.length === 0 && (
        <p className="groundwork-note">
          {trans.__('It wrote no message to the others.')}
        </p>
      )}
      {task.finding && (
        <Said
          from={name}
          time={task.at ? Date.parse(task.at) : null}
          isFinding={true}
          text={task.finding}
          names={own.map(({ from }) => from)}
          clockOf={clockOf}
          trans={trans}
        />
      )}
      {users.length > 0 && <h3>{trans.__('Who used it')}</h3>}
      {users.map(link => (
        <Said
          key={link.to}
          from={link.to}
          time={link.said}
          isFinding={link.isFinding}
          text={sentenceAbout(link.words, name)}
          names={[name]}
          isOther={link.kind === 'chose differently'}
          onPick={() => onPick({ task: link.to })}
          clockOf={clockOf}
          trans={trans}
        >
          <Compare link={link} onPick={() => onPick(link)} trans={trans} />
        </Said>
      ))}
      {used.length > 0 && (
        <>
          <h3>{trans.__('Is the message of %1 wrong?', shownCode(name))}</h3>
          <Request
            {...props}
            tasks={used}
            label={trans.__('What is wrong with it?')}
            onSend={text =>
              ask(used, trans.__('The message of %1 is wrong: %2', name, text))
            }
          />
        </>
      )}
      {own.length > 0 && <h3>{trans.__('What it used')}</h3>}
      {own.map(link => (
        <Said
          key={link.from}
          from={link.from}
          time={Date.parse(link.message.at)}
          text={link.message.text}
          isOther={link.kind === 'chose differently'}
          onPick={() => onPick({ task: link.from })}
          clockOf={clockOf}
          trans={trans}
        >
          <Compare link={link} onPick={() => onPick(link)} trans={trans} />
        </Said>
      ))}
    </>
  );
}

function tasksOf({ tasks }: IMessagesData, names: string[]): ITask[] {
  return tasks.filter(({ name }) => names.includes(name));
}

function readWords(
  readers: number,
  users: ILink[],
  trans: TranslationBundle
): string {
  const refused = users.filter(({ disagrees }) => disagrees).length;
  const used = users.length - refused;
  return [
    readers === 0
      ? trans.__('No agent has read it yet.')
      : trans._n('%1 agent read it.', '%1 agents read it.', readers),
    ...(used > 0
      ? [trans._n('%1 agent used it.', '%1 agents used it.', used)]
      : []),
    ...(refused > 0
      ? [
          trans._n(
            '%1 agent says that it does not fit.',
            '%1 agents say that it does not fit.',
            refused
          )
        ]
      : [])
  ].join(' ');
}

function Compare(props: {
  link: ILink;
  onPick: () => void;
  trans: TranslationBundle;
}): JSX.Element {
  const { link, onPick, trans } = props;
  return (
    <LinkButton
      label={trans.__('Compare %1 and %2', link.from, link.to)}
      onClick={onPick}
    >
      {trans.__('Compare')}
    </LinkButton>
  );
}

/** Without a field when no agent would read it. */
function Request(props: {
  tasks: ITask[];
  label: string;
  onSend: (text: string) => void;
  trans: TranslationBundle;
}): JSX.Element {
  const { tasks, label, onSend, trans } = props;
  const about = whoWorks(tasks, trans);
  return hasReader(tasks) ? (
    <WriteField label={label} about={about} onSend={onSend} trans={trans} />
  ) : (
    <p className="groundwork-note">{about}</p>
  );
}

/** The person writes to the agents of some tasks. */
function WriteTo(props: IPieceProps & { names: string[] }): JSX.Element {
  const { data, names, ask, trans } = props;
  const tasks = tasksOf(data, names);
  return (
    <Request
      {...props}
      tasks={tasks}
      label={trans.__('Write to %1', namesText(names, trans))}
      onSend={text => ask(tasks, text)}
    />
  );
}

function Relation(props: IPieceProps & { link: ILink }): JSX.Element {
  const { data, link, onPick, actions, clockOf, trans } = props;
  const { from, to, message, read, differences, isSettled } = link;
  const isOther = link.kind === 'chose differently';
  const isOpen = differences.length > 0 && !isSettled;
  const pair = [from, to].map(name =>
    data.tasks.find(task => task.name === name)!
  );
  return (
    <>
      <h2>{linkSentence(link, trans)}</h2>
      <Said
        from={from}
        time={Date.parse(message.at)}
        text={message.text}
        onPick={() => onPick({ task: from })}
        clockOf={clockOf}
        trans={trans}
      />
      {read !== null && (
        <p className="groundwork-note">
          {trans.__('%1 read it at %2.', shownCode(to), clockOf(read))}
        </p>
      )}
      <Said
        from={to}
        time={link.said}
        isFinding={link.isFinding}
        text={link.words}
        names={[from]}
        isOther={isOther}
        onPick={() => onPick({ task: to })}
        clockOf={clockOf}
        trans={trans}
      />
      <h3>{trans.__('What each one did')}</h3>
      <div className="groundwork-pair" data-other={isOpen ? 'true' : undefined}>
        {pair.map(({ name }) => (
          <LinkButton key={name} onClick={() => props.onShowFinding(name)}>
            {shownCode(name)}
          </LinkButton>
        ))}
        {differences.map((each, i) => (
          <React.Fragment key={i}>
            {each.choice !== undefined && (
              <small>{shownCode(each.choice)}</small>
            )}
            <p>{shownCode(each.from)}</p>
            <p>{shownCode(each.to)}</p>
          </React.Fragment>
        ))}
        {pair.map(task => (
          <Did key={task.name} {...props} task={task} />
        ))}
      </div>
      {isSettled && (
        <p>
          <span className="groundwork-note">
            {trans.__('You found that both are right.')}
          </span>{' '}
          <LinkButton onClick={() => actions.undoBothRight([from, to])}>
            {trans.__('Undo')}
          </LinkButton>
        </p>
      )}
      {isOpen && <WhatToDo {...props} />}
    </>
  );
}

/** The chart of a finding, or its words. */
function Did(props: IPieceProps & { task: ITask }): JSX.Element {
  const { task, load, rendermime } = props;
  const { name, finding = task.before } = task;
  const [outputs, setOutputs] = React.useState<IOutput[]>([]);
  React.useEffect(() => {
    if (finding === undefined) {
      return;
    }
    let isCurrent = true;
    load(task).then(
      loaded => isCurrent && setOutputs(loaded),
      reason => console.warn(`The outputs of ${name} were not read.`, reason)
    );
    return () => {
      isCurrent = false;
    };
  }, [name, finding]);
  const images = outputs.filter(output => hasImage([output])).slice(-1);
  return images.length > 0 ? (
    <Outputs outputs={images} rendermime={rendermime} />
  ) : (
    <p className="groundwork-note">
      <Marked text={shownCode(finding ?? '')} />
    </p>
  );
}

/** Only after an agent compared the findings. Each choice names the agents that work. */
function WhatToDo(props: IPieceProps & { link: ILink }): JSX.Element {
  const { data, link, links, ask, actions, trans } = props;
  const { from, to, differences } = link;
  /** All agents that used the message and made another choice. */
  const others = ({ choice }: IDifference): ITask[] =>
    tasksOf(
      data,
      links
        .filter(
          each =>
            each.from === from &&
            !each.isSettled &&
            each.differences.some(one => one.choice === choice)
        )
        .map(each => each.to)
    );
  const message = (
    { choice }: IDifference,
    option: string,
    name: string
  ): string =>
    choice === undefined
      ? trans.__('Do this: %1, as %2 did', option, name)
      : trans.__('Do this (%1): %2, as %3 did', choice, option, name);
  const option = (
    words: string,
    about: string,
    onTake: () => void,
    isBlocked = false
  ): JSX.Element => (
    <div className="groundwork-option">
      <button
        type="button"
        role="radio"
        aria-checked={false}
        className="groundwork-radio"
        disabled={isBlocked}
        onClick={onTake}
      >
        {words}
        <small>{about}</small>
      </button>
    </div>
  );
  const request = (
    each: IDifference,
    choice: string,
    name: string,
    tasks: ITask[]
  ): JSX.Element =>
    option(
      trans.__('%1, as %2 did', shownCode(choice), shownCode(name)),
      whoWorks(tasks, trans),
      () => ask(tasks, message(each, choice, name)),
      !hasReader(tasks)
    );
  return (
    <>
      <h3>{trans.__('What should they do?')}</h3>
      <div role="radiogroup" aria-label={trans.__('What should they do?')}>
        {differences.map((each, i) => (
          <React.Fragment key={i}>
            {differences.length > 1 && each.choice && (
              <p className="groundwork-note">{shownCode(each.choice)}</p>
            )}
            {request(each, each.from, from, others(each))}
            {request(each, each.to, to, tasksOf(data, [from]))}
          </React.Fragment>
        ))}
        {option(
          trans.__('Both are right'),
          trans.__(
            'No agent works again, and the difference is no longer marked.'
          ),
          () => actions.bothRight([from, to])
        )}
      </div>
    </>
  );
}
