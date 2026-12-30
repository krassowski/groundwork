import { nullTranslator } from '@jupyterlab/translation';

import tools from '../../whybook_groundwork/tools.py';
import { ICON_NAMES, iconLabels } from '../assumptionIcons';

describe('ICON_NAMES', () => {
  it('has the names that an agent can choose', () => {
    const [, names] = /^IconName = Literal\[([^\]]*)\]/m.exec(tools)!;
    expect(ICON_NAMES).toEqual(
      [...names.matchAll(/"(.*?)"/g)].map(([, name]) => name)
    );
  });
});

describe('iconLabels', () => {
  const labels: Record<string, string> = iconLabels(
    nullTranslator.load('whybook_groundwork')
  );

  it.each([
    ['sample', 'Whether the data stand for the whole group'],
    ['average', 'Averages, medians and sums'],
    ['filter', 'What is kept or left out'],
    ['threshold', 'Cut-offs and limits'],
    ['regulation', 'Laws and regulations']
  ])('explains the icon "%s" as "%s"', (name, label) => {
    expect(labels[name]).toBe(label);
  });
});
