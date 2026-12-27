import { LabIcon } from '@jupyterlab/ui-components';

const ASK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" viewBox="0 0 24 24">
  <path class="jp-icon3" fill="#616161" d="M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-8.5L7 21.6V18H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm0 2v11h5v1.4l1.8-1.4H20V5H4z"/>
  <path class="jp-icon3" fill="#616161" d="M12 6.2c1.8 0 3 1 3 2.5 0 1-.5 1.6-1.3 2.1-.6.4-.8.6-.8 1.2h-1.8c0-1.2.4-1.7 1.2-2.2.6-.4.8-.6.8-1.1 0-.6-.5-.9-1.2-.9-.8 0-1.3.4-1.3 1.2H9c0-1.700 1.200-2.800 3-2.800zM11.1 13H13v1.8h-1.9z"/>
</svg>`;

export const askIcon = new LabIcon({ name: 'groundwork:ask', svgstr: ASK_SVG });

/** The launcher takes the icon of a kernel tile as a URL. */
export const askIconUrl = `data:image/svg+xml,${encodeURIComponent(ASK_SVG)}`;

export const agentsIcon = new LabIcon({
  name: 'groundwork:agents',
  svgstr: `<svg xmlns="http://www.w3.org/2000/svg" width="16" viewBox="0 0 24 24">
  <path class="jp-icon3" fill="#616161" d="M12 4a3.2 3.2 0 1 1 0 6.4A3.2 3.2 0 0 1 12 4zM5 7a2.4 2.4 0 1 1 0 4.8A2.4 2.4 0 0 1 5 7zm14 0a2.4 2.4 0 1 1 0 4.8A2.4 2.4 0 0 1 19 7zM12 12c3.5 0 5.5 1.9 5.5 4.500V19h-11v-2.500C6.500 13.900 8.500 12 12 12zM5 13.2c.5 0 .9 0 1.3.1-.9 1-1.3 2.200-1.3 3.7v1H1v-1.5c0-2 1.5-3.3 4-3.3zm14 0c2.500 0 4 1.3 4 3.3V18h-4v-1c0-1.5-.4-2.700-1.3-3.7.4-.1.8-.1 1.3-.1z"/>
</svg>`
});
