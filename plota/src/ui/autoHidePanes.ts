export type PaneSide = 'left' | 'right';

export const AUTO_HIDE_LEAVE_MS = 450;

export interface AutoHideSnapshot {
  autoHidePanes: boolean;
  leftOpen: boolean;
  inspectorOpen: boolean;
  rightTab: string;
  hasSelection: boolean;
  inspectorFollowsSelection: boolean;
  rightBusy?: boolean;
}

export interface AutoHideHost {
  read(): AutoHideSnapshot;
  collapseLeft(): void;
  collapseInspector(): void;
  expandInspector(): void;
  isEditing(side: PaneSide): boolean;
  schedule(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  cancel(id: ReturnType<typeof setTimeout>): void;
}

export interface AutoHideController {
  onPanelEnter(side: PaneSide): void;
  onPanelLeave(side: PaneSide): void;
  onPanelFocusIn(side: PaneSide): void;
  onPanelFocusOut(side: PaneSide): void;
  onPanelActivity(side: PaneSide): void;
  onCanvasPointerDown(): void;
  onCanvasInteractAfterSelect(): void;
  onEscape(): void;
  onSelectionChange(hasSelection: boolean): void;
  onPaneOpenChange(side: PaneSide, open: boolean): void;
  dispose(): void;
}

export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

/**
 * Coordinates auto-hiding of the left library panel and right inspector rail.
 * Keeps panels open while hovered or while an editable control inside them has
 * focus, and collapses them on canvas interaction, Escape, or pointer/focus leave.
 */
export function createAutoHideController(host: AutoHideHost): AutoHideController {
  const hovered: Record<PaneSide, boolean> = { left: false, right: false };
  const activeUse: Record<PaneSide, boolean> = { left: false, right: false };
  const timers: Record<PaneSide, ReturnType<typeof setTimeout> | null> = { left: null, right: null };
  let hidRight = false;

  const cancelTimer = (side: PaneSide): void => {
    const id = timers[side];
    if (id !== null) {
      host.cancel(id);
      timers[side] = null;
    }
  };

  const isInUse = (side: PaneSide, snap: AutoHideSnapshot): boolean =>
    activeUse[side] || host.isEditing(side) || (side === 'right' && !!snap.rightBusy);

  const collapseRightIfIdle = (snap: AutoHideSnapshot): void => {
    if (!snap.inspectorOpen || snap.hasSelection || host.isEditing('right') || snap.rightBusy) return;
    if (snap.rightTab === 'inspector') hidRight = true;
    host.collapseInspector();
  };

  const scheduleHide = (side: PaneSide): void => {
    cancelTimer(side);
    const snap = host.read();
    if (!snap.autoHidePanes) return;
    if (hovered[side] || isInUse(side, snap)) return;
    if (side === 'right' && snap.hasSelection) return;
    timers[side] = host.schedule(() => {
      timers[side] = null;
      const cur = host.read();
      if (!cur.autoHidePanes) return;
      if (hovered[side] || isInUse(side, cur)) return;
      if (side === 'left') {
        if (cur.leftOpen) host.collapseLeft();
      } else {
        collapseRightIfIdle(cur);
      }
    }, AUTO_HIDE_LEAVE_MS);
  };

  return {
    onPanelEnter(side) {
      hovered[side] = true;
      cancelTimer(side);
    },
    onPanelLeave(side) {
      hovered[side] = false;
      scheduleHide(side);
    },
    onPanelFocusIn(side) {
      cancelTimer(side);
    },
    onPanelFocusOut(side) {
      scheduleHide(side);
    },
    onPanelActivity(side) {
      activeUse[side] = true;
      cancelTimer(side);
    },
    onCanvasPointerDown() {
      activeUse.left = false;
      activeUse.right = false;
      const snap = host.read();
      if (!snap.autoHidePanes) return;
      cancelTimer('left');
      if (snap.leftOpen && !host.isEditing('left')) host.collapseLeft();
    },
    onCanvasInteractAfterSelect() {
      const snap = host.read();
      if (!snap.autoHidePanes) return;
      cancelTimer('right');
      collapseRightIfIdle(snap);
    },
    onEscape() {
      activeUse.left = false;
      activeUse.right = false;
      const snap = host.read();
      if (!snap.autoHidePanes) return;
      cancelTimer('left');
      cancelTimer('right');
      if (snap.leftOpen && !host.isEditing('left')) host.collapseLeft();
      collapseRightIfIdle(snap);
    },
    onSelectionChange(hasSelection) {
      const snap = host.read();
      if (!snap.autoHidePanes || snap.rightTab !== 'inspector') return;
      if (hasSelection && !snap.inspectorOpen && hidRight) {
        hidRight = false;
        if (snap.inspectorFollowsSelection) host.expandInspector();
      } else if (!hasSelection && snap.inspectorOpen && !hovered.right && !isInUse('right', snap)) {
        hidRight = true;
        host.collapseInspector();
      }
    },
    onPaneOpenChange(side, open) {
      if (side === 'right' && open) hidRight = false;
      if (!open) {
        hovered[side] = false;
        activeUse[side] = false;
        cancelTimer(side);
      }
    },
    dispose() {
      cancelTimer('left');
      cancelTimer('right');
    },
  };
}
