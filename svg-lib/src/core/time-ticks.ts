import type { RenderBar, TimeTick } from '../types.ts';
import { formatMonthShort, formatTimeHm } from './format.ts';
import { measureTextWidth } from './text-metrics.ts';

const ONE_HOUR_MS = 3_600_000;
const ONE_DAY_MS = 86_400_000;

interface CandidateTick {
  barIndex: number;
  time: number;
  x: number;
  label: string;
  rank: 1 | 2 | 3 | 4;
  /** Preference within the same rank (e.g. day 15 beats arbitrary day 13/16). */
  subRank: number;
  emphasized: boolean;
  width: number;
}

/**
 * Generate TradingView/Vela-style hierarchical UTC time-axis ticks.
 * Boundary ticks carry higher priority (year > month > day > intraday), so
 * collision culling automatically keeps clean anchors like `2026`, `Jun`, `Jul`, `15`.
 */
export function buildTimeTicks(
  bars: readonly RenderBar[],
  plotLeft: number,
  plotRight: number,
  fontSize: number,
  intervalMs: number,
): TimeTick[] {
  if (bars.length === 0) return [];

  const isIntraday = intervalMs > 0 && intervalMs < ONE_DAY_MS * 0.9;
  const totalSpanMs = bars[bars.length - 1]!.time - bars[0]!.time;
  const candidates: CandidateTick[] = [];
  const d = new Date(0);

  let prevYear = -1;
  let prevMonth = -1;
  let prevDay = -1;
  let prevHour = -1;

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i]!;
    d.setTime(bar.time);
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth();
    const day = d.getUTCDate();
    const hour = d.getUTCHours();
    const minute = d.getUTCMinutes();

    if (i === 0) {
      prevYear = year;
      prevMonth = month;
      prevDay = day;
      prevHour = hour;
      continue;
    }

    let label = '';
    let rank: 1 | 2 | 3 | 4 = 1;
    let subRank = 0;
    let emphasized = false;

    if (year !== prevYear) {
      label = String(year);
      rank = 4;
      subRank = 10;
      emphasized = true;
    } else if (month !== prevMonth) {
      label = formatMonthShort(month);
      rank = 3;
      subRank = 10;
      // Emphasize month transitions only when zoomed in to intraday.
      emphasized = isIntraday;
    } else if (day !== prevDay) {
      label = String(day);
      rank = 2;
      // Prefer TradingView-style round day anchors: 15 > 10/20 > 5/25 > rest.
      subRank =
        day === 15 ? 4 : day === 10 || day === 20 ? 3 : day === 5 || day === 25 ? 2 : 1;
      emphasized = isIntraday && totalSpanMs < ONE_DAY_MS * 10;
    } else if (isIntraday && hour !== prevHour) {
      label = formatTimeHm(hour, minute);
      rank = 1;
      subRank = hour % 6 === 0 ? 3 : hour % 2 === 0 ? 2 : 1;
    }

    if (label.length > 0) {
      candidates.push({
        barIndex: i,
        time: bar.time,
        x: bar.xCenter,
        label,
        rank,
        subRank,
        emphasized,
        width: measureTextWidth(label, fontSize, emphasized),
      });
    }

    prevYear = year;
    prevMonth = month;
    prevDay = day;
    prevHour = hour;
  }

  // Fallback for ultra-short intraday ranges where no hour boundary fell inside the view.
  if (candidates.length === 0 && bars.length >= 2) {
    const step = Math.max(1, Math.floor(bars.length / 6));
    for (let i = step; i < bars.length; i += step) {
      const bar = bars[i]!;
      d.setTime(bar.time);
      const label = isIntraday
        ? formatTimeHm(d.getUTCHours(), d.getUTCMinutes())
        : `${formatMonthShort(d.getUTCMonth())} ${d.getUTCDate()}`;
      candidates.push({
        barIndex: i,
        time: bar.time,
        x: bar.xCenter,
        label,
        rank: 1,
        subRank: 1,
        emphasized: false,
        width: measureTextWidth(label, fontSize, false),
      });
    }
  }

  // Keep sub-daily/daily cadence well spaced: prefer ~100px spacing on long spans,
  // slightly denser for day/intraday ticks so axes look calm and scannable like Vela.
  const targetGapForRank = (rank: 1 | 2 | 3 | 4): number => {
    if (rank === 4) return 44;
    if (rank === 3) return totalSpanMs > ONE_DAY_MS * 900 ? 34 : 52;
    if (rank === 2) {
      if (isIntraday && intervalMs <= ONE_HOUR_MS * 2) return 58;
      return 38;
    }
    return 52;
  };

  // Place candidates in descending rank order, keeping ticks evenly spaced on ties.
  const accepted: CandidateTick[] = [];
  const edgePad = 6;

  // For multi-year daily/weekly charts, skip noisy day ticks unless they actually fit nicely.
  const allowDayTicks = totalSpanMs < ONE_DAY_MS * 540;
  const allowMonthTicks = totalSpanMs < ONE_DAY_MS * 365 * 4.5;

  for (const rank of [4, 3, 2, 1] as const) {
    if (rank === 2 && !allowDayTicks) continue;
    if (rank === 3 && !allowMonthTicks) continue;

    // Collect this rank's candidates and subsample nicely if day ticks are super dense.
    const tier: CandidateTick[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!;
      if (c.rank === rank) tier.push(c);
    }
    if (tier.length === 0) continue;
    // Place preferred round anchors (e.g. day 15) before arbitrary dates.
    if (rank <= 2) {
      tier.sort((a, b) => b.subRank - a.subRank || a.x - b.x);
    }

    for (let i = 0; i < tier.length; i++) {
      const c = tier[i]!;
      const half = c.width * 0.5;
      if (c.x - half < plotLeft + edgePad || c.x + half > plotRight - edgePad) {
        continue;
      }

      let collides = false;
      for (let j = 0; j < accepted.length; j++) {
        const a = accepted[j]!;
        const minCenterDist =
          (a.width + c.width) * 0.5 + Math.max(targetGapForRank(c.rank), 22);
        if (Math.abs(a.x - c.x) < minCenterDist) {
          collides = true;
          break;
        }
      }

      if (!collides) {
        accepted.push(c);
      }
    }
  }

  accepted.sort((a, b) => a.x - b.x);
  return accepted.map(({ barIndex, time, x, label, rank, emphasized }) => ({
    barIndex,
    time,
    x,
    label,
    rank,
    emphasized,
  }));
}
