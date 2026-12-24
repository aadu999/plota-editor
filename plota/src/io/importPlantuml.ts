/**
 * A deliberately small PlantUML reader: enough of the `@startuml … @enduml`
 * vocabulary to make pasted snippets land as real shapes.
 *
 * Understood: `A --> B : label` (all the `-`/`.`/`=` arrow spellings),
 * `participant/actor/class/component/database/entity/usecase X as Y`,
 * `[*] --> A` start/stop markers and `title`.
 */
import type { DEdge, DNode, ID, ShapeKind } from '../engine/types.ts';
import { emptyDiagram, fitDiagram } from './importedDiagram.ts';
import type { ImportedDiagram, ImportOutcome } from './importedDiagram.ts';

const DECL_KIND: Record<string, ShapeKind> = {
  participant: 'process', actor: 'person', boundary: 'process', control: 'process',
  entity: 'erdEntity', collections: 'process', queue: 'queue',
  class: 'umlClass', interface: 'umlInterface', abstract: 'umlClass', enum: 'umlClass',
  component: 'component', database: 'store', node: 'rect', cloud: 'cloud',
  folder: 'umlPackage', package: 'umlPackage', usecase: 'umlUseCase', rectangle: 'rect',
  storage: 'store', card: 'card', agent: 'process', state: 'process',
};

const DECL_RE = new RegExp(
  `^\\s*(?:abstract\\s+)?(${Object.keys(DECL_KIND).join('|')})\\s+` +
  `(?:"([^"]+)"|([\\w.$]+))\\s*(?:as\\s+([\\w.$]+))?\\s*(?:<<[^>]*>>)?\\s*\\{?\\s*$`, 'i');

const ARROW_RE = /^\s*(?:"([^"]+)"|\[\*\]|([\w.$]+))\s*([-.=]{1,2}(?:up|down|left|right|[lrud])?[-.=>ox|*]{0,4}>?|<[-.=|ox*]{1,4})\s*(?:"([^"]+)"|\[\*\]|([\w.$]+))\s*(?::\s*(.*))?$/;

const isNoise = (line: string): boolean =>
  !line
  || line.startsWith("'")
  || line.startsWith('!')
  || /^@(start|end)/i.test(line)
  || /^(skinparam|hide|show|scale|autonumber|left to right|top to bottom|legend|end legend|note|end note|box|end box|activate|deactivate|alt|else|opt|loop|end|group|== )/i.test(line);

/** `@startuml … @enduml` (or a bare snippet) → diagram. Never throws. */
export function plantumlToDiagram(text: string, title = 'PlantUML paste'): ImportOutcome {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'empty PlantUML' };
  const diagram: ImportedDiagram = emptyDiagram(title);
  const kinds = new Map<ID, ShapeKind>();
  const labels = new Map<ID, string>();
  const orderIds: ID[] = [];
  const edges: { from: ID; to: ID; label?: string; dashed: boolean; back: boolean }[] = [];
  let terminals = 0;

  const declare = (id: ID, label: string, kind: ShapeKind | null): void => {
    if (!kinds.has(id)) { kinds.set(id, kind ?? 'process'); orderIds.push(id); }
    else if (kind) kinds.set(id, kind);
    if (label && !labels.has(id)) labels.set(id, label);
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (isNoise(line)) continue;
    const titleMatch = /^title\s+(.+)$/i.exec(line);
    if (titleMatch) { diagram.title = titleMatch[1].trim(); continue; }

    const decl = DECL_RE.exec(line);
    if (decl) {
      const kind = DECL_KIND[decl[1].toLowerCase()] ?? 'process';
      const name = decl[2] ?? decl[3] ?? '';
      const alias = decl[4] ?? name;
      declare(alias, name, kind);
      continue;
    }

    const arrow = ARROW_RE.exec(line);
    if (!arrow) continue;
    const leftIsTerminal = /^\s*\[\*\]/.test(line);
    const left = arrow[1] ?? arrow[2] ?? (leftIsTerminal ? `__start${terminals += 1}` : '');
    const right = arrow[4] ?? arrow[5] ?? `__end${terminals += 1}`;
    if (!left || !right) continue;
    const back = arrow[3].startsWith('<');
    declare(left, arrow[1] ?? '', left.startsWith('__start') ? 'start' : null);
    declare(right, arrow[4] ?? '', right.startsWith('__end') ? 'end' : null);
    edges.push({
      from: back ? right : left,
      to: back ? left : right,
      label: arrow[6]?.trim() || undefined,
      dashed: arrow[3].includes('.'),
      back,
    });
  }

  if (!orderIds.length) return { ok: false, error: 'no PlantUML statements recognised' };

  const COLS = Math.max(1, Math.round(Math.sqrt(orderIds.length)));
  orderIds.forEach((id, index) => {
    const kind = kinds.get(id) ?? 'process';
    const terminal = kind === 'start' || kind === 'end';
    const node: DNode = {
      id, kind, layer: 'base', styleKey: kind,
      x: (index % COLS) * 240,
      y: Math.floor(index / COLS) * 150,
      w: terminal ? 110 : 180,
      h: terminal ? 56 : 76,
      text: labels.get(id) || (id.startsWith('__start') ? 'Start' : id.startsWith('__end') ? 'End' : id),
    };
    diagram.nodes[id] = node;
    diagram.order.push(id);
  });

  edges.forEach((e, index) => {
    const id = `puml_e${index + 1}`;
    const edge: DEdge = {
      id, layer: 'base', routing: 'orthogonal',
      from: { node: e.from }, to: { node: e.to },
      ...(e.dashed ? { style: { strokeStyle: 'dashed' as const } } : {}),
    };
    if (e.label) edge.label = e.label;
    diagram.edges[id] = edge;
  });

  return { ok: true, diagram: fitDiagram(diagram) };
}

export const isPlantuml = (text: string): boolean =>
  typeof text === 'string' && /@startuml\b/i.test(text);
