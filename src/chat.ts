import type {
  PersonaManager,
  PersonaSessionRegistry
} from '@jupyter-ai/persona-manager';
import type { IChatModel, IChatTracker, IMessageMetadata } from '@jupyter/chat';
import type { ILabShell, JupyterFrontEnd } from '@jupyterlab/application';
import { PathExt, URLExt } from '@jupyterlab/coreutils';
import { ServerConnection } from '@jupyterlab/services';
import type { ReadonlyJSONObject } from '@lumino/coreutils';
import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';
import type { IToolCallsMetadata } from 'jupyter-chat-components';

import type { RequestedCell } from './format';
import { codeIn, evidenceOf, textIn } from './format';

const OPEN_COMMAND = 'jupyterlab-chat:openWithMessage';

const COMPONENTS_MIME = 'application/vnd.jupyter.chat.components';

/** The time for Jupyter AI to list its agents, in milliseconds. */
const AGENTS_TIMEOUT = 20_000;

/** The time for Jupyter AI to report the state of an agent after a reload. */
const STATE_TIMEOUT = 4000;

/** The time for the chat to choose an agent, and to take a message. */
const CHAT_TIMEOUT = 5000;

export interface IPermission {
  title: string;
  /** The code cells of an answer. Null for any other tool. */
  cells: string[] | null;
  /** The Markdown cells of the answer. */
  text: string[];
  /** The code that runs when the person chooses another option. */
  otherOptions: string[];
  /** The input of any other tool, as text. */
  input: string | null;
  options: { id: string; name: string; rejects?: boolean }[];
  /** Jupyter AI needs both IDs to pass on what the person chose. */
  session: string;
  call: string;
}

export type SentState =
  /** `asks`: the agent waits for the person. `before`: its question. */
  | { kind: 'waiting'; asks: boolean; before?: string }
  | { kind: 'working' }
  /** The person stopped the agent, but it still works. */
  | { kind: 'stopping' }
  | { kind: 'permission'; permission: IPermission };

type Note = NonNullable<IMessageMetadata['groundwork']>;

/** What the page adds to the message of a request about an answer. */
export type IRequest = Pick<
  Note,
  'cell_id' | 'text_hash' | 'words' | 'assumption' | 'double_checks' | 'tasks'
>;

/** With the name of the agent that has it. */
export type IAskedRequest = IRequest & { agent?: string };

/** The names of the tasks in the requests that an agent has not finished. */
export interface IAskedTasks {
  /** In the request that the agent has started. */
  started: string[];
  /** In the request that waits for the agent. */
  waiting: string[];
}

/** The message of a question, with what the server has added to it. */
interface IAsked extends Note {
  id: string;
  agent: string;
  deleted?: boolean;
}

interface IRoom {
  notebook: string;
  model: IChatModel;
  session: PersonaManager;
  /** The messages from before this page opened the chat. */
  earlier: Set<string>;
  /** The messages whose agent has finished. */
  over: Set<string>;
  /** How the person ended the work on a message. */
  endings: Map<string, Ending>;
  /** Refused because the person had stopped the agent. */
  refused: Set<string>;
  timer?: number;
}

/** `closed`: no page was open when the agent needed one. */
export type Ending = 'stopped' | 'rejected' | 'closed';

export interface IEnded {
  notebook: string;
  prompt: string;
  request: IAskedRequest;
  words: string;
  /** Not set when the agent ended by itself. */
  ending?: Ending;
}

export interface IShownMessage {
  words: string;
  /** The first line of the message that the agent answers. */
  question: string;
  notebook?: string;
  agent?: string;
}

export class Chats {
  constructor(private _app: JupyterFrontEnd) {
    this.ready = this._connect().catch(reason => {
      console.debug('The chat of Jupyter AI is not available.', reason);
      this._isMissing = true;
      this._changed.emit();
    });
  }

  /** Settles when it is known whether Jupyter AI is installed. */
  readonly ready: Promise<void>;

  /** An import fails when no extension provides the package. */
  private async _connect(): Promise<void> {
    const [{ IChatTracker }, { IPersonaSessionRegistry }] = await Promise.all([
      import('@jupyter/chat'),
      import('@jupyter-ai/persona-manager')
    ]);
    [this._tracker, this._sessions] = await Promise.all([
      this._app.resolveRequiredService(IChatTracker),
      this._app.resolveRequiredService(IPersonaSessionRegistry)
    ]);
    const keep = this._keepSession.bind(this);
    this._tracker.forEach(keep);
    this._tracker.widgetAdded.connect((_, chat) => keep(chat));
    this._changed.emit();
  }

