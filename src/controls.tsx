import type { IOutput } from '@jupyterlab/nbformat';
import { OutputAreaModel, SimplifiedOutputArea } from '@jupyterlab/outputarea';
import type { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import type { TranslationBundle } from '@jupyterlab/translation';
import { caretDownIcon } from '@jupyterlab/ui-components';
import { MessageLoop } from '@lumino/messaging';
import { Widget } from '@lumino/widgets';
import * as React from 'react';

import type { IconName } from './assumptionIcons';
import { ASSUMPTION_ICONS, iconLabels } from './assumptionIcons';
import type { IShownFact } from './cells';
import type { IEdit } from './format';
import { piecesOfText, shownCode } from './format';
import type { StopReason } from './kernel';
import { watchSentences } from './sentence';

/** Keys such as Enter would act on the notebook without this attribute. */
const NO_SHORTCUTS = { 'data-lm-suppress-shortcuts': 'true' };

export interface IOptionChoice {
  text: string;
  edits: IEdit[];
  noCode: boolean;
  blocked: string | null;
}

export interface IAssumptionControlsProps {
  /** The first option, which names the assumption for a screen reader. */
  label: string;
  icon?: IconName;
  options: IOptionChoice[];
  /** Null until the person chooses. */
  used: number | null;
  choosing?: boolean;
  running: boolean;
  /** What the evidence shows about the option in use. */
  fact?: IShownFact | null;
  needsCellsAbove: () => Promise<boolean>;
  onTake: (option: number) => void;
  onKeep?: () => void;
  /** Set when the code uses another option than the text, or none (null). */
  inCode?: number | null;
  /** Change the text to the option that the code uses. */
  onCorrect?: (option: number) => void;
  others?: number;
  onTakeInOthers?: () => void;
  /** Null without a chat. */
  agent: string | null;
  /** The words of a request that gave no new answer. */
  draft?: string;
  /** Without a chat, the request is copied. Settles with false when it failed. */
  onAsk: (words: string) => Promise<boolean>;
  trans: TranslationBundle;
}

export function stopReasonText(
  stopReason: StopReason,
  trans: TranslationBundle
): string {
  switch (stopReason) {
    case 'no kernel':
      return trans.__('The notebook has no kernel.');
    case 'dialog open':
      return trans.__('JupyterLab is waiting for your choice in a dialog.');
    case 'waits for text':
      return trans.__('The kernel is waiting for text that you have to type.');
    case 'cell above failed':
      return trans.__('A cell above failed.');
    case 'kernel stopped':
      return trans.__('The kernel stopped.');
    case 'interrupted':
      return trans.__('You interrupted the code.');
  }
}

interface IDrawingProps {
  children: React.ReactNode;
  onError?: () => void;
  /** What the page has in place of a drawing that failed. */
  fallback?: React.ReactNode;
}

/** Tells when React cannot draw, such as with the data of a damaged file. */
export class Drawing extends React.Component<
  IDrawingProps,
  { hasFailed: boolean }
> {
  static getDerivedStateFromError(): { hasFailed: boolean } {
    return { hasFailed: true };
  }

  state = { hasFailed: false };

  componentDidCatch(): void {
    this.props.onError?.();
  }

  componentDidUpdate({ children }: IDrawingProps): void {
    if (this.state.hasFailed && children !== this.props.children) {
      this.setState({ hasFailed: false });
    }
  }

  render(): React.ReactNode {
    const { children, fallback = null } = this.props;
    return this.state.hasFailed ? fallback : children;
  }
}

export function LinkButton(props: {
  onClick: () => void;
  expanded?: boolean;
  label?: string;
  buttonRef?: React.Ref<HTMLButtonElement>;
  children: React.ReactNode;
}): JSX.Element {
  const { onClick, expanded, label, buttonRef, children } = props;
  return (
    <button
      ref={buttonRef}
      type="button"
      className="groundwork-link"
      aria-expanded={expanded}
      aria-label={label}
      onClick={onClick}
      {...NO_SHORTCUTS}
    >
      {children}
    </button>
  );
}

export function AssumptionControls(
  props: IAssumptionControlsProps
): JSX.Element {
  const { label, options, used, choosing, fact, trans } = props;
  const { onKeep, inCode, onCorrect, others, onTakeInOthers } = props;
  const [isOpen, setOpen] = React.useState(false);
  const changeButton = React.useRef<HTMLButtonElement>(null);
  const open = isOpen || (choosing && options.length > 1);
  const canChange = options.length > 1 || props.agent !== null;
  const controls = (
    <span className="groundwork-controls">
      {props.icon && <AssumptionIcon name={props.icon} trans={trans} />}
      {used === null && (
        <span className="groundwork-note">{trans.__('Not chosen yet')}</span>
      )}
      {fact?.against && !choosing && (
        <span
          className="groundwork-against"
          data-state={fact.kept ? 'kept' : 'open'}
        >
          {fact.kept ? (
            trans.__('You kept this')
          ) : (
            <LinkButton
              label={trans.__('Keep it anyway: %1', label)}
              onClick={() => onKeep?.()}
            >
              {trans.__('Keep it anyway')}
            </LinkButton>
          )}
        </span>
      )}
      {inCode !== undefined && !choosing && (
        <span className="groundwork-against" data-state="code">
          {trans.__('The code does not do this any more.')}{' '}
          {inCode !== null && (
            <LinkButton onClick={() => onCorrect?.(inCode)}>
              {trans.__('Change the text to: %1', options[inCode].text)}
            </LinkButton>
          )}
        </span>
      )}
      {canChange && !choosing && (
        <LinkButton
          expanded={open}
          label={trans.__('Change the assumption: %1', label)}
          buttonRef={changeButton}
          onClick={() => setOpen(!open)}
        >
          {trans.__('Change')}
          <caretDownIcon.react tag="span" className="groundwork-caret" />
        </LinkButton>
      )}
      {!open && used !== null && used > 0 && (
        <Changes edits={options[used].edits} />
      )}
      {!choosing && Boolean(others) && (
        <span className="groundwork-note groundwork-others">
          {trans._n(
            '%1 other answer uses a different option.',
            '%1 other answers use a different option.',
            others!
          )}{' '}
          <LinkButton onClick={() => onTakeInOthers?.()}>
            {trans._n('Change it too', 'Change them too', others!)}
          </LinkButton>
        </span>
      )}
      {open && (
        <OptionList
          {...props}
          onTake={option => {
            changeButton.current?.focus({ preventScroll: true });
            setOpen(false);
            props.onTake(option);
          }}
          onAsk={words =>
            props.onAsk(words).then(isSent => {
              if (isSent && props.agent !== null) {
                setOpen(false);
              }
              return isSent;
            })
          }
        />
      )}
    </span>
  );
  // The words of the option come before, unless the person has not chosen it.
  const words = fact && used !== null ? factWords(fact, trans) : '';
  return (
    <>
      {words && ` (${words})`}
      {controls}
    </>
  );
}

function factWords(
  { text, against }: IShownFact,
  trans: TranslationBundle
): string {
  if (!against) {
    return text;
  }
  return text
    ? trans.__('the data disagree: %1', text)
    : trans.__('the data disagree');
}

/** In the place of the bullet. A screen reader has the words of the assumption. */
function AssumptionIcon(props: {
  name: IconName;
  trans: TranslationBundle;
}): JSX.Element {
  const { name, trans } = props;
  const Icon = ASSUMPTION_ICONS[name];
  return (
    <Icon.react
      tag="span"
      className="groundwork-assumption-icon"
      title={iconLabels(trans)[name]}
    />
  );
}

function OptionList(props: IAssumptionControlsProps): JSX.Element {
  const { label, options, used, choosing, running, onTake } = props;
  const { needsCellsAbove, trans } = props;
  const list = React.useRef<HTMLSpanElement>(null);
  const [runsAbove, setRunsAbove] = React.useState(false);
  React.useEffect(() => {
    needsCellsAbove().then(setRunsAbove, () => setRunsAbove(false));
  }, [running]);

  /** The arrow keys only move the focus, because a choice runs code. */
  const onKeyDown = (event: React.KeyboardEvent): void => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const radios = [
      ...list.current!.querySelectorAll<HTMLElement>('[role="radio"]')
    ];
    const place = radios.indexOf(document.activeElement as HTMLElement);
    if (step && place !== -1) {
      event.preventDefault();
      radios[(place + step + radios.length) % radios.length].focus();
    }
  };

  const withCode = options.map((option, index) => ({ option, index }));
  return (
    <span className="groundwork-option-list" ref={list} onKeyDown={onKeyDown}>
      <span
        role="radiogroup"
        aria-label={used === null ? trans.__('Not chosen yet') : label}
        hidden={options.length < 2}
      >
        {withCode
          .filter(({ option }) => !option.noCode)
          .map(({ option, index }) => (
            <span className="groundwork-option" key={index}>
              <button
                type="button"
                role="radio"
                className="groundwork-radio"
                aria-checked={index === used}
                disabled={
                  running || (index !== used && option.blocked !== null)
                }
                onClick={() => index !== used && onTake(index)}
                {...NO_SHORTCUTS}
              >
                <Marked text={option.text} />
              </button>
              {index !== used && option.blocked !== null && (
                <span className="groundwork-note">{option.blocked}</span>
              )}
              {used !== null && index !== used && (
                <Changes edits={option.edits} />
              )}
            </span>
          ))}
      </span>
      {withCode
        .filter(({ option }) => option.noCode)
        .map(({ option, index }) => (
          <OptionWithoutCode key={index} {...props} option={option} />
        ))}
      <span className="groundwork-note">
        {choosing || options.filter(option => !option.noCode).length < 2
          ? null
          : running
            ? trans.__('The answer is running.')
            : runsAbove
              ? trans.__(
                  'Choosing another option changes the code and runs it, together with the cells above. No agent is called.'
                )
              : trans.__(
                  'Choosing another option changes the code and runs it again. No agent is called.'
                )}
      </span>
      <OwnOption {...props} />
    </span>
  );
}

