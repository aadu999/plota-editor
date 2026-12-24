/** Default theme — matches the A9 figure set exactly. */
import type { Theme } from './types';
import { PRODUCT } from '../product';

const FONT = "'Inter Display', Inter, -apple-system, system-ui, sans-serif";

export const NAVY = '#0B1F3A';
export const DEEP = '#123A63';
export const TEAL = '#0E4C6B';
export const CYAN = '#5EDCF5';
export const BLUE = '#0F4C81';
export const GREEN = '#15803D';
export const AMBER = '#B45309';
export const RED = '#B91C1C';
export const VIOLET = '#6D28D9';
export const SLATE = '#4B5C6E';

const base = {
  strokeWidth: 1.6, radius: 10, shadow: true,
  color: NAVY, fontSize: 15.5, fontWeight: 700, fontFamily: FONT,
  align: 'center' as const, valign: 'middle' as const, padding: 12,
  bodyColor: SLATE, bodySize: 12.6,
};

export const THEME: Theme = {
  // the id is document data (bundled figures carry it) and never changes; only
  // the display name is product-specific
  id: 'plota-a9',
  name: PRODUCT.referenceThemeName,
  canvasBg: '#FBFCFE',
  gridColor: '#E6ECF3',
  palette: [BLUE, TEAL, GREEN, AMBER, RED, VIOLET, SLATE, NAVY, CYAN],
  node: {
    process:    { ...base, fill: '#FFFFFF', stroke: BLUE },
    card:       { ...base, fill: '#FFFFFF', stroke: '#DDE5EE', radius: 12 },
    rect:       { ...base, fill: '#FFFFFF', stroke: BLUE, radius: 0 },
    start:      { ...base, fill: NAVY, stroke: NAVY, color: '#FFFFFF', bodyColor: '#D8E6F2' },
    // #DCF3E4 measured 4.30:1 on GREEN — under WCAG AA for body text
    end:        { ...base, fill: GREEN, stroke: GREEN, color: '#FFFFFF', bodyColor: '#E9F9EE' },
    stop:       { ...base, fill: RED, stroke: RED, color: '#FFFFFF', bodyColor: '#FADFDF' },
    decision:   { ...base, fill: '#FFFBEB', stroke: AMBER },
    gate:       { ...base, fill: '#FEF9EC', stroke: AMBER },
    data:       { ...base, fill: '#F2F7FB', stroke: '#0E7490' },
    store:      { ...base, fill: '#F5F1FE', stroke: VIOLET },
    database:   { ...base, fill: '#F5F1FE', stroke: VIOLET },
    document:   { ...base, fill: '#FFFFFF', stroke: SLATE },
    note:       { ...base, fill: '#FFFDF3', stroke: '#E0C87A', strokeWidth: 1.1,
                  fontWeight: 400, fontSize: 12.4, color: SLATE, shadow: false },
    actor:      { ...base, fill: DEEP, stroke: DEEP, color: '#FFFFFF', bodyColor: '#9FC1DC',
                  fontSize: 13.5, radius: 9 },
    lifeline:   { fill: 'none', stroke: '#C3CFDB', strokeWidth: 1.2, strokeStyle: 'dashed', shadow: false },
    activation: { fill: '#DCE9F5', stroke: BLUE, strokeWidth: 1.1, radius: 3, shadow: false },
    fragment:   { ...base, fill: 'none', stroke: '#8F7BC0', strokeWidth: 1.3,
                  strokeStyle: 'dashed', shadow: false, color: '#4C2A96', fontSize: 11 },
    // a fragment's `else`/`and` band: the divider and its condition (`io/mermaid.ts`)
    operand:    { ...base, fill: 'none', stroke: '#8F7BC0', strokeWidth: 1.1,
                  strokeStyle: 'dashed', shadow: false, color: '#4C2A96', fontSize: 11,
                  fontWeight: 600, align: 'left', valign: 'top', padding: 4 },
    lane:       { ...base, fill: '#FFFFFF', stroke: '#DDE5EE', shadow: false, radius: 6 },
    plane:      { ...base, fill: '#EAF2F9', stroke: '#CFE0EF', shadow: false, radius: 12,
                  color: BLUE, fontSize: 13.5, align: 'left' },
    // radius 12: the Classic frame corner, stated (the frame path read no
    // radius before design decision 2, 2026-10-08, and always drew 12)
    group:      { ...base, fill: '#F7FAFD', stroke: '#CBD8E5', shadow: false, radius: 12,
                  align: 'left', fontSize: 13 },
    component:  { ...base, fill: '#FFFFFF', stroke: SLATE, radius: 6 },
    queue:      { ...base, fill: '#F2F7FB', stroke: '#0E7490' },
    cloud:      { ...base, fill: '#F4F8FC', stroke: '#7FA6C9' },
    person:     { fill: 'none', stroke: NAVY, strokeWidth: 2, shadow: false,
                  color: NAVY, fontSize: 13, fontFamily: FONT, fontWeight: 600 },
    ellipse:    { ...base, fill: '#FFFFFF', stroke: BLUE },
    triangle:   { ...base, fill: '#FFFFFF', stroke: BLUE },
    // ── classic flowchart symbols ──
    // An unthemed kind falls back to `process` (white on blue), which is right
    // for most of these and wrong for the three that are *defined* by being
    // solid: a junction dot, a fork bar and a filled terminator read as their
    // outline only when they are painted.
    trapezoid:       { ...base, fill: '#FFFFFF', stroke: BLUE },
    trapezoidAlt:    { ...base, fill: '#FFFFFF', stroke: BLUE },
    subroutine:      { ...base, fill: '#FFFFFF', stroke: BLUE },
    delay:           { ...base, fill: '#FFFFFF', stroke: BLUE },
    manualInput:     { ...base, fill: '#FFFFFF', stroke: BLUE },
    loopLimit:       { ...base, fill: '#FFFFFF', stroke: BLUE },
    display:         { ...base, fill: '#FFFFFF', stroke: BLUE },
    dividedProcess:  { ...base, fill: '#FFFFFF', stroke: BLUE },
    linedProcess:    { ...base, fill: '#F7FAFD', stroke: BLUE },
    stackedProcess:  { ...base, fill: '#FFFFFF', stroke: BLUE },
    taggedProcess:   { ...base, fill: '#FFFFFF', stroke: BLUE },
    paperTape:       { ...base, fill: '#FFFFFF', stroke: BLUE },
    manualFile:      { ...base, fill: '#FFFFFF', stroke: BLUE },
    collate:         { ...base, fill: '#FFFFFF', stroke: BLUE },
    comLink:         { ...base, fill: '#FFFBEB', stroke: AMBER },
    // the storage family keeps the cylinder's violet, so a reader can tell
    // "this is where data rests" from across the page without reading a label
    storedData:      { ...base, fill: '#F5F1FE', stroke: VIOLET },
    internalStorage: { ...base, fill: '#F5F1FE', stroke: VIOLET },
    directAccess:    { ...base, fill: '#F5F1FE', stroke: VIOLET },
    diskStorage:     { ...base, fill: '#F5F1FE', stroke: VIOLET },
    // the document family keeps the document's slate, for the same reason
    linedDocument:   { ...base, fill: '#FFFFFF', stroke: SLATE },
    stackedDocument: { ...base, fill: '#FFFFFF', stroke: SLATE },
    taggedDocument:  { ...base, fill: '#FFFFFF', stroke: SLATE },
    summary:         { ...base, fill: '#FFFFFF', stroke: SLATE },
    // terminators: an open small circle starts, a ringed circle stops
    smallCircle:     { ...base, fill: '#FFFFFF', stroke: NAVY, strokeWidth: 2 },
    doubleCircle:    { ...base, fill: '#FFFFFF', stroke: RED, strokeWidth: 1.6 },
    // the solid three
    junction:        { ...base, fill: NAVY, stroke: NAVY, shadow: false },
    forkBar:         { ...base, fill: NAVY, stroke: NAVY, shadow: false, radius: 2 },
    // annotation braces are strokes with nothing inside them
    braceL:          { ...base, fill: 'none', stroke: SLATE, shadow: false,
                       color: SLATE, fontSize: 12.5, fontWeight: 400 },
    braceR:          { ...base, fill: 'none', stroke: SLATE, shadow: false,
                       color: SLATE, fontSize: 12.5, fontWeight: 400 },
    braces:          { ...base, fill: 'none', stroke: SLATE, shadow: false,
                       color: SLATE, fontSize: 12.5, fontWeight: 400 },
    text:       { ...base, fill: 'none', stroke: 'none', shadow: false,
                  fontWeight: 500, fontSize: 14, color: NAVY },
    image:      { fill: 'none', stroke: 'none', shadow: false,
                  color: NAVY, fontFamily: FONT, fontSize: 12.5, fontWeight: 600 },
    icon:       { fill: 'none', stroke: 'none', shadow: false, iconOnly: true,
                  color: NAVY, fontFamily: FONT, fontSize: 12.5, fontWeight: 600,
                  align: 'center', valign: 'middle' },
    /** Large service glyph with the caption in a band beneath it. The plate is
     *  painted `none` so the mark is the node; geometry lives in
     *  `src/style/iconTileGeometry.ts`, shared by the canvas and the export. */
    cloudTile:  { fill: 'none', stroke: 'none', strokeWidth: 0, shadow: false, iconOnly: true,
                  color: NAVY, fontFamily: FONT, fontSize: 12.5, fontWeight: 600,
                  align: 'center', valign: 'middle' },

    // ── A9 document figure kit ────────────────────────────────────────
    // Numbers read back out of the printed 1050 px page; see
    // `src/stencils/figkit.ts` and `scratch/figdiff/README.md`.
    figBanner:  { ...base, fill: NAVY, stroke: 'none', strokeWidth: 0, shadow: false, radius: 0,
                  color: '#FFFFFF', fontSize: 28, fontWeight: 700, letterSpacing: -0.672,
                  align: 'left', valign: 'top', padding: 12, autoFit: 'off' },
    figPlane:   { ...base, fill: '#EAF2F9', stroke: '#CFE0EF', strokeWidth: 1, shadow: false,
                  radius: 12, color: BLUE, fontSize: 12.5, fontWeight: 800, letterSpacing: 0.25,
                  textCase: 'upper', align: 'left', valign: 'top', autoFit: 'off' },
    figCard:    { ...base, fill: '#FFFFFF', stroke: '#DDE5EE', strokeWidth: 1, shadow: false,
                  radius: 9, color: NAVY, fontSize: 11.5, fontWeight: 700, lineHeight: 1,
                  bodyColor: '#64748B', bodySize: 9.8, align: 'left', valign: 'top' },
    // no `letterSpacing`: `labelGeometry` applies one tracking value to the
    // heading *and* the body, and the document only tracks the heading — a
    // 1.33 px leak into three lines of body copy is far more visible than the
    // heading being set solid
    figCallout: { ...base, fill: '#EFF6FC', stroke: '#CFE0EF', strokeWidth: 1, shadow: false,
                  radius: 11, color: BLUE, fontSize: 9.5, fontWeight: 800,
                  bodyColor: '#0B2E4F', bodySize: 11, lineHeight: 1.192,
                  align: 'left', valign: 'top', autoFit: 'off' },
    figChevron: { fill: '#94A3B8', stroke: 'none', strokeWidth: 0, shadow: false,
                  color: '#94A3B8', fontFamily: FONT, fontSize: 10 },
    figChip:    { ...base, fill: '#DCFCE7', stroke: 'none', strokeWidth: 0, shadow: false,
                  color: '#14532D', fontSize: 9, fontWeight: 800, letterSpacing: 0.63,
                  align: 'center', valign: 'middle', autoFit: 'off' },
    // the head sits *beside* the number badge on one baseline and the body
    // starts back at the cell's left padding, so the body is drawn from
    // `decor()` (`bodyInDecor`) and the label box is the head alone.
    // `lineHeight` solves 13.5 × 1.22 × 0.9836 = 16.2, the document's leading.
    figStepCell:{ ...base, fill: '#FFFFFF', stroke: 'none', strokeWidth: 0, shadow: false,
                  radius: 0, color: NAVY, fontSize: 13.5, fontWeight: 700,
                  letterSpacing: -0.135, lineHeight: 0.9836,
                  bodyColor: SLATE, bodySize: 11, bodyInDecor: true, autoFit: 'off',
                  align: 'left', valign: 'top' },
    // 12 × 1.22 × 1.016 = 14.88, and the evidence line lives under a dashed
    // rule, so it too is `decor`'s business
    figPhaseCard:{ ...base, fill: '#EAF2F9', stroke: '#CFE0EF', strokeWidth: 1, shadow: false,
                  radius: 11, color: NAVY, fontSize: 12, fontWeight: 700, lineHeight: 1.016,
                  bodyColor: '#5A6A7C', bodySize: 9.6, bodyInDecor: true, autoFit: 'off',
                  align: 'left', valign: 'top' },
    figFlow:    { ...base, fill: '#FFFFFF', stroke: '#DDE5EE', strokeWidth: 1, shadow: false,
                  radius: 14, color: BLUE, fontSize: 10, fontWeight: 800, letterSpacing: 1.5,
                  textCase: 'upper', align: 'left', valign: 'top', autoFit: 'off' },
    figArrow:   { ...base, fill: '#94A3B8', stroke: '#94A3B8', strokeWidth: 2, shadow: false,
                  color: '#94A3B8', fontSize: 10, lineHeight: 1, autoFit: 'off' },
    figActor:   { ...base, fill: 'none', stroke: 'none', strokeWidth: 0, shadow: false, radius: 0,
                  color: '#FFFFFF', fontSize: 11.5, fontWeight: 700, lineHeight: 1.0246,
                  bodyColor: '#9FC1DC', bodySize: 9.3,
                  align: 'center', valign: 'middle', autoFit: 'off' },
    figLifeline:{ fill: 'none', stroke: '#CBD5E1', strokeWidth: 1, strokeStyle: 'dashed',
                  shadow: false, color: '#64748B', fontFamily: FONT, fontSize: 9,
                  fontWeight: 500, lineHeight: 1, align: 'center', valign: 'top', autoFit: 'off' },
    // 10.3 × 1.22 × 1.1476 = 14.42, the document's `.mtxt` leading
    figMsg:     { ...base, fill: 'none', stroke: BLUE, strokeWidth: 2, shadow: false,
                  color: '#334155', fontSize: 10.3, fontWeight: 400, lineHeight: 1.1476,
                  align: 'center', valign: 'bottom', autoFit: 'off' },
    figTable:   { ...base, fill: '#FFFFFF', stroke: '#DDE5EE', strokeWidth: 1, shadow: false,
                  radius: 13, color: BLUE, fontSize: 10, fontWeight: 800, letterSpacing: 1.5,
                  textCase: 'upper', align: 'left', valign: 'top', autoFit: 'off' },
    figNote:    { ...base, fill: 'none', stroke: 'none', strokeWidth: 0, shadow: false,
                  color: '#64748B', fontSize: 10.5, fontWeight: 400, lineHeight: 1.23,
                  align: 'left', valign: 'top', autoFit: 'off' },
    // `lineHeight` is the document's `.ki` leading — and, like every other
    // typography knob in the kit, it also puts the label on the shared
    // `labelGeometry` path so the canvas and the exporter cannot disagree
    figKey:     { ...base, fill: BLUE, stroke: 'none', strokeWidth: 0, shadow: false,
                  color: SLATE, fontSize: 10, fontWeight: 500, lineHeight: 1.2,
                  align: 'left', valign: 'middle', autoFit: 'off' },
    figLaneHead:{ ...base, fill: DEEP, stroke: 'none', strokeWidth: 0, shadow: false, radius: 0,
                  color: '#FFFFFF', fontSize: 12.5, fontWeight: 700, lineHeight: 1,
                  bodyColor: '#9FC1DC', bodySize: 9.5, align: 'left', valign: 'middle' },
    figLaneCell:{ ...base, fill: '#FFFFFF', stroke: 'none', strokeWidth: 0, shadow: false, radius: 0,
                  color: NAVY, fontSize: 11.5, fontWeight: 700, lineHeight: 1,
                  bodyColor: '#546274', bodySize: 10.3, align: 'left', valign: 'middle' },
    figRow:     { ...base, fill: 'none', stroke: 'none', strokeWidth: 0, shadow: false,
                  color: NAVY, fontSize: 11, lineHeight: 1, align: 'left', valign: 'top' },
    // named styles the kit reuses on existing kinds
    figSection: { ...base, fill: 'none', stroke: 'none', strokeWidth: 0, shadow: false,
                  color: BLUE, fontSize: 10, fontWeight: 800, letterSpacing: 1.5,
                  textCase: 'upper', align: 'left', valign: 'top', autoFit: 'off' },
    figPanel:   { ...base, fill: '#FFFFFF', stroke: '#DDE5EE', strokeWidth: 1, shadow: false,
                  radius: 14, color: NAVY, fontSize: 11.5, lineHeight: 1,
                  align: 'left', valign: 'top' },
    figState:   { ...base, fill: '#FFFFFF', stroke: BLUE, strokeWidth: 1.5, shadow: false,
                  radius: 10, color: NAVY, fontSize: 11.8, fontWeight: 700, lineHeight: 1.05,
                  bodyColor: '#64748B', bodySize: 9.3, align: 'center', valign: 'middle' },
    // Figure 29's variant of the phase card: a 4 px accent edge, a word badge
    // instead of a number, no location line and a shorter title block
    figCaseCard:{ ...base, fill: '#F1FAF3', stroke: '#CFE9D6', strokeWidth: 1, shadow: false,
                  radius: 11, color: NAVY, fontSize: 12.2, fontWeight: 700, lineHeight: 1.0246,
                  bodyColor: '#5A6A7C', bodySize: 10, bodyInDecor: true, autoFit: 'off',
                  align: 'left', valign: 'top' },
  },
  edge: {
    default: { stroke: '#456079', strokeWidth: 2, end: 'arrow', fontSize: 11.5, color: '#33465A' },
    pass:    { stroke: GREEN, strokeWidth: 2, end: 'arrow', fontSize: 11.5, color: GREEN },
    fail:    { stroke: RED, strokeWidth: 2, end: 'arrow', fontSize: 11.5, color: RED },
    retry:   { stroke: AMBER, strokeWidth: 1.8, end: 'arrow', strokeStyle: 'dashed',
               fontSize: 11.5, color: AMBER },
    async:   { stroke: '#7B8FA3', strokeWidth: 1.7, end: 'open', strokeStyle: 'dashed',
               fontSize: 11.5, color: '#54697E' },
    message: { stroke: BLUE, strokeWidth: 1.9, end: 'arrow', fontSize: 12, color: '#22364A' },
    return:  { stroke: '#4F7FA8', strokeWidth: 1.6, end: 'open', strokeStyle: 'dashed',
               fontSize: 12, color: '#22364A' },
    thin:    { stroke: '#B6C4D2', strokeWidth: 1.2, end: 'none' },
  },
};

export const EDGE_KEYS = Object.keys(THEME.edge);
export const NODE_KEYS = Object.keys(THEME.node);
