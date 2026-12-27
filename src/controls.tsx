import type { IOutput } from '@jupyterlab/nbformat';
import { OutputAreaModel, SimplifiedOutputArea } from '@jupyterlab/outputarea';
import type { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import type { TranslationBundle } from '@jupyterlab/translation';
import { caretDownIcon } from '@jupyterlab/ui-components';
import { MessageLoop } from '@lumino/messaging';
import { Widget } from '@lumino/widgets';
import * as React from 'react';

import type { IEdit } from './format';
import { shownCode } from './format';
import type { StopReason } from './kernel';

/** Keys such as Enter would act on the notebook without this attribute. */
const NO_SHORTCUTS = { 'data-lm-suppress-shortcuts': 'true' };

const MAX_SHOWN_LINES = 3;

export interface IOptionChoice {
  text: string;
  edits: IEdit[];
  noCode: boolean;
  blocked: string | null;
}

export interface IShownEvidence {
  code: string;
  holds?: string;
  outputs: IOutput[] | null;
  /** Whether the code can come from another person, so it waits for a click. */
  waits?: boolean;
}

export interface IAssumptionControlsProps {
  /** The first option, which names the assumption for a screen reader. */
  label: string;
  options: IOptionChoice[];
  /** Null until the person chooses. */
  used: number | null;
  choosing?: boolean;
  running: boolean;
  evidence: IShownEvidence | null;
  /** Each new number opens the evidence. */
  evidenceWanted?: number;
  runEvidence: () => Promise<IOutput[] | StopReason>;
  needsCellsAbove: () => Promise<boolean>;
  onTake: (option: number) => void;
  /** Set when a choice only changes the code, so that the person can read it. */
  readsFirst?: boolean;
  /** Set when the data disagree. `kept`: the person keeps the assumption. */
  against?: 'open' | 'kept';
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
  rendermime: IRenderMimeRegistry;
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
    case 'hidden code':
      return trans.__(
        'This needs code that you have not seen. Read the code above, then click again.'
      );
    case 'interrupted':
      return trans.__('You interrupted the code.');
  }
}

interface IDrawingProps {
  children: React.ReactNode;
  onError: () => void;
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
    this.props.onError();
  }

  componentDidUpdate({ children }: IDrawingProps): void {
    if (this.state.hasFailed && children !== this.props.children) {
      this.setState({ hasFailed: false });
    }
  }

  render(): React.ReactNode {
    return this.state.hasFailed ? null : this.props.children;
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
  const { label, options, used, choosing, evidence, trans } = props;
  const { against, onKeep, inCode, onCorrect, others, onTakeInOthers } = props;
  const [isOpen, setOpen] = React.useState(false);
  const changeButton = React.useRef<HTMLButtonElement>(null);
  const open = isOpen || (choosing && options.length > 1);
  const canChange = options.length > 1 || props.agent !== null;
  const [evidenceOpen, setEvidenceOpen] = React.useState(false);
  React.useEffect(() => {
    if (evidence?.waits && props.evidenceWanted) {
      setEvidenceOpen(true);
    }
  }, [props.evidenceWanted]);
  return (
    <span className="groundwork-controls">
      {used === null && (
        <span className="groundwork-note">{trans.__('Not chosen yet')}</span>
      )}
      {against && !choosing && (
        <span className="groundwork-against" data-state={against}>
          {against === 'kept' ? (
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
      {evidence && (
        <LinkButton
          expanded={evidenceOpen}
          label={trans.__('Evidence: %1', label)}
          onClick={() => setEvidenceOpen(!evidenceOpen)}
        >
          {trans.__('Evidence')}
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
      {evidence && evidenceOpen && <Evidence {...props} evidence={evidence} />}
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
}

function OptionList(props: IAssumptionControlsProps): JSX.Element {
  const { label, options, used, choosing, running, onTake } = props;
  const { needsCellsAbove, readsFirst, trans } = props;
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
                {option.text}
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
            : readsFirst
              ? trans.__(
                  'Choosing another option only changes the code, because someone else may have written it. Read the new code, then run it.'
                )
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
      {option.text}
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

function Evidence(
  props: IAssumptionControlsProps & { evidence: IShownEvidence }
): JSX.Element {
  const { evidence, needsCellsAbove, runEvidence, rendermime, trans } = props;
  const [own, setOwn] = React.useState<IOutput[] | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  // The output comes first, because long code would push it down.
  const [isWanted, setWanted] = React.useState(
    evidence.code.split('\n').length <= MAX_SHOWN_LINES
  );
  const showsCode = isWanted || evidence.waits;
  const [runsAbove, setRunsAbove] = React.useState(false);
  React.useEffect(() => {
    needsCellsAbove().then(setRunsAbove, () => setRunsAbove(false));
  }, [evidence.outputs]);
  const outputs = evidence.outputs ?? own;

  const run = async (): Promise<void> => {
    setMessage(trans.__('The code is running.'));
    const result = await runEvidence();
    if (typeof result === 'string') {
      setMessage(stopReasonText(result, trans));
    } else {
      setMessage(null);
      setOwn(result);
    }
  };

  const code = (
    <>
      <pre>{shownCode(evidence.code)}</pre>
      {evidence.holds && (
        <span className="groundwork-note">
          {trans.__('The assumption holds if:')}{' '}
          <code>{shownCode(evidence.holds)}</code>
        </span>
      )}
    </>
  );
  return (
    <span className="groundwork-evidence">
      {outputs && <Outputs outputs={outputs} rendermime={rendermime} />}
      {showsCode || !outputs ? (
        code
      ) : (
        <LinkButton onClick={() => setWanted(true)}>
          {trans.__('Show the code')}
        </LinkButton>
      )}
      {(evidence.waits || !outputs) && (
        <span className="groundwork-note">
          {message ??
            (outputs
              ? trans.__('Read the code before you run it.')
              : trans.__('The notebook has no output of this code.'))}{' '}
          {runsAbove &&
            trans.__(
              'The cells above run first, because no cell has run in this kernel yet.'
            )}{' '}
          <LinkButton onClick={() => void run()}>
            {trans.__('Run this code')}
          </LinkButton>
        </span>
      )}
    </span>
  );
}

/** The trust of a notebook does not cover the outputs in its metadata. */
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
