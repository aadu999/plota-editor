/**
 * Selection chrome for transforms: the bounding frame, eight scale handles,
 * the rotate handle with its live angle read-out, the prospective-container
 * highlight shown during a drag, and the locked-node hover badge.
 *
 * Presentational only — every gesture is owned by Canvas, which passes the
 * pointer-down callbacks in.
 */
import type { JSX } from 'react';
import React from 'react';
import type { DNode, Rect } from '../engine/types';
import { centreOfRect } from '../engine/transform';

export const HANDLE_IDS = [
  ['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0],
  ['e', 1, 0.5], ['se', 1, 1], ['s', 0.5, 1],
  ['sw', 0, 1], ['w', 0, 0.5],
] as const;

export type HandleId = (typeof HANDLE_IDS)[number][0];

const ACCENT = '#2C7BE5';
const LOCKED = '#8A94A6';
const DROP = '#12B886';

/** Distance from the top of the frame to the rotate grip, in screen px. */
export const ROTATE_GAP = 26;

export interface TransformOverlayProps {
  box: Rect;
  zoom: number;
  /** how many nodes the frame covers */
  count: number;
  /** whole selection is locked → no handles */
  locked: boolean;
  /** rotation of the frame itself (single selection only) */
  frameRotation?: number;
  /** live rotate feedback */
  rotating?: { angle: number; snapped: boolean } | null;
  onHandleDown(e: React.PointerEvent, handle: HandleId): void;
  onRotateDown(e: React.PointerEvent): void;
  /** a finger is the pointer: bigger handles, and a touch-sized target round each */
  touch?: boolean;
}

/** Screen size of a scale handle's hit target under a finger. */
export const TOUCH_HANDLE_HIT_PX = 36;

/**
 * Under a finger only the four corners scale. The edge midpoints are where a
 * selected shape's connection ports sit, and a fingertip covers both a 7px
 * handle and the port beside it: the corners resize, the side dots connect.
 */
export const TOUCH_HANDLES = HANDLE_IDS.filter(([h]) => h.length === 2);

/** Frame + 8 scale handles + rotate grip. */
export function TransformOverlay({
  box, zoom, count, locked, frameRotation, rotating, onHandleDown, onRotateDown, touch,
}: TransformOverlayProps): JSX.Element | null {
  if (box.w <= 0 && box.h <= 0) return null;
  const k = (v: number) => v / zoom;
  const hs = k(touch ? 10 : 7);
  // never so big that the handles cover the shape they would resize
  const hit = touch ? Math.min(k(TOUCH_HANDLE_HIT_PX), Math.max(hs, Math.min(box.w, box.h) * 0.45)) : 0;
  const c = centreOfRect(box);
  const rot = frameRotation ? `rotate(${frameRotation} ${c.x} ${c.y})` : undefined;
  const grip = { x: box.x + box.w / 2, y: box.y - k(touch ? ROTATE_GAP + 10 : ROTATE_GAP) };

  return (
    <>
    <g data-transform-overlay="1" transform={rot}>
      <rect
        x={box.x} y={box.y} width={box.w} height={box.h} fill="none"
        stroke={locked ? LOCKED : ACCENT} strokeWidth={k(1)} strokeDasharray="4 3"
        opacity={0.75} style={{ pointerEvents: 'none' }}
      />
      {count > 1 && !locked && (
        <rect
          x={box.x} y={box.y} width={box.w} height={box.h} fill={ACCENT}
          fillOpacity={0.04} style={{ pointerEvents: 'none' }}
        />
      )}

      {!locked && (
        <>
          {/* rotate grip */}
          <line x1={box.x + box.w / 2} y1={box.y} x2={grip.x} y2={grip.y}
                stroke={ACCENT} strokeWidth={k(1)} style={{ pointerEvents: 'none' }} />
          {touch ? (
            <circle cx={grip.x} cy={grip.y} r={k(20)} fill="transparent" onPointerDown={onRotateDown} />
          ) : null}
          <circle
            data-rotate-handle="1"
            cx={grip.x} cy={grip.y} r={k(touch ? 9 : 6.5)} fill="#fff" stroke={ACCENT}
            strokeWidth={k(1.6)} style={{ cursor: 'grab' }}
            onPointerDown={onRotateDown}
          />
          <path
            d={arcPath(grip, k(3.4))} fill="none" stroke={ACCENT} strokeWidth={k(1.2)}
            style={{ pointerEvents: 'none' }}
          />

          {touch ? TOUCH_HANDLES.map(([h, fx, fy]) => (
            <rect
              key={`hit-${h}`}
              x={box.x + box.w * fx - hit / 2} y={box.y + box.h * fy - hit / 2}
              width={hit} height={hit} fill="transparent"
              onPointerDown={(e) => onHandleDown(e, h)}
            />
          )) : null}
          {(touch ? TOUCH_HANDLES : HANDLE_IDS).map(([h, fx, fy]) => (
            <rect
              key={h}
              data-handle={h}
              x={box.x + box.w * fx - hs / 2} y={box.y + box.h * fy - hs / 2}
              width={hs} height={hs} fill="#fff" stroke={ACCENT} strokeWidth={k(1.5)}
              style={{ cursor: `${h}-resize` }}
              onPointerDown={(e) => onHandleDown(e, h)}
            />
          ))}
        </>
      )}

      {locked && <LockBadge x={box.x + box.w} y={box.y} zoom={zoom} />}
    </g>

    {/* the read-out stays upright: it is outside the rotated group */}
    {rotating && (
      <g style={{ pointerEvents: 'none' }} data-rotate-readout={Math.round(rotating.angle)}>
        <rect x={c.x + k(16)} y={c.y - k(13)} width={k(62)} height={k(22)} rx={k(4)}
              fill="#0E1420" opacity={0.92} />
        <text x={c.x + k(47)} y={c.y + k(3)} textAnchor="middle" fontSize={k(12.5)}
              fill={rotating.snapped ? '#7CE0C0' : '#BFD9EC'} fontFamily="Inter, sans-serif">
          {Math.round(rotating.angle)}°
        </text>
      </g>
    )}
    </>
  );
}

/** Dashed ring drawn on the container a drag would drop into. */
export function DropTargetHighlight({ node, zoom }: { node: DNode; zoom: number }): JSX.Element {
  const k = (v: number) => v / zoom;
  return (
    <g style={{ pointerEvents: 'none' }} data-drop-target={node.id}>
      <rect x={node.x - k(3)} y={node.y - k(3)} width={node.w + k(6)} height={node.h + k(6)}
            rx={k(8)} fill={DROP} fillOpacity={0.07} stroke={DROP}
            strokeWidth={k(2)} strokeDasharray="7 4" />
      <rect x={node.x + k(6)} y={node.y + k(6)} width={k(96)} height={k(18)} rx={k(3)}
            fill={DROP} opacity={0.92} />
      <text x={node.x + k(12)} y={node.y + k(19)} fontSize={k(11)} fill="#fff"
            fontFamily="Inter, sans-serif">drop into {node.kind}</text>
    </g>
  );
}

/** Hover affordance telling you why a node will not move. */
export function LockedHint({ node, zoom }: { node: DNode; zoom: number }): JSX.Element {
  const k = (v: number) => v / zoom;
  return (
    <g style={{ pointerEvents: 'none' }} data-locked-hint={node.id}>
      <rect x={node.x - k(2)} y={node.y - k(2)} width={node.w + k(4)} height={node.h + k(4)}
            rx={k(6)} fill="none" stroke={LOCKED} strokeWidth={k(1.4)} strokeDasharray="3 3" />
      <LockBadge x={node.x + node.w} y={node.y} zoom={zoom} />
    </g>
  );
}

function LockBadge({ x, y, zoom }: { x: number; y: number; zoom: number }): JSX.Element {
  const k = (v: number) => v / zoom;
  return (
    <g style={{ pointerEvents: 'none' }} transform={`translate(${x - k(9)} ${y - k(9)}) scale(${k(1)})`}>
      <circle cx={0} cy={0} r={9} fill={LOCKED} />
      <path d="M-3.4 -0.6h6.8v5h-6.8zM-2 -0.6v-1.9a2 2 0 0 1 4 0v1.9"
            fill="none" stroke="#fff" strokeWidth={1.3} strokeLinejoin="round" />
    </g>
  );
}

function arcPath(c: { x: number; y: number }, r: number): string {
  return `M ${c.x - r} ${c.y} A ${r} ${r} 0 1 1 ${c.x} ${c.y + r}`;
}
