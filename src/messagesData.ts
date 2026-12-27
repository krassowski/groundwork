import type { ISharedNotebook } from '@jupyter/ydoc';

import type { IAnswer } from './cells';
import { dependentsOf, readAnswers } from './cells';
import { pathBeside } from './closedNotebooks';
import type { IConversation, ILink } from './messages';
import { linksOf } from './messages';
import type { ITask, ITasksRequest } from './tasks';
import { conversationOf, readTasks, requestsOf, workLimitsOf } from './tasks';

export interface IOpenNotebook {
  path: string;
  notebook: ISharedNotebook;
}

/** An answer that builds on the findings of a question. */
export interface IDependent {
  notebook: string;
  id: string;
  question: string;
}

/** What the tab of the messages shows of a question. */
export interface IMessagesData {
  question: string;
  tasks: ITask[];
  /** Whether the person stopped all agents of the question. */
  halted: boolean;
  /** How many tasks agents can take. By default, all of them. */
  limit?: number;
  conversation: IConversation;
  links: ILink[];
  requests: ITasksRequest[];
  /** Only the ones in open notebooks, and only while agents do tasks again. */
  dependents: IDependent[];
}

function dependentsIn(
  { path, notebook }: IOpenNotebook,
  here: string,
  id: string
): IDependent[] {
  const answers = readAnswers(notebook);
  const direct = answers.filter(({ record }) =>
    record.builds_on?.some(
      link =>
        link.notebook !== undefined &&
        link.id === id &&
        pathBeside(path, link.notebook) === here
    )
  );
  const found: IAnswer[] =
    path === here
      ? dependentsOf(answers, id)
      : direct.flatMap(each => [each, ...dependentsOf(answers, each.id)]);
  return [...new Set(found)].map(answer => ({
    notebook: path,
    id: answer.id,
    question: answer.question
  }));
}

export function messagesData(
  answer: IAnswer,
  /** The first one has the question. */
  notebooks: IOpenNotebook[]
): IMessagesData {
  const [{ path }] = notebooks;
  const conversation = conversationOf(answer);
  const requests = requestsOf(answer);
  const { limit, halted } = workLimitsOf(answer);
  return {
    question: answer.question,
    tasks: readTasks(answer),
    halted: halted === true,
    limit,
    conversation,
    links: linksOf(conversation),
    requests,
    dependents:
      requests.length === 0
        ? []
        : notebooks.flatMap(each => dependentsIn(each, path, answer.id))
  };
}