  /**
   * When one of two views of a chat closes, Jupyter AI 3.3 discards the agents
   * and their state, which the other view still needs. Drop this once it keeps them:
   * https://github.com/jupyter-ai-contrib/jupyter-ai-persona-manager/issues/188
   */
  private _keepSession({ model }: { model: IChatModel }): void {
    model.disposed.connect(() => {
      const session = this._sessions!.get(model.id ?? '');
      const { personas } = session;
      const states = personas.map(({ id }) => session.getPersona(id));
      // Jupyter AI's listener runs after this one.
      void Promise.resolve().then(() => {
        const next = this._sessions!.get(model.id ?? '');
        if (next !== session) {
          next.updateBackendPersonas(personas);
          states.forEach(
            state => state && next.updatePersonaState(state.id, state)
          );
        }
        this._rooms.forEach(room => {
          this._followSession(room);
          this._findChat(room.notebook);
        });
      });
    });
  }

  get isAvailable(): boolean {
    return this._tracker !== undefined;
  }

  /** False until it is known whether Jupyter AI is installed. */
  get isMissing(): boolean {
    return this._isMissing;
  }

  get changed(): ISignal<this, void> {
    return this._changed;
  }

  get ended(): ISignal<this, IEnded> {
    return this._ended;
  }

  /** Null when the chat has no such question, or its agent has finished. */
  state(prompt: string, notebook: string): SentState | null {
    this._findChat(notebook);
    const room = this._rooms.get(notebook);
    const last = room && openIn(room).filter(isAbout(prompt)).pop();
    if (!last) {
      return null;
    }
    const current = currentOf(room, last.agent);
    const permission = pendingPermission(room, last.agent);
    if (current?.question !== prompt) {
      return {
        kind: 'waiting',
        asks: permission !== null,
        ...(current ? { before: current.question } : {})
      };
    }
    if (room.endings.get(current.id) === 'stopped') {
      return { kind: 'stopping' };
    }
    return permission
      ? { kind: 'permission', permission }
      : { kind: 'working' };
  }

  /**
   * The request about an answer that an agent works on. Otherwise the last one,
   * even when it has ended.
   */
  request(prompt: string, notebook: string): IAskedRequest | undefined {
    const room = this._rooms.get(notebook);
    if (!room) {
      return undefined;
    }
    // The chat empties the text of a cancelled message and keeps the rest.
    const own = notedIn(room).filter(isAbout(prompt));
    const asked =
      own.find(({ agent, id }) => currentOf(room, agent)?.id === id) ??
      own.pop();
    return asked && { ...asked, agent: nameOf(room, asked.agent) };
  }

  /** The tasks of a question for which the person asked for agents. */
  askedTasks(prompt: string, notebook: string): IAskedTasks {
    const room = this._rooms.get(notebook);
    const open = room ? openIn(room).filter(isAbout(prompt)) : [];
    const namedIn = (isStarted: boolean): string[] =>
      open
        .filter(
          ({ agent, id }) => (currentOf(room!, agent)?.id === id) === isStarted
        )
        .flatMap(({ tasks = [] }) => tasks);
    return { started: namedIn(true), waiting: namedIn(false) };
  }

  /** Whether an agent works, or has a question that it has not finished. */
  isAsked(notebook: string): boolean {
    const room = this._rooms.get(notebook);
    return (
      room !== undefined && (room.session.processing || openIn(room).length > 0)
    );
  }

  /** The agent goes on with its question after a rename of the notebook. */
  rename(from: string, to: string): void {
    const room = this._rooms.get(from);
    if (room) {
      room.notebook = to;
      this._rooms.delete(from);
      this._rooms.set(to, room);
      this._changed.emit();
    }
  }

  /** Without the chat, the state of its questions is not known. */
  hasChat(notebook: string): boolean {
    return this._findChat(notebook) !== undefined;
  }

  /** Undefined until the chat is open. */
  agentOf(notebook: string): string | undefined {
    const room = this._rooms.get(notebook);
    return room && chosenAgent(room)?.name;
  }

  /** Opens the chat. */
  async agents(notebook: string): Promise<string[]> {
    const room = await this._loadChat(notebook);
    await waitUntil(() => room.session.ready, AGENTS_TIMEOUT);
    return room.session.personas.map(agent => agent.name);
  }

