/**
 * Telling a click apart from the gesture it might have been.
 *
 * Two questions, both of which the canvas got wrong by assuming the answer, and
 * both of which end in the same reported symptom — an empty shape nobody asked
 * for. The first: which of a double-click's two presses landed on the page
 * background.
 *
 * `onSurfaceDouble` creates a shape where the pointer is, and it has to,
 * because a `dblclick` is not reliably delivered to the thing under it: pointer
 * capture retargets the compatibility mouse events at the SVG root, so the
 * event's `target` says nothing about what was actually clicked. The canvas's
 * own chrome — the page-resize bands, the quick-add ghosts, the spacing grips —
 * is drawn *inside* that SVG and handles `pointerdown` itself, so a
 * double-click on any of it used to fall through to the background handler and
 * drop an empty shape there. Measured on a new 1400×900 document: eight
 * double-clicks on the right-edge page-resize band left eight empty `process`
 * nodes centred on the page edge and, because auto-sizing then grew the page to
 * hold each one, walked the page out to 2520 wide with 46% of it empty.
 *
 * Every chrome handler stops propagation, so a press reaches the SVG's own
 * `pointerdown` if and only if it landed on bare background. That is the whole
 * signal: remember it for the last two presses, and let the double-click act
 * only when both of them were background presses. Kept pure and separate from
 * `Canvas.tsx` so the state machine is testable without a DOM.
 */
import type { Vec } from '../engine/types';

/** `[the press before last, the last press]` — true meaning "on background". */
export type PressPair = readonly [boolean, boolean];

export const NO_PRESSES: PressPair = [false, false];

/** A press has begun, anywhere in the canvas; assume chrome until told better. */
export const pressed = (p: PressPair): PressPair => [p[1], false];

/** The press reached the background handler, so it was not on chrome. */
export const onBackground = (p: PressPair): PressPair => [p[0], true];

/** True when the double-click that just completed was two background presses. */
export const doubleOnBackground = (p: PressPair): boolean => p[0] && p[1];

/**
 * The second question: did a press that could have started a drag actually
 * move? Ports are 9 px dots that appear under the pointer on hover, and a press
 * on one that goes nowhere used to be read as "a connector drawn to empty
 * space", which creates a shape and wires it up — measured on the microservices
 * template, one click on a group's north port added an empty 190×84 `process`
 * on top of the group. `from`/`to` are document points and `zoom` converts the
 * distance to what the hand actually moved.
 */
export const CONNECT_MIN_DRAG = 4;

export const movedEnough = (from: Vec, to: Vec, zoom: number, min = CONNECT_MIN_DRAG): boolean =>
  Math.hypot(to.x - from.x, to.y - from.y) * zoom >= min;
