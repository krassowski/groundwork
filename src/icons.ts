import { LabIcon } from '@jupyterlab/ui-components';

import agentsSvg from '../style/icons/agents.svg';
import askSvg from '../style/icons/ask.svg';
import doubleCheckSvg from '../style/icons/double-check.svg';
import pauseSvg from '../style/icons/pause.svg';
import stuckSvg from '../style/icons/stuck.svg';

export const askIcon = new LabIcon({ name: 'groundwork:ask', svgstr: askSvg });

/** The launcher takes the icon of a kernel tile as a URL. */
export const askIconUrl = `data:image/svg+xml,${encodeURIComponent(askSvg)}`;

/** A robot, for the list of agents and for the tab of a question. */
export const agentsIcon = new LabIcon({
  name: 'groundwork:agents',
  svgstr: agentsSvg
});

/** A finding that the person has checked. */
export const doubleCheckIcon = new LabIcon({
  name: 'groundwork:double-check',
  svgstr: doubleCheckSvg
});

/** A task whose agent cannot go on. */
export const stuckIcon = new LabIcon({
  name: 'groundwork:stuck',
  svgstr: stuckSvg
});

/** The replay of the messages. */
export const pauseIcon = new LabIcon({
  name: 'groundwork:pause',
  svgstr: pauseSvg
});
