/**
 * Fitting the toolbar to the window.
 *
 * The bar carries more controls than a 1440px laptop has room for. It used to
 * lay them all out regardless, and because the shell is a grid whose only
 * column sized itself to the widest row, the overflowing toolbar widened the
 * whole editor: the right panel was pushed off the screen at 1440, 1280 and
 * 1024 alike.
 *
 * Now the optional groups ("segments") give way one at a time, in a fixed
 * order, into a "More" menu at the end of the bar. Which segments give way is
 * a pure function of measured widths, so the answer for a given window is the
 * same every time and cannot oscillate: a hidden segment is judged by the
 * width it had when it was last on the bar.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

export interface FitInput {
  /** room inside the toolbar, padding taken off */
  available: number;
  /** what the bar needs with every optional segment gone and no More button */
  core: number;
  /** each segment's width (gap included), keyed by id */
  widths: Record<string, number>;
  /** the segment ids, first to give way first */
  order: readonly string[];
  /** the More button, gap included */
  moreWidth: number;
}

/** How many segments, from the front of `order`, have to leave the bar. */
export function segmentsToHide(f: FitInput): number {
  const total = f.order.reduce((s, id) => s + (f.widths[id] ?? 0), 0);
  let rest = total;
  for (let k = 0; k <= f.order.length; k++) {
    if (k > 0) rest -= f.widths[f.order[k - 1]] ?? 0;
    const need = f.core + rest + (k > 0 ? f.moreWidth : 0);
    if (need <= f.available + 0.5) return k;
  }
  return f.order.length;
}

/** The title keeps at least this much room before anything else gives way. */
export const TITLE_MIN = 96;
/** A segment not yet measured is assumed to be about this wide. */
const UNMEASURED = 120;

const gapOf = (el: Element): number => {
  const g = parseFloat(getComputedStyle(el).columnGap);
  return Number.isFinite(g) ? g : 0;
};

const sumChildren = (el: Element, skip?: (c: HTMLElement) => boolean): number => {
  let w = 0, n = 0;
  for (const c of Array.from(el.children) as HTMLElement[]) {
    if (getComputedStyle(c).display === 'none' || (c.getAttribute('aria-hidden') === 'true' && c.offsetWidth === 0)) continue;
    w += skip?.(c) ? TITLE_MIN : c.offsetWidth;
    n++;
  }
  return w + Math.max(0, n - 1) * gapOf(el);
};

/**
 * Measures the toolbar and returns the ids of the segments that do not fit.
 * Segments are elements carrying `data-tb-seg`; the More button carries
 * `data-tb-more`.
 */
export function useToolbarFit(bar: RefObject<HTMLElement | null>, order: readonly string[]): ReadonlySet<string> {
  const [hiddenCount, setHiddenCount] = useState(0);
  const widths = useRef<Record<string, number>>({});
  const moreW = useRef(34);

  useLayoutEffect(() => {
    const el = bar.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const left = el.querySelector<HTMLElement>(':scope > .tb-left');
    const centre = el.querySelector<HTMLElement>(':scope > .tb-centre');
    const right = el.querySelector<HTMLElement>(':scope > .tb-right');
    if (!left || !centre || !right) return;

    const measure = (): void => {
      const cs = getComputedStyle(el);
      const available = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (available <= 0) return;
      // remember every segment that is on the bar now
      let onBar = 0;
      for (const s of Array.from(el.querySelectorAll<HTMLElement>('[data-tb-seg]'))) {
        const parent = s.parentElement;
        const w = s.offsetWidth + (parent ? gapOf(parent) : 0);
        widths.current[s.dataset.tbSeg!] = w;
        onBar += w;
      }
      const more = el.querySelector<HTMLElement>('[data-tb-more]');
      let moreOnBar = 0;
      if (more) {
        moreW.current = more.offsetWidth + gapOf(right);
        moreOnBar = moreW.current;
      }
      const leftMin = sumChildren(left, (c) => c.classList.contains('doc-title'));
      const core = leftMin + centre.offsetWidth + right.offsetWidth - onBar - moreOnBar + 2 * gapOf(el);
      const known: Record<string, number> = {};
      for (const id of order) known[id] = widths.current[id] ?? UNMEASURED;
      const k = segmentsToHide({ available, core, widths: known, order, moreWidth: moreW.current });
      setHiddenCount((prev) => (prev === k ? prev : k));
    };

    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    ro.observe(centre);
    ro.observe(right);
    return () => ro.disconnect();
  }, [bar, order]);

  return new Set(order.slice(0, hiddenCount));
}
