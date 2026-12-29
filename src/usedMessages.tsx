import type { TranslationBundle } from '@jupyterlab/translation';
import * as React from 'react';

import { LinkButton } from './controls';
import { shownCode } from './format';
import type { ILink } from './messages';

/** With more names, the last ones are only counted. */
const MAX_NAMES = 8;

/** Puts elements into a translated sentence, in place of `%1`, `%2` and so on. */
export function fill(
  sentence: string,
  parts: { [place: string]: React.ReactNode }
): JSX.Element {
  return (
    <>
      {sentence.split(/(%\d)/).map((piece, i) => (
        <React.Fragment key={i}>{parts[piece] ?? piece}</React.Fragment>
      ))}
    </>
  );
}

/** Such as "Greece, Ireland and Spain", for a text without links. */
export function namesText(names: string[], trans: TranslationBundle): string {
  const isLong = names.length > MAX_NAMES;
  const shown = (isLong ? names.slice(0, MAX_NAMES - 1) : names).map(shownCode);
  const last = isLong
    ? trans.__('%1 others', names.length - shown.length)
    : shown.pop()!;
  return shown.length === 0
    ? last
    : trans.__('%1 and %2', shown.join(', '), last);
}

/** Such as "Greece, Ireland and Spain". */
export function TaskNames(props: {
  names: string[];
  onChoose: (name: string) => void;
  /** What a click does, when it does not open the finding. */
  labelOf?: (name: string) => string;
  /** Shows the names that are only counted. */
  onOthers?: () => void;
  trans: TranslationBundle;
}): JSX.Element {
  const { names, onChoose, labelOf, onOthers, trans } = props;
  const isLong = names.length > MAX_NAMES;
  const shown = isLong ? names.slice(0, MAX_NAMES - 1) : names;
  const pieces: React.ReactNode[] = shown.map(name => (
    <LinkButton
      key={name}
      label={labelOf?.(name)}
      onClick={() => onChoose(name)}
    >
      {shownCode(name)}
    </LinkButton>
  ));
  if (isLong) {
    const others = trans.__('%1 others', names.length - shown.length);
    pieces.push(
      onOthers ? <LinkButton onClick={onOthers}>{others}</LinkButton> : others
    );
  }
  const last = pieces.pop();
  return pieces.length === 0 ? (
    <>{last}</>
  ) : (
    fill(trans.__('%1 and %2', '%1', '%2'), {
      '%1': pieces.map((piece, i) => (
        <React.Fragment key={i}>
          {i > 0 && ', '}
          {piece}
        </React.Fragment>
      )),
      '%2': last
    })
  );
}

/** What an agent did with the message of another one, in one sentence. */
export function linkSentence(
  { from, to, kind, disagrees }: ILink,
  trans: TranslationBundle
): string {
  switch (kind) {
    case 'follows':
      return trans.__(
        '%1 used the message of %2',
        shownCode(to),
        shownCode(from)
      );
    case 'does not fit':
      return trans.__(
        '%1 says that the rule of %2 does not fit',
        shownCode(to),
        shownCode(from)
      );
    default:
      return disagrees
        ? trans.__(
            '%1 says that the rule of %2 does not fit, and chose differently',
            shownCode(to),
            shownCode(from)
          )
        : trans.__(
            '%1 used the message of %2, but chose differently',
            shownCode(to),
            shownCode(from)
          );
  }
}

interface IOtherChoice {
  choice: string;
  disagrees: boolean;
  links: ILink[];
}

/** Agents that used the same message can choose differently from it in the same way. */
function byChoice(
  links: ILink[],
  choiceOf: (link: ILink) => string
): IOtherChoice[] {
  const found = new Map<string, IOtherChoice>();
  for (const link of links) {
    const { disagrees } = link;
    const choice = choiceOf(link);
    const key = JSON.stringify([choice, disagrees]);
    const known = found.get(key) ?? { choice, disagrees, links: [] };
    known.links.push(link);
    found.set(key, known);
  }
  return [...found.values()];
}

export interface IUsedMessagesProps {
  /** The task whose finding is open. */
  name: string;
  links: ILink[];
  /** Whether the agents made several choices, so that a line has to say which one. */
  hasChoices: boolean;
  onChoose: (name: string) => void;
  onCompare: (link: ILink) => void;
  trans: TranslationBundle;
}

