import { ServerConnection } from '@jupyterlab/services';
import { CommandRegistry } from '@lumino/commands';
import { Signal } from '@lumino/signaling';

import type { IEnded, IRequest, SentState } from '../chat';
import { Chats } from '../chat';

jest.mock('@jupyter/chat', () => ({ IChatTracker: 'tracker' }), {
  virtual: true
});
jest.mock(
  '@jupyter-ai/persona-manager',
  () => ({ IPersonaSessionRegistry: 'sessions' }),
  { virtual: true }
);

class FakeSession {
  ready = false;
  personas: { id: string; name: string }[] = [];
  changed = new Signal<any, void>(this);

  get processing(): boolean {
    return [...this._states.values()].some(({ processing }) => processing);
  }

  getPersona(id: string): object | undefined {
    return this._states.get(id);
  }

  updateBackendPersonas(personas: { id: string; name: string }[]): void {
    this.ready = true;
    this.personas = personas;
    this.changed.emit();
  }

  updatePersonaState(id: string, { processing }: any): void {
    const before = this._states.get(id)?.processing ?? false;
    this._states.set(id, { id, processing: processing ?? before });
    this.changed.emit();
  }

  private _states = new Map<string, { id: string; processing: boolean }>();
}

class FakeChat {
  id = 'chat-1';
  name = 'visits.chat';
  path?: string;
  ready = Promise.resolve();
  // A chat of JupyterLab has a signal here, and a flag in isDisposed.
  disposed = new Signal<any, void>(this);
  isDisposed = false;
  messages: any[] = [];
  messagesUpdated = new Signal<any, void>(this);
  messageChanged = new Signal<any, any>(this);
  agent = 'codex';
  input = {
    value: 'a draft',
    attachments: [] as string[],
    getMetadata: () => ({ to_persona: this.agent }),
    send: (body: string) => {
      const { attachments, getMetadata } = this.input;
      this.sendMessage({ body, metadata: getMetadata(), attachments });
      this.input.value = '';
      this.input.attachments = [];
    }
  };

  sendMessage(message: object): string {
    return this.add({ ...message, sender: { username: 'ana' } });
  }

  deleteMessage(id: string): void {
    const message = this.messages.find(each => each.id === id);
    Object.assign(message, { body: '', deleted: true });
    this.messagesUpdated.emit();
  }

  add(message: object): string {
    const id = `m${this.messages.length}`;
    this.messages.push({ id, time: this.messages.length, ...message });
    this.messagesUpdated.emit();
    return id;
  }

  reply(body: string, more: object = {}): string {
    return this.add({
      body,
      sender: { username: this.agent, bot: true },
      ...more
    });
  }

  /** As the server does it, in the message of the question. */
  note(question: string, changes: object): void {
    const noteOf = (message: any): any => message.metadata?.groundwork;
    const about = this.messages.filter(
      each => noteOf(each)?.question === question
    );
    const message =
      about.find(each => noteOf(each).state === 'working') ?? about.pop();
    const { groundwork, ...metadata } = message.metadata;
    message.metadata = {
      ...metadata,
      groundwork: { ...groundwork, ...changes }
    };
    this.messagesUpdated.emit();
  }
}

/** A message of the agent that asks for a permission. */
function permissionMessage(call: object = {}): object {
  const toolCalls = [
    {
      toolCallId: 'c',
      title: 'answer_in_notebook',
      permissionStatus: 'pending',
      permissionOptions: [{ optionId: 'allow', name: 'Allow' }],
      targetId: 's',
      ...call
    }
  ];
  const metadata = { 'application/vnd.jupyter.chat.components': { toolCalls } };
  return { mime_model: { metadata } };
}