  /** An open chat is not opened again, because that would reset its input. */
  private async _loadChat(notebook: string): Promise<IRoom> {
    await this.ready;
    if (!this._modelOf(notebook)) {
      await this._openInBackground(notebook);
    }
    const model = this._modelOf(notebook);
    if (!model) {
      throw new Error('The chat of Jupyter AI did not open.');
    }
    await model.ready;
    return this._trackChat(notebook, model);
  }

  /** Load the chat of a notebook after a reload, if there is one. */
  async follow(notebook: string): Promise<void> {
    await Promise.all([this.ready, this._app.restored]);
    if (!this.isAvailable || this.hasChat(notebook)) {
      return;
    }
    const { contents } = this._app.serviceManager;
    await contents.get(pathOfChat(notebook), { content: false });
    await this._loadChat(notebook);
    this._changed.emit();
  }

  /** Also finds a chat that was open before a reload. */
  private _findChat(notebook: string): IRoom | undefined {
    const room = this._rooms.get(notebook);
    if (room && !room.model.isDisposed) {
      return room;
    }
    const model = this._modelOf(notebook);
    if (model && !this._loading.has(model)) {
      this._loading.add(model);
      // The messages arrive after the chat.
      void model.ready.then(() => this._trackChat(notebook, model));
    }
    return undefined;
  }

  /** A chat that is open in two places has two models. */
  private _modelOf(notebook: string): IChatModel | undefined {
    const path = pathOfChat(notebook);
    const models = this._tracker
      ?.filter(({ model }) => pathOf(model) === path)
      .map(({ model }) => model);
    return models?.find(({ messages }) => messages.length > 0) ?? models?.[0];
  }

  private async _openInBackground(notebook: string): Promise<void> {
    const { shell } = this._app;
    const before = [...shell.widgets('left')].find(widget => widget.isVisible);
    const main = shell.currentWidget;
    const focused = document.activeElement as HTMLElement | null;
    await this._openChat(notebook);
    if (before) {
      shell.activateById(before.id);
    } else {
      (shell as unknown as Partial<ILabShell>).collapseLeft?.();
    }
    // The side bar takes the focus a moment later.
    await new Promise(resolve => setTimeout(resolve, 0));
    if (main?.node.contains(focused) && shell.currentWidget === main) {
      focused?.focus({ preventScroll: true });
    }
  }

  /**
   * The command creates `untitled.chat` and renames it. When the file browser
   * lists the folder meanwhile, the server answers that the folder is missing.
   */
  private async _openChat(notebook: string): Promise<void> {
    const { contents } = this._app.serviceManager;
    const path = pathOfChat(notebook);
    // The server appends the last chunk, so a chat of another page is kept.
    const empty = {
      type: 'file',
      format: 'text',
      content: '',
      chunk: -1
    } as const;
    await contents
      .get(path, { content: false })
      .catch(() => contents.save(path, empty));
    // Only a chat that is shown gets loaded:
    // https://github.com/jupyterlab/jupyter-chat/issues/45#issuecomment-8163902899
    await this._app.commands.execute(OPEN_COMMAND, chatOf(notebook));
  }

  async open(notebook: string): Promise<void> {
    await this._openChat(notebook);
    await this._loadChat(notebook);
  }

  private _trackChat(notebook: string, model: IChatModel): IRoom {
    const known = this._rooms.get(notebook);
    if (known && !known.model.isDisposed) {
      return known;
    }
    const room =
      known && known.model.id === model.id
        ? known
        : {
            notebook,
            model,
            session: this._sessions!.get(model.id ?? ''),
            earlier: new Set(model.messages.map(({ id }) => id)),
            over: new Set<string>(),
            endings: new Map<string, Ending>(),
            refused: new Set<string>()
          };
    room.model = model;
    const onMessages = (): void => this._update(room);
    model.messagesUpdated.connect(onMessages);
    model.messageChanged.connect(onMessages);
    this._rooms.set(notebook, room);
    this._followSession(room);
    this._update(room);
    return room;
  }

  private _followSession(room: IRoom): void {
    room.session = this._sessions!.get(room.model.id ?? '');
    room.session.changed.connect(this._onSession, this);
  }

  private _onSession(session: PersonaManager): void {
    this._rooms.forEach(room => {
      if (room.session === session) {
        this._update(room);
      }
    });
  }

