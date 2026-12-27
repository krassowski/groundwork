import { PathExt } from '@jupyterlab/coreutils';
import type { TranslationBundle } from '@jupyterlab/translation';
import * as React from 'react';

import { LinkButton } from './controls';
import type { Concern, IFolderAnswer } from './folderAnswers';
import { sharedChoices } from './folderAnswers';

export interface IAnswersListProps {
  /** The answers of the folder, or null until they are read. */
  answers: IFolderAnswer[] | null;
  onShow: (answer: IFolderAnswer) => void;
  /** Use one option in all answers that have the choice. */
  onUseOption: (text: string, keys: string[]) => Promise<void>;
  onWriteSummary: () => Promise<void>;
  trans: TranslationBundle;
}

export function AnswersList(props: IAnswersListProps): JSX.Element {
  const { answers, onWriteSummary, trans } = props;
  const [chosen, setChosen] = React.useState<string | null>(null);
  if (!answers) {
    return (
      <p className="groundwork-agents-empty">
        {trans.__('Reading the notebooks in this folder')}
      </p>
    );
  }
  if (answers.length === 0) {
    return (
      <p className="groundwork-agents-empty">
        {trans.__('The notebooks in this folder have no answers yet.')}
      </p>
    );
  }
  const active = answers.find(each => each.key === chosen);
  return (
    <>
      <ul>
        {answers.map(each => (
          <AnswerRow
            key={each.key}
            {...props}
            row={each}
            relation={active ? relationOf(each, active) : null}
            isChosen={each === active}
            onChoose={() => setChosen(each === active ? null : each.key)}
          />
        ))}
      </ul>
      <Choices {...props} answers={answers} />
      <p className="groundwork-agents-empty">
        <LinkButton onClick={() => void onWriteSummary()}>
          {trans.__('Write a summary of the assumptions')}
        </LinkButton>
      </p>
    </>
  );
}

export function concernWords(
  trans: TranslationBundle
): Record<Concern, string> {
  return {
    failed: trans.__('Its code failed or stopped'),
    choose: trans.__('Waiting for your choice'),
    against: trans.__('The data contradict an assumption'),
    unchecked: trans.__('An assumption could not be checked'),
    disputed: trans.__('Disputed'),
    'uses disputed': trans.__('Builds on a disputed answer'),
    older: trans.__('Out of date, because an answer it builds on has changed'),
    changed: trans.__('Its code has changed since it ran'),
    'not run': trans.__('Has not run'),
    open: trans.__('Has tasks that are not done'),
    tasks: trans.__('Has findings that need a look')
  };
}

type Relation = 'used' | 'user' | null;

function relationOf(each: IFolderAnswer, active: IFolderAnswer): Relation {
  return active.usedBy.includes(each.key)
    ? 'user'
    : each.usedBy.includes(active.key)
      ? 'used'
      : null;
}

function AnswerRow(
  props: IAnswersListProps & {
    row: IFolderAnswer;
    relation: Relation;
    isChosen: boolean;
    onChoose: () => void;
  }
): JSX.Element {
  const { row, relation, isChosen, onChoose, onShow, trans } = props;
  const { answer, concerns, path, uses, usedBy } = row;
  const words = concernWords(trans);
  const links = [
    ...(uses.length > 0
      ? [trans._n('builds on %1 answer', 'builds on %1 answers', uses.length)]
      : []),
    ...(usedBy.length > 0
      ? [
          trans._n(
            '%1 answer builds on this',
            '%1 answers build on this',
            usedBy.length
          )
        ]
      : [])
  ];
  const relations = {
    used: trans.__('it builds on this'),
    user: trans.__('builds on it')
  };
  return (
    <li
      className="groundwork-agent"
      data-state={concerns.length > 0 ? 'look' : 'done'}
      data-relation={relation ?? undefined}
      data-chosen={isChosen || undefined}
    >
      <button
        type="button"
        className="groundwork-agent-main"
        title={trans.__('Show in %1', path)}
        onClick={() => onShow(row)}
      >
        <span className="groundwork-agent-name">{answer.question}</span>
        {relation && (
          <span className="groundwork-agent-time">{relations[relation]}</span>
        )}
        {concerns.map(each => (
          <span key={each} className="groundwork-agent-concern">
            {words[each]}
          </span>
        ))}
      </button>
      <span className="groundwork-agent-links">
        <span>{PathExt.basename(path)}</span>
        {links.length > 0 && (
          <button
            type="button"
            className="groundwork-link"
            aria-pressed={isChosen}
            title={trans.__('Mark these answers in the list')}
            onClick={onChoose}
          >
            {links.join(', ')}
          </button>
        )}
      </span>
    </li>
  );
}

function Choices(
  props: IAnswersListProps & { answers: IFolderAnswer[] }
): JSX.Element | null {
  const { answers, onUseOption, trans } = props;
  const choices = sharedChoices(answers);
  return choices.length === 0 ? null : (
    <section>
      <h3 className="groundwork-agents-heading">
        {trans.__('Choices that several answers share')}
      </h3>
      {choices.map(({ options }) => {
        const keys = options.flatMap(option => option.keys);
        return (
          <div className="groundwork-choice" key={options[0].text}>
            {options.map(option => (
              <div key={option.text}>
                <span>{option.text}</span>
                <span className="groundwork-agent-time">
                  {trans._n('%1 answer', '%1 answers', option.keys.length)}
                </span>
                {option.keys.length < keys.length && (
                  <LinkButton
                    label={trans.__('Use in all answers: %1', option.text)}
                    onClick={() => void onUseOption(option.text, keys)}
                  >
                    {trans.__('Use in all')}
                  </LinkButton>
                )}
              </div>
            ))}
          </div>
        );
      })}
    </section>
  );
}
