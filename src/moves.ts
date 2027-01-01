const TIMING: KeyframeAnimationOptions = {
  duration: 220,
  easing: 'ease-in-out'
};

/** For an element that the page removes at the end. */
const UNTIL_REMOVED: KeyframeAnimationOptions = { ...TIMING, fill: 'forwards' };

const OPEN_TILE = '.groundwork-tile[aria-pressed="true"]';

export type Side = 'left' | 'right' | 'above' | 'below';

/** In pixels, from the corner of all tiles. */
interface IPlace {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface IMove {
  tile: HTMLElement;
  from: IPlace;
  /** Not set when the page did not have the next tile yet. */
  to?: IPlace;
  /** A copy of the finding that closes. */
  leaving: HTMLElement;
  /** The height of the area with that finding, in pixels. */
  height: number;
}

/** The side of the first tile on which the second one is. */
export function sideOf(
  from: Pick<IPlace, 'left' | 'top'>,
  to: Pick<IPlace, 'left' | 'top'>
): Side {
  const right = to.left - from.left;
  const down = to.top - from.top;
  if (Math.abs(right) > Math.abs(down)) {
    return right > 0 ? 'right' : 'left';
  }
  return down > 0 ? 'below' : 'above';
}

/** In pixels, so that the outline of the tile stays inside the view. */
const GAP = 4;

interface ISpan {
  top: number;
  bottom: number;
}

/** The shortest scroll, in pixels, that shows the open tile with its finding. */
export function scrollTo(view: ISpan, tile: ISpan, finding: ISpan): number {
  const height = view.bottom - view.top;
  const isTileNear = finding.top - tile.top < height / 2;
  const top = (isTileNear ? tile : finding).top - GAP;
  if (top < view.top) {
    return top - view.top;
  }
  const bottom = Math.min(finding.bottom + GAP, top + height);
  return Math.max(0, bottom - view.bottom);
}

/** One smooth scroll, and none while the page shows the finding. */
export function scrollToFinding(tiles: HTMLElement): void {
  const tile = tiles.querySelector<HTMLElement>(OPEN_TILE);
  const detail = detailOf(tiles);
  const view = scrollerOf(tiles);
  if (!tile || !detail || !view) {
    return;
  }
  const [shown, from, { top }] = [view, tile, detail.parentElement!].map(each =>
    each.getBoundingClientRect()
  );
  // The area may still grow or shrink to this height.
  const to = { top, bottom: top + wholeHeight(detail) };
  view.scrollBy({
    top: scrollTo(shown, from, to),
    behavior: isMotionReduced() ? 'auto' : 'smooth'
  });
}

function scrollerOf(element: HTMLElement): HTMLElement | null {
  let parent = element.parentElement;
  while (parent) {
    const { overflowY } = getComputedStyle(parent);
    const canScroll = overflowY === 'auto' || overflowY === 'scroll';
    if (canScroll && parent.scrollHeight > parent.clientHeight) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

export function isMotionReduced(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Shows the way from the open finding to the next one, on the tiles and in the area below. */
export class FindingMoves {
  /** Call it before the page opens another finding. */
  prepare(tiles: HTMLElement, next?: HTMLElement): void {
    const tile = tiles.querySelector<HTMLElement>(OPEN_TILE);
    const detail = detailOf(tiles);
    if (!tile || !detail) {
      return;
    }
    const leaving = detail.cloneNode(true) as HTMLElement;
    leaving.className = 'groundwork-leaving';
    leaving.inert = true;
    this._move = {
      tile,
      from: placeOf(tile),
      to: next && placeOf(next),
      leaving,
      height: detail.parentElement!.offsetHeight
    };
  }

  /** Call it after the page has changed. The area keeps its height until `resize`. */
  show(tiles: HTMLElement): void {
    const move = this._move;
    this._move = null;
    this._added.forEach(each => each.remove());
    const tile = tiles.querySelector<HTMLElement>(OPEN_TILE);
    if (!move || !tile) {
      return;
    }
    this._resizing?.cancel();
    const area = detailOf(tiles)!.parentElement!;
    area.style.height = `${move.height}px`;
    area.dataset.resizing = 'true';
    if (move.to) {
      // In a list, the finding that closes can be above the next tile.
      const down = placeOf(tile).top - move.to.top;
      scrollerOf(tiles)?.scrollBy({ top: down, behavior: 'instant' });
    }
    if (isMotionReduced()) {
      return;
    }
    const outline = document.createElement('span');
    outline.className = 'groundwork-moving';
    const added = [outline, move.leaving];
    this._added = added;
    const animations = [
      moveTile(tiles, tile, move, outline),
      ...moveDetail(tiles, move, sideOf(move.from, move.to ?? placeOf(tile)))
    ];
    void Promise.all(animations.map(each => each.finished)).then(() =>
      added.forEach(each => each.remove())
    );
  }

  /** Call it when the page has the whole finding: the area gets the height of it. */
  resize(tiles: HTMLElement): void {
    const detail = detailOf(tiles)!;
    const area = detail.parentElement!;
    if (!area.dataset.resizing) {
      return;
    }
    const heights = [area.offsetHeight, wholeHeight(detail)];
    this._resizing?.cancel();
    area.style.height = '';
    const end = (): void => {
      delete area.dataset.resizing;
    };
    if (isMotionReduced()) {
      end();
      return;
    }
    const resizing = area.animate(
      heights.map(each => ({ height: `${each}px` })),
      TIMING
    );
    this._resizing = resizing;
    resizing.finished.then(end, () => {
      // The area keeps its height for the next finding.
    });
  }

  private _added: HTMLElement[] = [];
  private _move: IMove | null = null;
  private _resizing: Animation | null = null;
}

function detailOf(tiles: HTMLElement): HTMLElement | null {
  return tiles.parentElement!.querySelector('.groundwork-detail');
}

/** The height of a finding when its area does not limit it, in pixels. */
function wholeHeight(detail: HTMLElement): number {
  detail.style.height = 'auto';
  const { height } = detail.getBoundingClientRect();
  detail.style.height = '';
  return height;
}

function placeOf(tile: HTMLElement): IPlace {
  const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = tile;
  return {
    left: offsetLeft,
    top: offsetTop,
    width: offsetWidth,
    height: offsetHeight
  };
}

function translate(x: number, y: number): string {
  return `translate(${x}px, ${y}px)`;
}

function moveTile(
  tiles: HTMLElement,
  tile: HTMLElement,
  move: IMove,
  outline: HTMLElement
): Animation {
  const place = placeOf(tile);
  if (!move.tile.isConnected) {
    // A filter left out the old tile, so the next one takes its place.
    const { left, top } = move.to ?? place;
    const from = translate(left - place.left, top - place.top);
    return tile.animate([{ transform: from }, { transform: 'none' }], TIMING);
  }
  tiles.append(outline);
  const frames = [placeOf(move.tile), place].map(
    ({ left, top, width, height }) => ({
      transform: translate(left, top),
      width: `${width}px`,
      height: `${height}px`
    })
  );
  return outline.animate(frames, UNTIL_REMOVED);
}

/** The new finding comes from the side of its tile, and pushes the old one out. */
function moveDetail(
  tiles: HTMLElement,
  { leaving }: IMove,
  side: Side
): Animation[] {
  const detail = detailOf(tiles)!;
  const area = detail.parentElement!;
  area.append(leaving);
  // In percent, because the height of both changes on the way.
  const [start, end] = {
    left: ['-100%, 0', '100%, 0'],
    right: ['100%, 0', '-100%, 0'],
    above: ['0, -100%', '0, 100%'],
    below: ['0, 100%', '0, -100%']
  }[side];
  return [
    detail.animate(
      [{ transform: `translate(${start})` }, { transform: 'none' }],
      TIMING
    ),
    leaving.animate(
      [{ transform: 'none' }, { transform: `translate(${end})` }],
      UNTIL_REMOVED
    )
  ];
}
