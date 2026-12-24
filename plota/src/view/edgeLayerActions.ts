/**
 * Actions for `Doc.edgesOnTop`, shared by the View toolbar, the Inspector's
 * Canvas section and the command palette — the same shape as
 * `canvasBackgroundActions.ts`, so there is one place that both writes the
 * document and announces what happened.
 *
 * The decision itself is in `edgeLayers.ts`; nothing here knows about paint
 * order.
 */
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { edgesOnTop } from './edgeLayers';

/** Is this document painting every connector above every shape? */
export function connectorsInFront(): boolean {
  return edgesOnTop(useEditor.getState().doc);
}

export function setConnectorsInFront(v: boolean, announce = true): void {
  useEditor.getState().setEdgesOnTop(v);
  if (announce) {
    useUI.getState().notify(v
      ? 'Connectors in front of shapes'
      : 'Connectors back to their own z-order');
  }
}

export function toggleConnectorsInFront(): void {
  setConnectorsInFront(!connectorsInFront());
}
