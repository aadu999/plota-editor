import { zoomStepOf } from '../view/wheelZoom';

export type ViewportZoomAction = 'in' | 'out' | 'reset';

export function viewportZoomKey(key: string, modifier: boolean): ViewportZoomAction | null {
  if (!modifier) return null;
  if (key === '+' || key === '=') return 'in';
  if (key === '-' || key === '_') return 'out';
  if (key === '0') return 'reset';
  return null;
}

export function viewportZoomWheel(ctrlKey: boolean, metaKey: boolean): boolean {
  return ctrlKey || metaKey;
}

export function viewportZoomBlocked(appDialog: boolean, commandPalette: boolean, exportDialog: boolean): boolean {
  return appDialog || commandPalette || exportDialog;
}
/**
 * How much one zoom wheel event zooms, as a factor. The rule — a pinch tracks
 * the fingers, a mouse notch is a fixed step — lives in `view/wheelZoom.ts`,
 * which also coalesces events per frame; this is the single-event view of it.
 */
export function wheelZoomFactor(deltaY: number, deltaMode = 0): number {
  return Math.exp(zoomStepOf({ deltaY, deltaMode, zoom: true }));
}
