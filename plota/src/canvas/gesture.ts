/**
 * The document as the side panels should see it while a canvas gesture runs.
 *
 * A shape drag writes the document on every pointer move (`mutateQuiet`), and
 * every panel that subscribes to the whole document — the Inspector with its
 * shape grid first of all — re-rendered with it, which on a large chart cost
 * more than the drag itself. During a drag, resize or rotate the panels read
 * the document as it was when the gesture began; when it ends they catch up
 * in one render. The canvas, the minimap and the status bar still read the
 * live document.
 */
import { useEditor } from '../engine/store';
import type { EditorState } from '../engine/store';
import type { Doc } from '../engine/types';

let frozen: Doc | null = null;

/** Store selector for panels: the document, held still for a gesture. */
export const panelDoc = (s: EditorState): Doc => frozen ?? s.doc;

export function beginCanvasGesture(): void {
  frozen = useEditor.getState().doc;
}

export function endCanvasGesture(): void {
  if (!frozen) return;
  frozen = null;
  // nothing in the store changed by this, so re-run the panels' selectors
  useEditor.setState({});
}
