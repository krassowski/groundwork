import tools from '../../whybook_groundwork/tools.py';
import { ICON_NAMES } from '../assumptionIcons';

describe('ICON_NAMES', () => {
  it('has the names that an agent can choose', () => {
    const [, names] = /^IconName = Literal\[([^\]]*)\]/m.exec(tools)!;
    expect(ICON_NAMES).toEqual(
      [...names.matchAll(/"(.*?)"/g)].map(([, name]) => name)
    );
  });
});