function OptionWithoutCode(
  props: IAssumptionControlsProps & { option: IOptionChoice }
): JSX.Element {
  const { option, agent, onAsk, trans } = props;
  const [copied, setCopied] = React.useState(false);
  return (
    <span className="groundwork-option groundwork-no-code">
      <Marked text={option.text} />
      <span className="groundwork-note">
        {trans.__('This option needs new code.')}{' '}
        <LinkButton
          onClick={() =>
            void onAsk(option.text).then(() => setCopied(agent === null))
          }
        >
          {agent === null
            ? trans.__('Copy a request for the agent')
            : trans.__('Ask %1', agent)}
        </LinkButton>
        <span role="status">{copied && trans.__('Copied')}</span>
      </span>
    </span>
  );
}

function OwnOption(props: IAssumptionControlsProps): JSX.Element | null {
  const { options, agent, choosing, draft, onAsk, trans } = props;
  const [text, setText] = React.useState('');
  React.useEffect(() => {
    if (draft && !options.some(option => option.text === draft)) {
      setText(draft);
    }
  }, [draft]);
  if (agent === null || choosing) {
    return null;
  }
  const send = (): void => {
    if (text.trim()) {
      void onAsk(text).then(isSent => isSent && setText(''));
    }
  };
  return (
    <span className="groundwork-own-option">
      <label>
        {options.length > 1
          ? trans.__('Something else?')
          : trans.__('Not right?')}
        <input
          type="text"
          className="jp-mod-styled"
          value={text}
          placeholder={trans.__('Say it in your own words')}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              send();
            }
          }}
          {...NO_SHORTCUTS}
        />
      </label>
      {text.trim() && (
        <LinkButton onClick={send}>{trans.__('Ask %1', agent)}</LinkButton>
      )}
    </span>
  );
}

