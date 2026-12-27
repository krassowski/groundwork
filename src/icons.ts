import { LabIcon } from '@jupyterlab/ui-components';

const ASK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" viewBox="0 0 24 24">
  <path class="jp-icon3" fill="#616161" d="M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-8.5L7 21.6V18H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm0 2v11h5v1.4l1.8-1.4H20V5H4z"/>
  <path class="jp-icon3" fill="#616161" d="M12 6.2c1.8 0 3 1 3 2.5 0 1-.5 1.6-1.3 2.1-.6.4-.8.6-.8 1.2h-1.8c0-1.2.4-1.7 1.2-2.2.6-.4.8-.6.8-1.1 0-.6-.5-.9-1.2-.9-.8 0-1.3.4-1.3 1.2H9c0-1.700 1.200-2.800 3-2.800zM11.1 13H13v1.8h-1.9z"/>
</svg>`;

export const askIcon = new LabIcon({ name: 'groundwork:ask', svgstr: ASK_SVG });

/** The launcher takes the icon of a kernel tile as a URL. */
export const askIconUrl = `data:image/svg+xml,${encodeURIComponent(ASK_SVG)}`;

/** A robot, for the list of agents and for the tab of a question. */
export const agentsIcon = new LabIcon({
  name: 'groundwork:agents',
  svgstr: `<svg xmlns="http://www.w3.org/2000/svg" width="16" viewBox="0 0 20 20">
  <path class="jp-icon3" fill="#616161" fill-rule="evenodd" d="M6 6h8a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3zm0 5.5a1.5 1.5 0 0 1 3 0v1a1.5 1.5 0 0 1-3 0zm5 0a1.5 1.5 0 0 1 3 0v1a1.5 1.5 0 0 1-3 0zM9 6V3.73a2 2 0 1 1 2 0V6zm-9 4h2v4H0zm18 0h2v4h-2z"/>
</svg>`
});

/** The replay of the messages. */
export const pauseIcon = new LabIcon({
  name: 'groundwork:pause',
  svgstr: `<svg xmlns="http://www.w3.org/2000/svg" width="16" viewBox="0 0 24 24">
  <path class="jp-icon3" fill="#616161" d="M6 5h4v14H6zm8 0h4v14h-4z"/>
</svg>`
});