/** Below a finding: whose messages its agent used, and who used its own. */
export function UsedMessages(props: IUsedMessagesProps): JSX.Element | null {
  const { name, hasChoices, onChoose, onCompare, trans } = props;
  // Another agent can have written the message before this finding.
  const links = props.links.filter(({ isEarlier }) => !isEarlier);
  const own = links.filter(({ to }) => to === name);
  const users = links.filter(({ from }) => from === name);
  if (own.length + users.length === 0) {
    return null;
  }
  const names = (each: string[]): JSX.Element => (
    <TaskNames names={each} onChoose={onChoose} trans={trans} />
  );
  const compare = (link: ILink): JSX.Element => (
    <>
      {' '}
      <LinkButton
        label={trans.__('Compare %1 and %2', link.from, link.to)}
        onClick={() => onCompare(link)}
      >
        {trans.__('Compare')}
      </LinkButton>
    </>
  );
  /** Empty when they differ in several choices, which "Compare" shows. */
  const chosen = ({ differences }: ILink, side: 'from' | 'to'): string => {
    if (differences.length !== 1) {
      return '';
    }
    const [{ choice, [side]: option }] = differences;
    return hasChoices && choice !== undefined
      ? trans.__('%1 (for "%2")', option, choice)
      : option;
  };
  const ownSentence = (disagrees: boolean, choice: string): string =>
    choice
      ? disagrees
        ? trans.__(
            'Says that the rule of %1 does not fit, and %1 chose: %2.',
            '%1',
            '%2'
          )
        : trans.__('Used the message of %1, but %1 chose: %2.', '%1', '%2')
      : disagrees
        ? trans.__(
            'Says that the rule of %1 does not fit, and chose differently.',
            '%1'
          )
        : trans.__('Used the message of %1, but chose differently.', '%1');
  const usersSentence = ({ disagrees, choice, links }: IOtherChoice): string =>
    choice
      ? disagrees
        ? trans._n(
            '%2 says that its rule does not fit, and chose: %3.',
            '%2 say that its rule does not fit, and chose: %3.',
            links.length,
            '%2',
            '%3'
          )
        : trans.__('%1 used its message, but chose: %2.', '%2', '%3')
      : disagrees
        ? trans._n(
            '%2 says that its rule does not fit, and chose differently.',
            '%2 say that its rule does not fit, and chose differently.',
            links.length,
            '%2'
          )
        : trans.__('%1 used its message, but chose differently.', '%2');
  const other = own.filter(({ kind }) => kind === 'chose differently');
  const same = own.filter(({ kind }) => kind === 'follows');
  const against = own.filter(({ kind }) => kind === 'does not fit');
  const others = users.filter(({ kind }) => kind === 'chose differently');
  const used = users.filter(({ kind }) => kind === 'follows');
  const refused = users.filter(({ kind }) => kind === 'does not fit');
  return (
    <div className="groundwork-used">
      {other.map(link => (
        <div key={link.from} data-differs="true">
          {fill(ownSentence(link.disagrees, chosen(link, 'from')), {
            '%1': names([link.from]),
            '%2': shownCode(chosen(link, 'from'))
          })}
          {compare(link)}
        </div>
      ))}
      {same.length > 0 && (
        <div>
          {fill(
            trans._n(
              'Used the message of %2.',
              'Used the messages of %2.',
              same.length,
              '%2'
            ),
            { '%2': names(same.map(({ from }) => from)) }
          )}
          {same.length === 1 && compare(same[0])}
        </div>
      )}
      {against.map(link => (
        <div key={link.from}>
          {fill(trans.__('Says that the rule of %1 does not fit.', '%1'), {
            '%1': names([link.from])
          })}
          {compare(link)}
        </div>
      ))}
      {byChoice(others, link => chosen(link, 'to')).map(each => (
        <div key={`${each.choice}${each.disagrees}`} data-differs="true">
          {fill(usersSentence(each), {
            '%2': names(each.links.map(({ to }) => to)),
            '%3': shownCode(each.choice)
          })}
          {each.links.length === 1 && compare(each.links[0])}
        </div>
      ))}
      {used.length > 0 && (
        <div>
          {fill(trans.__('Its message was used by %1.', '%1'), {
            '%1': names(used.map(({ to }) => to))
          })}
        </div>
      )}
      {refused.length > 0 && (
        <div>
          {fill(
            trans._n(
              '%2 says that its rule does not fit.',
              '%2 say that its rule does not fit.',
              refused.length,
              '%2'
            ),
            { '%2': names(refused.map(({ to }) => to)) }
          )}
        </div>
      )}
    </div>
  );
}