function Changes(props: { edits: IEdit[] }): JSX.Element {
  return (
    <span className="groundwork-changes">
      {props.edits.map((edit, index) => (
        <pre key={index}>
          <del>{shownCode(edit.find)}</del>
          {'\n'}
          <ins>{shownCode(edit.replace)}</ins>
        </pre>
      ))}
    </span>
  );
}

/** Text of an agent with its code, bold words and italics. */
export function Marked({ text }: { text: string }): JSX.Element {
  const elements = { '`': 'code', '**': 'strong', '*': 'em' } as const;
  return (
    <>
      {piecesOfText(text).map(({ mark, words }, i) => {
        const Element = mark ? elements[mark] : React.Fragment;
        return <Element key={i}>{words}</Element>;
      })}
    </>
  );
}

/** Outputs from a file, which the page does not trust. */
export function Outputs(props: {
  outputs: IOutput[];
  rendermime: IRenderMimeRegistry;
}): JSX.Element {
  const { outputs, rendermime } = props;
  const host = React.useRef<HTMLSpanElement>(null);
  // Each change of the notebook creates new objects for the same outputs.
  const key = JSON.stringify(outputs);
  React.useEffect(() => {
    const model = new OutputAreaModel({ values: outputs, trusted: false });
    const area = new SimplifiedOutputArea({ model, rendermime });
    // Lumino attaches only to a host that is in the page.
    const isShown = host.current!.isConnected;
    if (isShown) {
      Widget.attach(area, host.current!);
    } else {
      host.current!.append(area.node);
    }
    watchSentences(area.node);
    return () => {
      if (isShown && !area.node.isConnected) {
        // Lumino does not detach a node that has left the page.
        MessageLoop.sendMessage(area, Widget.Msg.AfterDetach);
      }
      area.dispose();
      area.node.remove();
      model.dispose();
    };
  }, [key, rendermime]);
  return <span className="groundwork-outputs" ref={host} />;
}

export function RunNote(props: {
  text: string;
  /** Without it, the line has no button. */
  onRun?: () => void;
  /** Replaces "Run again" on the button. */
  label?: string;
  /** For a state that needs no action. */
  quiet?: boolean;
  children?: React.ReactNode;
  trans: TranslationBundle;
}): JSX.Element {
  const { text, onRun, label, quiet, children, trans } = props;
  return (
    <span
      className={quiet ? 'groundwork-state' : 'groundwork-outdated'}
      role="status"
    >
      {text}{' '}
      {onRun && (
        <LinkButton onClick={onRun}>
          {label ?? trans.__('Run again')}
        </LinkButton>
      )}
      {children}
    </span>
  );
}
