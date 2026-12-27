import type { TranslationBundle } from '@jupyterlab/translation';
import { ellipsesIcon, MenuSvg } from '@jupyterlab/ui-components';
import { CommandRegistry } from '@lumino/commands';
import type { Menu } from '@lumino/widgets';
import * as React from 'react';

import type { ITask } from './tasks';
import { toDoubleCheck } from './tasks';

export interface ITasksMenuProps {
  tasks: ITask[];
  /** Undefined without a chat. */
  agent?: string;
  /** Whether an agent has a request about the question. */
  asked?: boolean;
  /** Whether the tasks can come from another person. */
  readsFirst?: boolean;
  onDoubleCheck: () => void;
  onDoAllAgain: () => void;
  trans: TranslationBundle;
}

interface IChoice {
  label: string;
  /** What the click starts, because it spends the plan of the person. */
  starts: string;
  /** Why it cannot run now. */
  blocked: string | null;
  run: () => void;
}

function choicesFor(props: ITasksMenuProps): IChoice[] {
  const { tasks, agent, asked, readsFirst, trans } = props;
  const findings = toDoubleCheck(tasks).length;
  const isDone = tasks.every(task => task.state === 'done');
  const busy = tasks.some(task => task.state === 'working')
    ? trans.__('Wait until the subagents are done.')
    : asked
      ? trans.__('Wait until %1 is done with this question.', agent)
      : null;
  return [
    {
      label: trans.__('Double-check the findings'),
      starts: trans._n(
        'One agent compares %1 finding with the output of its code. No code runs.',
        'One agent compares %1 findings with the output of their code. No code runs.',
        findings
      ),
      blocked:
        busy ??
        (findings === 0
          ? trans.__('All findings are already corrected or disputed.')
          : null),
      run: props.onDoubleCheck
    },
    {
      label: trans.__('Do all %1 tasks again', tasks.length),
      starts: trans.__('%1 subagents start from the beginning.', tasks.length),
      blocked:
        busy ??
        (!isDone
          ? trans.__('Some tasks are not done yet.')
          : readsFirst
            ? trans.__(
                'Someone else may have written these tasks. Read them, and then click "Trust Notebook" at the top.'
              )
            : null),
      run: props.onDoAllAgain
    }
  ];
}

/** Writes below each label what the choice starts. */
class Renderer extends MenuSvg.Renderer {
  formatShortcut({ item }: Menu.IRenderData): string {
    return item.caption;
  }
}

/** What can be done with all findings together. */
export function TasksMenu(props: ITasksMenuProps): JSX.Element {
  const button = React.useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = React.useState(false);
  /** The menu can be open while the state of the tasks changes. */
  const choices = React.useRef<IChoice[]>([]);
  choices.current = choicesFor(props);
  const [menu] = React.useState(() => {
    const commands = new CommandRegistry();
    const created = new MenuSvg({ commands, renderer: new Renderer() });
    created.addClass('groundwork-menu');
    choices.current.forEach((_, i) => {
      const command = `choice-${i}`;
      const choice = (): IChoice => choices.current[i];
      commands.addCommand(command, {
        label: () => choice().label,
        caption: () => choice().blocked ?? choice().starts,
        describedBy: { args: { type: 'object', properties: {} } },
        isEnabled: () => choice().blocked === null,
        execute: () => choice().run()
      });
      created.addItem({ command });
    });
    created.aboutToClose.connect(() => {
      setOpen(false);
      button.current?.focus({ preventScroll: true });
    });
    return created;
  });
  React.useEffect(() => () => menu.dispose(), []);
  React.useEffect(() => menu.update());
  const words = props.trans.__('More');
  return (
    <button
      type="button"
      ref={button}
      className="groundwork-more"
      aria-haspopup="menu"
      aria-expanded={isOpen}
      aria-label={words}
      title={words}
      onClick={() => {
        const { left, bottom } = button.current!.getBoundingClientRect();
        setOpen(true);
        menu.open(left, bottom);
      }}
      data-lm-suppress-shortcuts="true"
    >
      <ellipsesIcon.react tag="span" />
    </button>
  );
}
