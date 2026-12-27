import { axisOf, clock } from '../axis';

const MINUTE = 60_000;

describe('axisOf', () => {
  /** Two rounds of agents, with an hour between them. */
  const rounds = [
    { start: 0, end: 5 * MINUTE },
    { start: 65 * MINUTE, end: 70 * MINUTE }
  ];

  it('has the first time at its left end', () => {
    expect(axisOf(rounds, 100, 628).placeOf(0)).toBe(100);
  });

  it('has the last time at its right end', () => {
    expect(axisOf(rounds, 100, 628).placeOf(70 * MINUTE)).toBe(728);
  });

  it('has a pause of the same width for each length', () => {
    expect(axisOf(rounds, 100, 628).pauses).toEqual([
      { place: 400, width: 28, length: 60 * MINUTE, hasLabel: true }
    ]);
  });

  it('finds the time of a place, without the pause', () => {
    const { placeOf, shownAt } = axisOf(rounds, 100, 628);
    expect(shownAt(placeOf(67 * MINUTE))).toBeCloseTo(7 * MINUTE);
  });

  it('gives the first time for a place before it', () => {
    expect(axisOf(rounds, 100, 628).shownAt(20)).toBe(0);
  });

  it('leaves out the label of a tick that is beside a pause', () => {
    const spans = [
      { start: 0, end: 6 * MINUTE },
      { start: 66 * MINUTE, end: 70 * MINUTE }
    ];
    const { ticks } = axisOf(spans, 100, 628);
    const labels = ticks.filter(({ hasLabel }) => hasLabel);
    expect(labels.map(({ shown }) => shown / MINUTE)).toEqual([0, 2, 4, 8, 10]);
  });

  it('leaves out the label of a pause that is beside another one', () => {
    const spans = [
      { start: 0, end: 5 * MINUTE },
      { start: 65 * MINUTE, end: 65.5 * MINUTE },
      { start: 125 * MINUTE, end: 130 * MINUTE }
    ];
    const { pauses } = axisOf(spans, 100, 628);
    expect(pauses.map(({ hasLabel }) => hasLabel)).toEqual([true, false]);
  });

  it('has half of its width for the agents after many pauses', () => {
    const spans = Array.from({ length: 40 }, (_, i) => ({
      start: 60 * i * MINUTE,
      end: (60 * i + 1) * MINUTE
    }));
    const { pauses } = axisOf(spans, 0, 600);
    const taken = pauses.reduce((sum, { width }) => sum + width, 0);
    expect(taken).toBeLessThanOrEqual(300);
  });

  it('has ticks that are far enough from each other', () => {
    const { ticks } = axisOf([{ start: 0, end: 200 * MINUTE }], 0, 500);
    const places = ticks.map(({ place }) => place);
    const gaps = places.slice(1).map((place, i) => place - places[i]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(70);
  });

  it('has room for the next minutes while agents work', () => {
    const spans = [{ start: 0, end: 5 * MINUTE }];
    expect(axisOf(spans, 0, 600, true).placeOf(5 * MINUTE)).toBeLessThan(600);
  });

  it('has a place for a question without any time', () => {
    expect(axisOf([], 100, 600).placeOf(0)).toBe(100);
  });
});

describe('clock', () => {
  it.each([
    [65_000, '1:05'],
    [3_965_000, '1:06:05']
  ])('writes %d ms as %s', (time, words) => {
    expect(clock(time)).toBe(words);
  });
});
