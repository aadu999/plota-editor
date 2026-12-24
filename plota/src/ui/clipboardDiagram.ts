/**
 * Clipboard sniffing for the global paste handler.
 *
 * The sniffer itself moved to `src/io/sniffDiagram` so the *file* importer can
 * use the very same classification — paste and import must never disagree
 * about what a payload is. This module stays the paste handler's front door.
 */
export {
  clipboardDiagramPayload, stripFence, DRAWIO_RE, LUCID_RE,
} from '../io/sniffDiagram.ts';
export type { ClipboardDiagramKind, ClipboardDiagramPayload } from '../io/sniffDiagram.ts';

export function isEditablePasteTarget(target: { tagName?: string; isContentEditable?: boolean } | null): boolean {
  return !!target && (target.isContentEditable === true || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName ?? ''));
}
