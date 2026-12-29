import type { TranslationBundle } from '@jupyterlab/translation';
import * as React from 'react';

const COUNTDOWN_CLASS = 'groundwork-countdown';

export interface ICountdownProps {
  /** When the other tasks start, in milliseconds. */
  at: number;
  /** How many tasks wait. */
  waiting: number;
  onStart: () => void;
  onPause: () => void;
  trans: TranslationBundle;
}

export function Countdown(props: ICountdownProps): JSX.Element {
  const { at, waiting, onStart, onPause, trans } = props;
  const secondsLeft = (): number =>
    Math.max(0, Math.ceil((at - Date.now()) / 1000));
  const [left, setLeft] = React.useState(secondsLeft);
  React.useEffect(() => {
    setLeft(secondsLeft());
    const timer = setInterval(() => setLeft(secondsLeft()), 250);
    return () => clearInterval(timer);
  }, [at]);
  return (
    <span className={COUNTDOWN_CLASS}>
      <span role="timer">
        {trans._n(
          'The other task starts in %2 s.',
          'The other %1 tasks start in %2 s.',
          waiting,
          left
        )}
      </span>
      <button
        type="button"
        className="jp-mod-styled jp-mod-minimal"
        onClick={onStart}
        data-lm-suppress-shortcuts="true"
      >
        {trans.__('Start now')}
      </button>
      <button
        type="button"
        className="jp-mod-styled jp-mod-minimal"
        title={trans.__('The other tasks wait until you start them.')}
        onClick={onPause}
        data-lm-suppress-shortcuts="true"
      >
        {trans.__('Pause')}
      </button>
    </span>
  );
}

/** Someone who opens a finding or searches needs more time. */
export function pauseOnUse(
  onPause: () => void
): Pick<React.DOMAttributes<HTMLElement>, 'onClickCapture' | 'onInputCapture'> {
  const pause = ({ target }: React.SyntheticEvent): void => {
    if (!(target as Element).closest(`.${COUNTDOWN_CLASS}`)) {
      onPause();
    }
  };
  return { onClickCapture: pause, onInputCapture: pause };
}
