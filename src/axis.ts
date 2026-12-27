import type { ISpan } from './messages';
import { shownTime, timeAt } from './messages';

/** The time from left to right, without the pauses. */
export interface IAxis {
  /** In pixels. */
  placeOf: (at: number) => number;
  /** The opposite, in milliseconds without the pauses. */
  shownAt: (place: number) => number;
  ticks: { place: number; shown: number; hasLabel: boolean }[];
  pauses: { place: number; width: number; length: number; hasLabel: boolean }[];
  /** The milliseconds between two ticks. */
  step: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const STEPS = [
  10_000,
  30_000,
  ...[1, 2, 5, 10, 15, 30].map(count => count * MINUTE),
  ...[1, 2, 4, 6, 12, 24, 48, 96].map(count => count * HOUR)
];

/** In pixels. */
const MIN_STEP = 70;
const PAUSE = 28;
const TICK_LABEL = 48;
/** Such as "12 min later". */
const PAUSE_LABEL = 84;

export function axisOf(
  spans: ISpan[],
  left: number,
  width: number,
  /** Whether the axis needs room for the next minutes. */
  isLive = false
): IAxis {
  const gaps = Math.max(0, spans.length - 1);
  const gap = gaps === 0 ? 0 : Math.min(PAUSE, width / 2 / gaps);
  const room = width - gap * gaps;
  const total = spans.reduce((sum, { start, end }) => sum + end - start, 0);
  const step =
    STEPS.find(each => each * room >= total * MIN_STEP) ??
    STEPS[STEPS.length - 1];
  const shownEnd = isLive ? Math.ceil((total * 1.05) / step) * step : total;
  const scale = shownEnd > 0 ? room / shownEnd : 0;
  const place = (shown: number, pauses: number): number =>
    left + shown * scale + pauses * gap;
  const placeOf = (at: number): number => {
    const { time, pauses } = shownTime(spans, at);
    return place(time, pauses);
  };
  const shownAt = (wanted: number): number => {
    for (const { start, end } of spans) {
      if (wanted <= placeOf(end)) {
        const { time } = shownTime(spans, start);
        return time + Math.max(0, wanted - placeOf(start)) / (scale || 1);
      }
    }
    return total;
  };
  const labels: { middle: number; wide: number }[] = [];
  const isFree = (middle: number, wide: number): boolean => {
    const hasRoom = labels.every(
      other => Math.abs(other.middle - middle) >= (other.wide + wide) / 2
    );
    if (hasRoom) {
      labels.push({ middle, wide });
    }
    return hasRoom;
  };
  const pauses = spans.slice(1).map(({ start }, i) => {
    const end = placeOf(start);
    return {
      place: end - gap,
      width: gap,
      length: start - spans[i].end,
      hasLabel: isFree(end - gap / 2, PAUSE_LABEL)
    };
  });
  const ticks = [];
  for (let shown = 0; shown <= shownEnd; shown += step) {
    const isNow = shown <= total;
    const at = isNow ? placeOf(timeAt(spans, shown)) : place(shown, gaps);
    ticks.push({ place: at, shown, hasLabel: isFree(at, TICK_LABEL) });
  }
  return { placeOf, shownAt, ticks, pauses, step };
}

/** Such as `6:05`, or `1:06:05` with hours. */
export function clock(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  const parts = [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60
  ];
  const shown = parts[0] > 0 ? parts : parts.slice(1);
  return shown
    .map((part, i) => (i === 0 ? `${part}` : `${part}`.padStart(2, '0')))
    .join(':');
}
