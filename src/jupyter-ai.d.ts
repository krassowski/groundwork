// The parts of Jupyter AI's packages that this extension uses. The packages
// themselves would add 42 packages to the development environment.

declare module '@jupyter/chat' {
  import type { IWidgetTracker } from '@jupyterlab/apputils';
  import type { Token } from '@lumino/coreutils';
  import type { ISignal } from '@lumino/signaling';
  import type { Widget } from '@lumino/widgets';

  export interface IMessageMetadata {
    to_persona?: string | null;
    /** Not from Jupyter AI. The page adds it to each question that it sends. */
    groundwork?: {
      /** The ID of the question, or of the answer that the person asks about. */
      question: string;
      /** The cell of the answer, and a hash of its text. */
      cell_id?: string;
      text_hash?: string;
      /** What the person typed. */
      words?: string;
      /** The place of the assumption that the words are about, from 0. */
      assumption?: number;
      /** How many findings the agent has to double-check. */
      double_checks?: number;
      /** The names of the tasks that need an agent. */
      tasks?: string[];
      /** The server adds the other keys, in chat.py. */
      state?: 'working' | 'ended';
      /** When the agent started, in seconds. */
      at?: number;
      /** The IDs of the messages of the agent. */
      replies?: string[];
      /** No page was open when the agent needed one. */
      closed?: boolean;
    };
  }

  export interface IMessageContent {
    id: string;
    body: string;
    /** In seconds. */
    time: number;
    sender: {
      username: string;
      bot?: boolean;
      name?: string;
      display_name?: string;
    };
    metadata?: IMessageMetadata;
    mime_model?: { metadata?: { [type: string]: unknown } };
    deleted?: boolean;
  }

  export interface IChatModel {
    id?: string;
    name: string;
    readonly ready: Promise<string>;
    readonly messages: IMessageContent[];
    readonly messagesUpdated: ISignal<IChatModel, void>;
    readonly messageChanged: ISignal<IChatModel, IMessageContent>;
    readonly input: { getMetadata: () => IMessageMetadata };
    isDisposed: boolean;
    readonly disposed: ISignal<IChatModel, void>;
    sendMessage: (
      message: Pick<IMessageContent, 'body' | 'metadata'>
    ) => Promise<string | null> | string | null;
    deleteMessage?: (id: string) => Promise<boolean | void> | boolean | void;
  }

  export type IChatTracker = IWidgetTracker<Widget & { model: IChatModel }>;
  export const IChatTracker: Token<IChatTracker>;
}

declare module '@jupyter-ai/persona-manager' {
  import type { Token } from '@lumino/coreutils';
  import type { ISignal } from '@lumino/signaling';

  export interface PersonaOption {
    id: string;
    name: string;
  }

  export interface PersonaSessionState {
    readonly id: string;
    readonly processing: boolean;
  }

  /** The agents of one chat. */
  export interface PersonaManager {
    readonly ready: boolean;
    readonly personas: PersonaOption[];
    /** Whether any agent works. */
    readonly processing: boolean;
    readonly changed: ISignal<PersonaManager, void>;
    /** Undefined until the agent has reported its state. */
    getPersona(id: string): PersonaSessionState | undefined;
    updateBackendPersonas(personas: PersonaOption[]): void;
    updatePersonaState(id: string, state: PersonaSessionState): void;
  }

  export interface PersonaSessionRegistry {
    get(chatId: string): PersonaManager;
  }

  export const IPersonaSessionRegistry: Token<PersonaSessionRegistry>;
}

declare module 'jupyter-chat-components' {
  export interface IToolCallsMetadata {
    toolCalls: {
      toolCallId: string;
      title?: string;
      rawInput?: unknown;
      permissionStatus?: 'pending' | 'resolved';
      permissionOptions?: { optionId: string; name: string; kind?: string }[];
      targetId?: string;
    }[];
  }
}