  /** An agent can ask for permission after the person stopped it. */
  private _refuseLatePermissions(room: IRoom): void {
    for (const { agent, id } of openIn(room)) {
      const permission =
        room.endings.get(id) === 'stopped'
          ? pendingPermission(room, agent)
          : null;
      const option = permission?.options.find(each => each.rejects);
      if (permission && option && !room.refused.has(permission.call)) {
        room.refused.add(permission.call);
        void this._answer(permission, option.id).catch(reason => {
          console.error('The agent did not get the refusal.', reason);
        });
      }
    }
  }

  /**
   * Returns the name of the agent. Jupyter AI gives it the message once it has
   * finished the earlier ones, even when no page is open then.
   */
  async send(
    notebook: string,
    prompt: string,
    text: string,
    request: IRequest = {}
  ): Promise<string | undefined> {
    const room = await this._loadChat(notebook);
    await waitUntil(() => chosenAgent(room) !== undefined, CHAT_TIMEOUT);
    const agent = chosenAgent(room);
    if (!agent) {
      throw new Error('No agent is chosen in the chat of Jupyter AI.');
    }
    // A newer message about the same answer replaces one that waits. A
    // double-check is not about the tasks that agents still have to do.
    this.cancel(prompt, notebook, request.tasks !== undefined);
    const { model } = room;
    const metadata = {
      ...model.input.getMetadata(),
      groundwork: { question: prompt, ...request }
    };
    const id = await model.sendMessage({ body: text, metadata });
    // The chat also gives an ID to a message that a closed connection loses.
    const isTaken = (): boolean => model.messages.some(each => each.id === id);
    await waitUntil(isTaken, CHAT_TIMEOUT);
    if (!isTaken()) {
      throw new Error('The chat of Jupyter AI did not take the message.');
    }
    this._changed.emit();
    return agent.name;
  }

  /** Deletes the messages of a question that its agent has not started. */
  cancel(
    prompt: string,
    notebook: string,
    /** Whether only the requests for agents of its tasks go. */
    onlyTasks = false
  ): void {
    const room = this._rooms.get(notebook);
    if (room) {
      openIn(room)
        .filter(isAbout(prompt))
        .filter(({ agent, id }) => currentOf(room, agent)?.id !== id)
        .filter(({ tasks }) => tasks !== undefined || !onlyTasks)
        .forEach(({ id }) => void room.model.deleteMessage?.(id));
    }
  }

  async stop(notebook: string): Promise<void> {
    const room = this._rooms.get(notebook);
    if (!room) {
      return;
    }
    const current = room.session.personas
      .map(({ id }) => currentOf(room, id))
      .filter(each => each !== undefined);
    current.forEach(({ id }) => room.endings.set(id, 'stopped'));
    for (const asked of current.filter(({ state }) => !state)) {
      this._finish(room, asked);
      // The server stops an agent that starts with a deleted message.
      void room.model.deleteMessage?.(asked.id);
    }
    this._changed.emit();
    this._refuseLatePermissions(room);
    const query = URLExt.objectToQueryString({ chat_id: room.model.id ?? '' });
    await this._post(`api/ai/personas/cancel${query}`, {});
  }

  async answer(permission: IPermission, option: string): Promise<void> {
    const chosen = permission.options.find(each => each.id === option);
    for (const room of this._rooms.values()) {
      const asked = openIn(room).find(
        ({ agent, id }) =>
          currentOf(room, agent)?.id === id &&
          pendingPermission(room, agent)?.call === permission.call
      );
      // An agent can go on after a rejection, so only the last answer counts.
      if (asked && chosen?.rejects) {
        room.endings.set(asked.id, 'rejected');
      } else if (asked) {
        room.endings.delete(asked.id);
      }
    }
    await this._answer(permission, option);
  }

  private async _answer(
    permission: IPermission,
    option: string
  ): Promise<void> {
    // This route is not public. Its replacement:
    // https://github.com/jupyter-ai-contrib/jupyter-ai-persona-manager/pull/134
    await this._post('ai/acp/permissions', {
      session_id: permission.session,
      tool_call_id: permission.call,
      option_id: option
    });
  }

  private _update(room: IRoom): void {
    const started = new Set<string>();
    // An agent takes its messages in their order.
    for (const asked of askedIn(room).reverse()) {
      const { agent, id, state } = asked;
      if (state === 'ended' || started.has(agent)) {
        this._finish(room, asked);
      } else if (state === 'working' && isBusy(room, agent)) {
        // It can need longer to start than the time after a reload.
        room.over.delete(id);
      }
      if (state) {
        started.add(agent);
      }
    }
    this._refuseLatePermissions(room);
    window.clearTimeout(room.timer);
    if (openIn(room).some(({ agent }) => !isBusy(room, agent))) {
      room.timer = window.setTimeout(() => this._endLost(room), STATE_TIMEOUT);
    }
    this._changed.emit();
  }