describe('Chats', () => {
  let chat: FakeChat;
  let chats: Chats;
  let chatAdded: Signal<any, any>;
  let chatPanels: { model: FakeChat; node: HTMLElement }[];
  let onOpen: () => void;
  let opened: number;
  let session: FakeSession;
  let shell: any;
  /** The text of each file on the server. */
  let files: { [path: string]: string };
  let ended: IEnded[];
  let app: any;

  const works = (processing: boolean): void =>
    session.updatePersonaState('codex', { processing });
  const show = (model: FakeChat): void => {
    const panel = { model, node: document.createElement('div') };
    chatPanels.push(panel);
    chatAdded.emit(panel);
  };

  const stateOf = (prompt: string): SentState | null =>
    chats.state(prompt, 'visits.ipynb');
  const send = (
    prompt: string,
    body = 'How long?'
  ): Promise<string | undefined> => chats.send('visits.ipynb', prompt, body);

  /** The agent takes the message of a question. */
  const start = (prompt: string): void => {
    works(true);
    chat.note(prompt, { state: 'working', at: chat.messages.length });
  };

  /** The agent replies with these words, and has finished. */
  const finish = (prompt: string, ...words: string[]): void => {
    const replies = words.map(body => chat.reply(body));
    chat.note(prompt, { state: 'ended', replies });
    works(false);
  };

  /** Another page has sent this question before. */
  const asked = (prompt: string, note: object = {}): void => {
    chat.sendMessage({
      body: 'How long?',
      metadata: {
        to_persona: 'codex',
        groundwork: { question: prompt, ...note }
      }
    });
  };

  /** The chat is open when the page has loaded. */
  const restore = async (): Promise<void> => {
    show(chat);
    await chats.ready;
    chats.hasChat('visits.ipynb');
    await chat.ready;
  };

  /** Jupyter AI reports the states of its agents in this time. */
  const afterStates = async (run: () => unknown): Promise<void> => {
    jest.useFakeTimers({ advanceTimers: true });
    try {
      await run();
      jest.runAllTimers();
    } finally {
      jest.useRealTimers();
    }
  };

  beforeEach(() => {
    chat = new FakeChat();
    chatAdded = new Signal<any, any>({});
    chatPanels = [];
    session = new FakeSession();
    session.updateBackendPersonas([{ id: 'codex', name: 'Codex' }]);
    onOpen = () => show(chat);
    opened = 0;
    const commands = new CommandRegistry();
    commands.addCommand('jupyterlab-chat:openWithMessage', {
      execute: () => {
        opened += 1;
        onOpen();
      }
    });
    shell = {
      widgets: () => [{ id: 'files', isVisible: true }],
      activateById: () => undefined,
      currentWidget: null
    };
    files = { 'visits.chat': '' };
    const contents = {
      get: async (path: string) => {
        if (!(path in files)) {
          throw new Error('Not found');
        }
      },
      save: async (path: string, { content, chunk }: any) => {
        const before = chunk === -1 ? (files[path] ?? '') : '';
        files[path] = before + content;
      }
    };
    const services: { [token: string]: object } = {
      tracker: {
        filter: (test: any) => chatPanels.filter(test),
        find: (test: any) => chatPanels.find(test),
        forEach: (visit: any) => chatPanels.forEach(visit),
        widgetAdded: chatAdded
      },
      sessions: { get: () => session }
    };
    app = {
      commands,
      shell,
      serviceManager: {
        contents,
        serverSettings: ServerConnection.makeSettings()
      },
      restored: Promise.resolve(),
      resolveRequiredService: async (token: any) => services[token]
    };
    chats = new Chats(app);
    ended = [];
    chats.ended.connect((_, each) => ended.push(each));
  });

  it('reports that Jupyter AI is missing once that is known', async () => {
    const missing = async (): Promise<void> => {
      throw new Error('No provider');
    };
    const without = new Chats({ ...app, resolveRequiredService: missing });
    const known: boolean[] = [without.isMissing];
    without.changed.connect(() => known.push(without.isMissing));
    await without.ready;
    expect(known).toEqual([false, true]);
  });

  it('names the agents of a chat', async () => {
    expect(await chats.agents('visits.ipynb')).toEqual(['Codex']);
  });

  it('gives the name of the agent that got the question', async () => {
    expect(await send('q1')).toBe('Codex');
  });

  it('keeps what the person has typed in the chat', async () => {
    await send('q1');
    expect(chat.input.value).toBe('a draft');
  });

  it('leaves a file in the draft of the person', async () => {
    chat.input.attachments = ['visits.csv'];
    await send('q1');
    expect([chat.messages[0].attachments, chat.input.attachments]).toEqual([
      undefined,
      ['visits.csv']
    ]);
  });

  it('creates the chat of a notebook under its name before it opens', async () => {
    files = {};
    let before: string[] = [];
    onOpen = () => {
      before = Object.keys(files);
      show(chat);
    };
    await send('q1');
    expect(before).toEqual(['visits.chat']);
  });

  it('keeps a chat that another page has just created', async () => {
    app.serviceManager.contents.get = async () => {
      files['visits.chat'] = 'a question';
      throw new Error('Not found');
    };
    await send('q1');
    expect(files['visits.chat']).toBe('a question');
  });

  it('finds a chat that has a title', async () => {
    Object.assign(chat, { name: 'Long visits', path: 'visits.chat' });
    await restore();
    expect(chats.hasChat('visits.ipynb')).toBe(true);
  });

  it('gives the answer from the chat that has the messages', async () => {
    await send('q1');
    start('q1');
    onOpen = () =>
      chatPanels.unshift({ ...chatPanels[0], model: new FakeChat() });
    await chats.open('visits.ipynb');
    finish('q1', 'Two hours.');
    expect(ended.map(({ words }) => words)).toEqual(['Two hours.']);
  });

  describe('when one of two views of the chat closes', () => {
    beforeEach(async () => {
      await send('q1');
      start('q1');
      const closed = chat;
      chat = new FakeChat();
      chat.messages = closed.messages;
      chatPanels = [];
      show(chat);
      // Jupyter AI discards the agents and their state.
      closed.disposed.connect(() => (session = new FakeSession()));
      closed.isDisposed = true;
      closed.disposed.emit();
      chats.hasChat('visits.ipynb');
      await chat.ready;
      chats.hasChat('visits.ipynb');
    });

    it('still shows that the agent works', () => {
      session.updatePersonaState('codex', { usage: 1 });
      expect(stateOf('q1')).toEqual({ kind: 'working' });
    });

    it('gives the answer of the agent', () => {
      finish('q1', 'Two hours.');
      expect(ended.map(({ words }) => words)).toEqual(['Two hours.']);
    });

    it('still names the agents', async () => {
      expect(await chats.agents('visits.ipynb')).toEqual(['Codex']);
    });
  });

  it('does not open a chat again that is open', async () => {
    await chats.agents('visits.ipynb');
    await send('q1');
    expect(opened).toBe(1);
  });

  it('gives no state of a question in a copy of the notebook', async () => {
    await send('q1');
    expect(chats.state('q1', 'visits-Copy1.ipynb')).toBeNull();
  });

  it('follows a question when the person renames the notebook', async () => {
    await send('q1');
    chats.rename('visits.ipynb', 'waits.ipynb');
    expect(chats.state('q1', 'waits.ipynb')).toEqual({ kind: 'working' });
  });

  it('has a question until its agent has finished it', async () => {
    const before = chats.isAsked('visits.ipynb');
    await send('q1');
    start('q1');
    const during = chats.isAsked('visits.ipynb');
    finish('q1');
    expect([before, during, chats.isAsked('visits.ipynb')]).toEqual([
      false,
      true,
      false
    ]);
  });

  it('puts the ID of the question into its message', async () => {
    await send('q1');
    expect(chat.messages[0].metadata).toEqual({
      to_persona: 'codex',
      groundwork: { question: 'q1' }
    });
  });

  describe('for a request about an answer', () => {
    const request = {
      cell_id: 'c1',
      text_hash: '5-ab',
      words: 'in hours',
      assumption: 0
    };
    const ask = (): Promise<string | undefined> =>
      chats.send('visits.ipynb', 'a', 'Change it', request);

    it('keeps it in its message', async () => {
      await ask();
      expect(chat.messages[0].metadata.groundwork).toEqual({
        question: 'a',
        ...request
      });
    });

    it('gives it with the name of its agent after a reload', async () => {
      asked('a', request);
      await restore();
      expect(chats.request('a', 'visits.ipynb')).toMatchObject({
        ...request,
        agent: 'Codex'
      });
    });

    it('still gives it once the person has cancelled it', async () => {
      await send('q1');
      start('q1');
      await ask();
      chats.cancel('a', 'visits.ipynb');
      expect(chats.request('a', 'visits.ipynb')).toMatchObject(request);
    });
  });

  it('tells when a closed connection loses the message', async () => {
    chat.sendMessage = () => 'lost';
    await chats.agents('visits.ipynb');
    jest.useFakeTimers();
    const failed = expect(send('q1')).rejects.toThrow('did not take');
    await jest.advanceTimersByTimeAsync(6000);
    jest.useRealTimers();
    await failed;
    expect(stateOf('q1')).toBeNull();
  });

  describe('with a second question', () => {
    const waits = { kind: 'waiting', asks: false };

    beforeEach(async () => {
      await send('q1');
      start('q1');
      await send('q2', 'How many?');
    });

    it('sends it while the agent works on the first', () => {
      expect(chat.messages.map(each => each.body)).toEqual([
        'How long?',
        'How many?'
      ]);
    });

    it('lets it wait for the first', () => {
      expect(['q1', 'q2'].map(stateOf)).toEqual([
        { kind: 'working' },
        { ...waits, before: 'q1' }
      ]);
    });

    it('works on it once the first has ended', () => {
      finish('q1');
      start('q2');
      expect(stateOf('q2')).toEqual({ kind: 'working' });
    });

    it('lets it wait for a message that the person typed in the chat', () => {
      finish('q1');
      works(true);
      expect(stateOf('q2')).toEqual(waits);
    });

    it('gives each one the replies to it', () => {
      const [first, second] = ['Two hours.', '40 visits.'].map(body =>
        chat.reply(body)
      );
      chat.note('q1', { state: 'ended', replies: [first] });
      chat.note('q2', { state: 'ended', replies: [second] });
      expect(ended.map(({ prompt, words }) => [prompt, words])).toEqual([
        ['q1', 'Two hours.'],
        ['q2', '40 visits.']
      ]);
    });

    it('deletes its message when the person cancels it', () => {
      chats.cancel('q2', 'visits.ipynb');
      expect(chat.messages.map(each => each.deleted)).toEqual([
        undefined,
        true
      ]);
    });

    it('does not cancel the one that the agent works on', () => {
      chats.cancel('q1', 'visits.ipynb');
      expect(stateOf('q1')).toEqual({ kind: 'working' });
    });

    it('gives the tasks of the request that has started and of the one that waits', async () => {
      const request = (tasks: string[]): Promise<unknown> =>
        chats.send('visits.ipynb', 'q3', 'Go on', { tasks });
      await request(['Chile']);
      finish('q1');
      finish('q2');
      start('q3');
      await request(['Peru', 'Iran']);
      expect(chats.askedTasks('q3', 'visits.ipynb')).toEqual({
        started: ['Chile'],
        waiting: ['Peru', 'Iran']
      });
    });

    it('gives no tasks of another question', async () => {
      await chats.send('visits.ipynb', 'q3', 'Go on', { tasks: ['Chile'] });
      expect(chats.askedTasks('q2', 'visits.ipynb').waiting).toEqual([]);
    });

    it('shows that the agent waits for the person', () => {
      chat.reply('', permissionMessage());
      expect(stateOf('q2')).toEqual({ ...waits, asks: true, before: 'q1' });
    });

    it('works on both when another agent has it', async () => {
      chat.agent = 'claude';
      session.updateBackendPersonas([
        ...session.personas,
        { id: 'claude', name: 'Claude' }
      ]);
      await send('q3');
      expect(['q1', 'q3'].map(stateOf)).toEqual([
        { kind: 'working' },
        { kind: 'working' }
      ]);
    });
  });

  it('keeps only the newest message about an answer that waits', async () => {
    await send('q1');
    start('q1');
    await send('q1', 'Go on with Chile');
    await send('q1', 'Go on with Peru');
    expect(chat.messages.map(each => each.body)).toEqual([
      'How long?',
      '',
      'Go on with Peru'
    ]);
  });

  describe('with a double-check of the findings', () => {
    const sendAbout = (body: string, request: IRequest): Promise<unknown> =>
      chats.send('visits.ipynb', 'q1', body, request);
    const waits = (): string[] =>
      chat.messages.filter(({ deleted }) => !deleted).map(({ body }) => body);

    describe('that waits', () => {
      beforeEach(async () => {
        await send('q2');
        start('q2');
        await sendAbout('Double-check', { double_checks: 3 });
      });

      it('keeps it when the person asks for agents', async () => {
        await sendAbout('Go on', { tasks: ['Chile'] });
        expect(waits()).toEqual(['How long?', 'Double-check', 'Go on']);
      });

      it('keeps it when the person takes the request for agents back', async () => {
        await sendAbout('Go on', { tasks: ['Chile'] });
        chats.cancel('q1', 'visits.ipynb', true);
        expect(waits()).toEqual(['How long?', 'Double-check']);
      });

      it('deletes both when the person cancels them', async () => {
        await sendAbout('Go on', { tasks: ['Chile'] });
        chats.cancel('q1', 'visits.ipynb');
        expect(waits()).toEqual(['How long?']);
      });
    });

    describe('that the agent does before a request for agents', () => {
      beforeEach(async () => {
        await sendAbout('Double-check', { double_checks: 3 });
        start('q1');
        await sendAbout('Go on', { tasks: ['Chile'] });
      });

      it('gives the request that the agent works on', () => {
        expect(chats.request('q1', 'visits.ipynb')?.double_checks).toBe(3);
      });

      it('gives the end of each one', () => {
        finish('q1', 'No mistake.');
        start('q1');
        finish('q1', 'Done.');
        expect(ended.map(each => each.request.double_checks)).toEqual([
          3,
          undefined
        ]);
      });
    });
  });

  describe('with a notebook in front', () => {
    let field: HTMLInputElement;

    beforeEach(() => {
      const other = document.createElement('input');
      const node = document.createElement('div');
      field = document.createElement('input');
      node.append(field);
      document.body.replaceChildren(node, other);
      shell.currentWidget = { node };
      shell.activateById = () => other.focus();
      field.focus();
    });

    it('leaves the keyboard where it is when it opens a chat', async () => {
      await chats.agents('visits.ipynb');
      expect(document.activeElement).toBe(field);
    });

    it('does not take the keyboard from another notebook', async () => {
      onOpen = () => {
        show(chat);
        shell.currentWidget = { node: document.createElement('div') };
      };
      await chats.agents('visits.ipynb');
      expect(document.activeElement).not.toBe(field);
    });
  });

  describe('after a reload', () => {
    it('loads the chat of a notebook', async () => {
      await chats.follow('visits.ipynb');
      expect(opened).toBe(1);
    });

    it('creates no chat for a notebook without one', async () => {
      files = {};
      await chats.follow('visits.ipynb').catch(() => undefined);
      expect(opened).toBe(0);
    });
  });

  it('gives a message of the agent with the question before it', async () => {
    await chats.agents('visits.ipynb');
    chat.input.send('How long?');
    chat.reply('Two hours.', { sender: { bot: true, display_name: 'Codex' } });
    const [{ node }] = chatPanels;
    node.innerHTML = '<div data-index="0"></div><div data-index="1"></div>';
    expect(chats.shownMessage(node.lastElementChild as HTMLElement)).toEqual({
      words: 'Two hours.',
      question: 'How long?',
      notebook: 'visits.ipynb',
      agent: 'Codex'
    });
  });

  it('gives the words of the agent when it ends', async () => {
    await send('q1');
    start('q1');
    finish('q1', 'I count them.', 'Two hours.');
    expect(ended).toEqual([
      {
        notebook: 'visits.ipynb',
        prompt: 'q1',
        request: expect.objectContaining({ agent: 'Codex' }),
        words: 'I count them.\n\nTwo hours.'
      }
    ]);
  });

  it('tells that no page was open for the answer', async () => {
    await send('q1');
    start('q1');
    chat.note('q1', { closed: true });
    finish('q1');
    expect(ended.map(({ ending }) => ending)).toEqual(['closed']);
  });

  it('gives only the end of the newest message about a question', async () => {
    await send('q1');
    start('q1');
    await send('q1', 'Go on with Chile');
    finish('q1', 'Two hours.');
    start('q1');
    finish('q1', 'Three hours.');
    expect(ended.map(({ words }) => words)).toEqual(['Three hours.']);
  });

  describe('when the person stops the agent', () => {
    let post: jest.SpyInstance;

    beforeEach(async () => {
      post = jest
        .spyOn(ServerConnection, 'makeRequest')
        .mockResolvedValue({ ok: true } as Response);
      await send('q1');
    });

    afterEach(() => post.mockRestore());

    it('shows that the agent has not finished yet', async () => {
      start('q1');
      await chats.stop('visits.ipynb');
      expect(stateOf('q1')).toEqual({ kind: 'stopping' });
    });

    it('tells who ended the work', async () => {
      start('q1');
      await chats.stop('visits.ipynb');
      finish('q1');
      expect(ended.map(({ ending }) => ending)).toEqual(['stopped']);
    });

    it('refuses what the agent asks later', async () => {
      const options = [{ optionId: 'no', name: 'No', kind: 'reject_once' }];
      start('q1');
      await chats.stop('visits.ipynb');
      chat.reply('', permissionMessage({ permissionOptions: options }));
      const [url, { body }] = post.mock.calls.pop();
      expect([url, JSON.parse(body).option_id]).toEqual([
        expect.stringContaining('ai/acp/permissions'),
        'no'
      ]);
    });

    it('deletes a question that the agent has not started', async () => {
      await chats.stop('visits.ipynb');
      expect([chat.messages[0].deleted, ended[0].ending]).toEqual([
        true,
        'stopped'
      ]);
    });
  });

  describe('with questions from before a reload', () => {
    it('finds each one that is open', async () => {
      asked('q1', { state: 'working', at: 0 });
      asked('q2');
      works(true);
      await restore();
      expect(['q1', 'q2'].map(stateOf)).toEqual([
        { kind: 'working' },
        { kind: 'waiting', asks: false, before: 'q1' }
      ]);
    });

    it('gives the answers from the time without a page', async () => {
      asked('q1');
      finish('q1', 'Two hours.');
      await restore();
      expect(ended.map(({ words }) => words)).toEqual(['Two hours.']);
    });

    it('ends one before a later one that the agent has started', async () => {
      asked('q1', { state: 'working', at: 0 });
      asked('q2', { state: 'working', at: 1 });
      works(true);
      await restore();
      expect(stateOf('q1')).toBeNull();
    });

    it('keeps one until the agents have reported their states', async () => {
      asked('q1');
      await restore();
      session.changed.emit();
      expect(stateOf('q1')).toEqual({ kind: 'working' });
    });

    it('ends one when no agent works', async () => {
      asked('q1', { state: 'working', at: 0 });
      await afterStates(restore);
      expect(stateOf('q1')).toBeNull();
    });

    it('finds one again whose agent needs long to start', async () => {
      asked('q1');
      await afterStates(restore);
      start('q1');
      expect(stateOf('q1')).toEqual({ kind: 'working' });
    });
  });

  describe('when the server notes nothing', () => {
    it('gives the reason why the agent could not start', async () => {
      await afterStates(async () => {
        await send('q1');
        chat.reply('Sign in first.');
      });
      expect(ended.map(({ words }) => words)).toEqual(['Sign in first.']);
    });

    it('waits for an agent that starts with its first question', async () => {
      await afterStates(() => send('q1'));
      expect(stateOf('q1')).toEqual({ kind: 'working' });
    });

    it('ends the questions that waited when the server was started again', async () => {
      await afterStates(async () => {
        await send('q1');
        start('q1');
        await send('q2');
        works(false);
      });
      expect(['q1', 'q2'].map(stateOf)).toEqual([null, null]);
    });
  });

  it('shows no permission of a question from before', async () => {
    chat.reply('', permissionMessage());
    await send('q1');
    start('q1');
    expect(stateOf('q1')).toEqual({ kind: 'working' });
  });

  it('shows no permission when no agent works', async () => {
    asked('q1');
    chat.reply('', permissionMessage());
    await restore();
    expect(stateOf('q1')).toEqual({ kind: 'working' });
  });

  it('shows what the agent asks', async () => {
    await send('q1');
    start('q1');
    const rawInput = {
      cells: ['1 + 1', { cell_type: 'markdown', source: 'The *median*.' }],
      assumes: [
        {
          text: 'a',
          evidence: 'min(x)',
          other_options: [
            { text: 'b', edits: [{ find: 'x', replace: 'y' }] },
            { text: 'c' }
          ]
        }
      ]
    };
    chat.reply('', permissionMessage({ rawInput }));
    expect(stateOf('q1')).toEqual({
      kind: 'permission',
      permission: {
        title: 'answer_in_notebook',
        cells: ['min(x)', '1 + 1'],
        text: ['The *median*.'],
        otherOptions: ['b:\n- x\n+ y'],
        input: null,
        options: [{ id: 'allow', name: 'Allow' }],
        session: 's',
        call: 'c'
      }
    });
  });
});
