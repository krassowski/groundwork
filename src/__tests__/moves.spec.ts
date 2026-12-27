import { scrollTo, sideOf } from '../moves';

/** Tiles are wide and low, and here four of them are in each row. */
const tile = (index: number) => ({
  left: (index % 4) * 100,
  top: Math.floor(index / 4) * 25
});

describe('sideOf', () => {
  it.each([
    ['the next tile of the row', 0, 1, 'right'],
    ['an earlier tile of the row', 3, 1, 'left'],
    ['the tile below', 1, 5, 'below'],
    ['the tile above', 5, 1, 'above'],
    ['the start of the next row', 3, 4, 'left'],
    ['the end of the row above', 4, 3, 'right']
  ])('finds %s', (_, from, to, side) => {
    expect(sideOf(tile(from), tile(to))).toBe(side);
  });
});

describe('scrollTo', () => {
  const view = { top: 100, bottom: 700 };
  const span = (top: number, height: number) => ({ top, bottom: top + height });

  it.each([
    ['stays when both are in view', span(150, 25), span(300, 200), 0],
    ['goes up to the tile', span(40, 25), span(300, 200), -64],
    ['goes down to the end of the finding', span(200, 25), span(400, 350), 54],
    [
      'starts at the tile of a long finding',
      span(300, 25),
      span(400, 2000),
      196
    ],
    [
      'starts at a finding that is far from its tile',
      span(-900, 25),
      span(50, 200),
      -54
    ]
  ])('%s', (_, tile, finding, way) => {
    expect(scrollTo(view, tile, finding)).toBe(way);
  });
});