  /**
   * The server notes no end when an agent could not start, or when the server
   * itself was started again.
   */
  private _endLost(room: IRoom): void {
    const isNew = ({ id }: IAsked): boolean => !room.earlier.has(id);
    for (const asked of openIn(room)) {
      const isStarted = askedIn(room).some(
        each => each.agent === asked.agent && each.state && isNew(each)
      );
      // An agent can need long for the first question, because it starts then.
      const isStarting =
        isNew(asked) && !isStarted && wordsAbout(room, asked) === '';
      if (!isStarting && !isBusy(room, asked.agent)) {
        this._finish(room, asked);
      }
    }
    this._changed.emit();
  }

  private _finish(room: IRoom, asked: IAsked): void {
    const { closed, id, question } = asked;
    if (room.over.has(id)) {
      return;
    }
    room.over.add(id);
    const isForTasks = ({ tasks }: IRequest): boolean => tasks !== undefined;
    const newest = askedIn(room)
      .filter(isAbout(question))
      .filter(each => isForTasks(each) === isForTasks(asked))
      .pop();
    // A newer message of the same kind has an end of its own.
    if (newest?.id === id) {
      const ending = room.endings.get(id) ?? (closed ? 'closed' : undefined);
      this._ended.emit({
        prompt: question,
        notebook: room.notebook,
        request: { ...asked, agent: nameOf(room, asked.agent) },
        words: wordsAbout(room, asked),
        ...(ending ? { ending } : {})
      });
    }
  }

  /** Null for a message of a person. */
  shownMessage(node: HTMLElement): IShownMessage | null {
    const model = this._tracker?.find(chat => chat.node.contains(node))?.model;
    const index = Number(node.dataset.index);
    const message = model?.messages[index];
    if (!model || !message?.sender.bot || message.body.trim() === '') {
      return null;
    }
    const question = model.messages
      .slice(0, index)
      .reverse()
      .find(({ sender }) => !sender.bot);
    const notebook = [...this._rooms.keys()].find(
      each => pathOfChat(each) === pathOf(model)
    );
    const { display_name, name } = message.sender;
    return {
      words: message.body.trim(),
      question: question?.body.trim().split('\n')[0] ?? '',
      ...(notebook ? { notebook } : {}),
      ...((display_name ?? name) ? { agent: display_name ?? name } : {})
    };
  }

  private async _post(path: string, body: ReadonlyJSONObject): Promise<void> {
    const settings = this._app.serviceManager.serverSettings;
    const response = await ServerConnection.makeRequest(
      URLExt.join(settings.baseUrl, path),
      { method: 'POST', body: JSON.stringify(body) },
      settings
    );
    if (!response.ok) {
      throw await ServerConnection.ResponseError.create(response);
    }
  }

  private _isMissing = false;
  private _loading = new WeakSet<IChatModel>();
  private _changed = new Signal<this, void>(this);
  private _ended = new Signal<this, IEnded>(this);
  /** By the path of the notebook. */
  private _rooms = new Map<string, IRoom>();
  private _sessions?: PersonaSessionRegistry;
  /** Undefined without Jupyter AI. */
  private _tracker?: IChatTracker;
}

