/**
 * Layers panel + the transform/grouping command set.
 *
 * Registered through `commandRegistry`, so neither the Shell, the Toolbar nor
 * the command palette needs editing. `initTransformFeature()` is idempotent and
 * is called once from Canvas.
 */
import React, { useState, type JSX } from 'react';
import { useEditor } from '../engine/store';
import type { ID, Layer } from '../engine/types';
import * as TF from '../engine/transform';
import { registerCommands, registerPanel } from './commandRegistry';
import { useUI } from './uiState';
import { Icon } from './icons';

// ───────────────────────────────────────────────────────── panel

const btn: React.CSSProperties = {
  border: '1px solid var(--c-line, #d9e0e8)', background: 'transparent',
  borderRadius: 4, cursor: 'pointer', padding: '1px 5px', fontSize: 11,
  lineHeight: '16px', color: 'inherit',
};

function LayerRow({ layer, index, total, count, selCount }: {
  layer: Layer; index: number; total: number; count: number; selCount: number;
}): JSX.Element {
  const st = useEditor();
  const doc = st.doc;
  const [open, setOpen] = useState(false);
  const members = Object.values(doc.nodes).filter((n) => (n.layer ?? 'base') === layer.id);

  const rename = (): void => {
    void (async () => {
      const name = await useUI.getState().prompt('Rename layer', 'New layer name.', layer.name);
      if (name) st.renameLayer(layer.id, name);
    })();
  };
  const remove = (): void => {
    void (async () => {
      if (doc.layers.length <= 1) { useUI.getState().notify('The last layer cannot be deleted.'); return; }
      const keep = count > 0
        ? await useUI.getState().confirm('Delete layer',
            `“${layer.name}” holds ${count} object${count === 1 ? '' : 's'}. Move them to the layer below instead of deleting them?`,
            'Move objects')
        : false;
      const other = doc.layers.find((l) => l.id !== layer.id)!;
      st.deleteLayer(layer.id, keep ? other.id : undefined);
    })();
  };

  return (
    <div data-layer-row={layer.id}
         style={{ border: '1px solid var(--c-line, #e2e8f0)', borderRadius: 6, marginBottom: 6, padding: '5px 6px' }}>
      <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
        <button type="button" style={btn} title={layer.visible ? 'Hide layer' : 'Show layer'}
                data-layer-visible={layer.id}
                onClick={() => st.setLayerFlag(layer.id, { visible: !layer.visible })}>
          {layer.visible ? '\u{1F441}' : '\u{1F6AB}'}
        </button>
        <button type="button" style={btn} title={layer.locked ? 'Unlock layer' : 'Lock layer'}
                data-layer-lock={layer.id}
                onClick={() => st.setLayerFlag(layer.id, { locked: !layer.locked })}>
          <Icon name={layer.locked ? 'lock' : 'unlock'} size={12} />
        </button>
        <button type="button" onClick={() => setOpen((v) => !v)}
                style={{ ...btn, border: 0, flex: '1 1 auto', textAlign: 'left', overflow: 'hidden',
                         textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: layer.visible ? 1 : 0.5 }}
                title="Show the objects on this layer">
          {open ? '\u25BE ' : '\u25B8 '}{layer.name}
        </button>
        <span style={{ fontSize: 11, opacity: 0.6 }} data-layer-count={layer.id}>{count}</span>
      </div>
      <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
        <button type="button" style={{ ...btn, flex: 1 }} title="Move up" disabled={index === total - 1}
                onClick={() => st.moveLayer(layer.id, 1)}>↑</button>
        <button type="button" style={{ ...btn, flex: 1 }} title="Move down" disabled={index === 0}
                onClick={() => st.moveLayer(layer.id, -1)}>↓</button>
        <button type="button" style={{ ...btn, flex: 1 }} title="Rename" onClick={rename}>Rename</button>
        <button type="button" style={{ ...btn, flex: 1 }} title="Delete layer" onClick={remove}>Delete</button>
      </div>

      {selCount > 0 && (
        <button type="button" style={{ ...btn, marginTop: 4, width: '100%' }}
                data-layer-move={layer.id}
                onClick={() => st.assignLayer([...st.sel.nodes, ...st.sel.edges], layer.id)}>
          Move selection here ({selCount})
        </button>
      )}

      {open && (
        <div style={{ marginTop: 4, maxHeight: 180, overflow: 'auto' }}>
          {members.length === 0 && <div style={{ fontSize: 11, opacity: 0.55, padding: '2px 4px' }}>No objects</div>}
          {members.map((n) => {
            const locked = TF.isNodeLocked(n, doc.layers);
            const selected = st.sel.nodes.includes(n.id);
            return (
              <div key={n.id} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                <button
                  type="button" data-layer-object={n.id}
                  onClick={() => st.select({ nodes: [n.id], edges: [] })}
                  style={{
                    ...btn, border: 0, flex: '1 1 auto', textAlign: 'left',
                    fontWeight: selected ? 700 : 400,
                    opacity: TF.isNodeVisible(n, doc.layers, doc.nodes) ? 1 : 0.45,
                  }}>
                  {locked ? '🔒 ' : ''}{(n.text || n.kind).slice(0, 26)}
                </button>
                <button type="button" style={btn} title={n.hidden ? 'Show' : 'Hide'}
                        onClick={() => st.setNodesHidden([n.id], !n.hidden)}>{n.hidden ? '🚫' : '👁'}</button>
                <button type="button" style={btn} title={n.locked ? 'Unlock' : 'Lock'}
                        onClick={() => st.setNodesLocked([n.id], !n.locked)}>
                  <Icon name={n.locked ? 'lock' : 'unlock'} size={12} /></button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function LayersPanel(): JSX.Element {
  const st = useEditor();
  const doc = st.doc;
  const counts = TF.layerCounts(Object.values(doc.nodes), Object.values(doc.edges));
  const selCount = st.sel.nodes.length + st.sel.edges.length;

  return (
    <div className="panel-scroll" data-panel="layers">
      <div className="sect" style={{ padding: '8px 10px' }}>
        <div className="sect-h" style={{ marginBottom: 6 }}>
          <span className="sect-t" style={{ cursor: 'default' }}>Layers ({doc.layers.length})</span>
        </div>
        {[...doc.layers].reverse().map((l, i) => (
          <LayerRow
            key={l.id} layer={l}
            index={doc.layers.length - 1 - i} total={doc.layers.length}
            count={counts[l.id] ?? 0} selCount={selCount}
          />
        ))}
        <button type="button" className="btn sm" style={{ width: '100%', justifyContent: 'center', marginTop: 4 }}
                data-add-layer="1" onClick={() => st.addLayer()}>+ Add layer</button>
      </div>
    </div>
  );
}

// ───────────────────────────────────────────────────────── commands

const ed = () => useEditor.getState();
const selNodes = (): ID[] => ed().sel.nodes;
const containersInSel = (): ID[] => {
  const d = ed().doc;
  return selNodes().filter((i) => TF.isContainer(d.nodes[i]));
};

/** Delete the selection, asking first when a container would take >3 children. */
export async function deleteSelectionWithChoice(): Promise<void> {
  const s = ed();
  const d = s.doc;
  const containers = containersInSel();
  const kids = containers.reduce((n, c) => n + TF.collectSubtree(d.nodes, c).length, 0);
  if (containers.length && kids > 3) {
    const takeAll = await useUI.getState().confirm(
      'Delete container',
      `This container holds ${kids} objects. Delete its contents too, or keep them on the canvas?`,
      'Delete contents too',
    );
    s.deleteSelectionSmart(takeAll ? 'subtree' : 'promote');
    return;
  }
  s.deleteSelectionSmart('promote');
}

let initialised = false;

export function initTransformFeature(): void {
  if (initialised) return;
  initialised = true;

  const panel = {
    id: 'layers', title: 'Layers', side: 'left' as const, order: 40,
    icon: 'grid' as const, render: () => <LayersPanel />,
  };
  registerPanel(panel);
  // The Shell subscribes to the registry in its own mount effect, which may run
  // *after* Canvas calls us. Re-register on the next tick so the tab list is
  // refreshed whichever order the effects happen to fire in.
  setTimeout(() => registerPanel(panel), 0);

  registerCommands([
    { id: 'group', title: 'Group selection', group: 'Arrange', hint: 'Ctrl+G',
      keywords: 'group container wrap',
      enabled: () => TF.topLevelSelection(ed().doc.nodes, selNodes()).length > 1,
      run: () => { ed().groupSelection(); } },
    { id: 'ungroup', title: 'Ungroup', group: 'Arrange', hint: 'Ctrl+Shift+G',
      keywords: 'ungroup dissolve container',
      enabled: () => containersInSel().length > 0,
      run: () => ed().ungroupSelection() },
    { id: 'group.delete.promote', title: 'Delete container, keep children', group: 'Arrange',
      keywords: 'delete group promote children',
      enabled: () => containersInSel().length > 0,
      run: () => ed().deleteSelectionSmart('promote') },
    { id: 'group.delete.subtree', title: 'Delete container and contents', group: 'Arrange',
      keywords: 'delete group subtree children',
      enabled: () => containersInSel().length > 0,
      run: () => { void deleteSelectionWithChoice(); } },
    { id: 'group.fit', title: 'Fit container to contents', group: 'Arrange',
      keywords: 'fit shrink container contents bounds',
      enabled: () => containersInSel().length > 0,
      run: () => ed().fitContainerToContents() },
    { id: 'group.unparent', title: 'Remove from container', group: 'Arrange',
      keywords: 'unparent detach container',
      enabled: () => selNodes().some((i) => ed().doc.nodes[i]?.parent),
      run: () => ed().setParent(selNodes(), null) },

    { id: 'tidy.matchW', title: 'Tidy: match widths', group: 'Arrange', icon: 'distH',
      keywords: 'tidy match width same size',
      enabled: () => selNodes().length > 1, run: () => ed().matchSizeSelection('w') },
    { id: 'tidy.matchH', title: 'Tidy: match heights', group: 'Arrange', icon: 'distV',
      keywords: 'tidy match height same size',
      enabled: () => selNodes().length > 1, run: () => ed().matchSizeSelection('h') },
    { id: 'tidy.matchSize', title: 'Tidy: match size', group: 'Arrange', icon: 'shape',
      keywords: 'tidy match size equal',
      enabled: () => selNodes().length > 1, run: () => ed().matchSizeSelection('both') },
    { id: 'tidy.spaceH', title: 'Space evenly horizontally', group: 'Arrange', icon: 'distH',
      keywords: 'space distribute evenly horizontal gaps',
      enabled: () => selNodes().length > 2, run: () => ed().spaceEvenlySelection('h') },
    { id: 'tidy.spaceV', title: 'Space evenly vertically', group: 'Arrange', icon: 'distV',
      keywords: 'space distribute evenly vertical gaps',
      enabled: () => selNodes().length > 2, run: () => ed().spaceEvenlySelection('v') },

    { id: 'lock.toggle', title: 'Lock / unlock selection', group: 'Arrange', icon: 'lock',
      hint: 'Ctrl+L', keywords: 'lock unlock freeze',
      enabled: () => selNodes().length + ed().sel.edges.length > 0,
      run: () => ed().toggleLockSelection() },
    { id: 'hide.toggle', title: 'Hide / show selection', group: 'Arrange',
      hint: 'Ctrl+Shift+H', keywords: 'hide show visibility',
      enabled: () => selNodes().length + ed().sel.edges.length > 0,
      run: () => ed().toggleHideSelection() },
    { id: 'layers.showAll', title: 'Show all layers and objects', group: 'Arrange',
      keywords: 'show all layers unhide reveal',
      run: () => {
        const s = ed();
        s.mutate('Show everything', (d) => {
          d.layers.forEach((l) => { l.visible = true; });
          Object.values(d.nodes).forEach((n) => { delete n.hidden; });
          Object.values(d.edges).forEach((e) => { delete e.hidden; });
        });
      } },
    { id: 'layers.add', title: 'Add layer', group: 'Arrange', icon: 'plus',
      keywords: 'layer new add', run: () => { ed().addLayer(); } },

    { id: 'rotate.cw', title: 'Rotate 90° clockwise', group: 'Arrange',
      keywords: 'rotate turn 90 clockwise',
      enabled: () => selNodes().length > 0, run: () => ed().rotateNodes(selNodes(), 90) },
    { id: 'rotate.ccw', title: 'Rotate 90° anticlockwise', group: 'Arrange',
      keywords: 'rotate turn 90 anticlockwise counter',
      enabled: () => selNodes().length > 0, run: () => ed().rotateNodes(selNodes(), -90) },
    { id: 'rotate.reset', title: 'Reset rotation', group: 'Arrange',
      keywords: 'rotate reset zero straighten',
      enabled: () => selNodes().some((i) => ed().doc.nodes[i]?.rotation),
      run: () => ed().rotateNodes(selNodes(), 0, { absolute: true, label: 'Reset rotation' }) },
  ]);
}