/** Settles when the condition is true, or after the timeout. */
async function waitUntil(
  condition: () => boolean,
  timeout: number
): Promise<void> {
  const end = performance.now() + timeout;
  while (!condition() && performance.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

function pathOfChat(notebook: string): string {
  return notebook.replace(/\.ipynb$/, '.chat');
}

/** In jupyterlab-chat 0.26.3 and older, the name of a chat is its path. */
function pathOf(model: IChatModel & { path?: string }): string {
  return model.path ?? model.name;
}

/** The arguments that open `data/visits.chat` for `data/visits.ipynb`. */
function chatOf(notebook: string): ReadonlyJSONObject {
  return {
    name: PathExt.basename(notebook, '.ipynb'),
    path: PathExt.dirname(notebook),
    inSidePanel: true
  };
}

/** The input first names a default agent, which may not be installed. */
function chosenAgent({ model, session }: IRoom): { name: string } | undefined {
  const id = model.input.getMetadata().to_persona;
  return session.personas.find(agent => agent.id === id);
}

function nameOf({ session }: IRoom, agent: string): string | undefined {
  return session.personas.find(({ id }) => id === agent)?.name;
}

/** The questions of a chat, in the order in which their agents take them. */
function askedIn(room: IRoom): IAsked[] {
  return notedIn(room).filter(({ deleted }) => !deleted);
}

function notedIn({ model }: IRoom): IAsked[] {
  return model.messages.flatMap(({ id, deleted, metadata }) => {
    const { groundwork: note, to_persona: agent } = metadata ?? {};
    return note && agent ? [{ ...note, id, agent, deleted }] : [];
  });
}

function openIn(room: IRoom): IAsked[] {
  return askedIn(room).filter(({ id }) => !room.over.has(id));
}

function isAbout(prompt: string): (asked: IAsked) => boolean {
  return ({ question }) => question === prompt;
}

function isBusy({ session }: IRoom, agent: string): boolean {
  return session.getPersona(agent)?.processing ?? false;
}

/** The question that an agent works on, or that it starts with in a moment. */
function currentOf(room: IRoom, agent: string): IAsked | undefined {
  const open = openIn(room).filter(each => each.agent === agent);
  return (
    open.find(({ state }) => state === 'working') ??
    // Otherwise it works on a message that the person typed in the chat.
    (isBusy(room, agent) ? undefined : open[0])
  );
}

function wordsAbout(room: IRoom, { agent, id, replies }: IAsked): string {
  const { messages } = room.model;
  const after = messages.slice(messages.findIndex(each => each.id === id) + 1);
  const next = after.findIndex(({ sender }) => !sender.bot);
  const others = new Set(askedIn(room).flatMap(each => each.replies ?? []));
  const own = replies
    ? after.filter(each => replies.includes(each.id))
    : after
        .slice(0, next === -1 ? undefined : next)
        .filter(each => each.sender.username === agent && !others.has(each.id));
  return own
    .map(({ body }) => body.trim())
    .filter(body => body !== '')
    .join('\n\n');
}

interface IOptionInput {
  text?: unknown;
  edits?: { find?: unknown; replace?: unknown }[];
}

/** The answer tool has cells, and other tools can have code. */
interface IToolInput {
  cells?: RequestedCell[];
  assumes?: {
    evidence?: unknown;
    other_options?: IOptionInput[];
  }[];
  code?: unknown;
}

/** Empty for an option without code. */
function codeOfOption({ text, edits }: IOptionInput): string[] {
  const marked = (mark: string, code: unknown): string[] =>
    String(code)
      .split('\n')
      .map(line => `${mark} ${line}`);
  const changes = (edits ?? []).flatMap(({ find, replace }) => [
    ...marked('-', find),
    ...marked('+', replace)
  ]);
  return changes.length > 0
    ? [[`${String(text)}:`, ...changes].join('\n')]
    : [];
}

function textOfInput(input: IToolInput): string | null {
  if (Object.keys(input).length === 0) {
    return null;
  }
  return typeof input.code === 'string'
    ? input.code
    : JSON.stringify(input, null, 2);
}

/** The file of a chat can have questions that no agent of this server asks. */
function pendingPermission(room: IRoom, agent: string): IPermission | null {
  if (!isBusy(room, agent)) {
    return null;
  }
  const since = currentOf(room, agent)?.at ?? 0;
  const messages = room.model.messages.filter(
    ({ sender, time }) => sender.username === agent && time >= since
  );
  for (const message of messages.reverse()) {
    const data = message.mime_model?.metadata?.[COMPONENTS_MIME] as
      IToolCallsMetadata | undefined;
    const call = data?.toolCalls.find(
      each => each.permissionStatus === 'pending'
    );
    if (call) {
      const input = (call.rawInput ?? {}) as IToolInput;
      const isAnswer = Array.isArray(input.cells);
      const assumes = isAnswer ? (input.assumes ?? []) : [];
      const requested = isAnswer ? input.cells! : [];
      const cells = [evidenceOf(assumes) ?? [], codeIn(requested)].flat();
      return {
        title: call.title ?? '',
        cells: isAnswer ? cells.map(String) : null,
        text: textIn(requested).map(String),
        otherOptions: assumes.flatMap(each =>
          (each.other_options ?? []).flatMap(codeOfOption)
        ),
        input: isAnswer ? null : textOfInput(input),
        options: (call.permissionOptions ?? []).map(
          ({ optionId, name, kind }) => ({
            id: optionId,
            name,
            ...(kind?.startsWith('reject') ? { rejects: true } : {})
          })
        ),
        session: call.targetId ?? '',
        call: call.toolCallId
      };
    }
  }
  return null;
}
