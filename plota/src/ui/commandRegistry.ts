/**
 * Feature modules register commands, toolbar items and panels here instead of
 * editing the palette/toolbar/shell directly. Keeps additive work from
 * colliding in shared files.
 */
import type { JSX } from 'react';
import type { IconName } from './icons';

export interface RegisteredCommand {
  id: string;
  title: string;
  group?: string;
  hint?: string;
  keywords?: string;
  icon?: IconName;
  /** shown but disabled when this returns false */
  enabled?: () => boolean;
  run: () => void;
}

export interface RegisteredPanel {
  id: string;
  title: string;
  icon?: IconName;
  side: 'left' | 'right' | 'bottom';
  order?: number;
  render: () => JSX.Element;
}

export interface RegisteredOverlay {
  id: string;
  /** drawn in canvas coordinates inside the transformed <g> */
  layer: 'canvas' | 'screen';
  order?: number;
  render: () => JSX.Element | null;
}

const commands = new Map<string, RegisteredCommand>();
const panels = new Map<string, RegisteredPanel>();
const overlays = new Map<string, RegisteredOverlay>();
const listeners = new Set<() => void>();

const ping = () => listeners.forEach((l) => l());

export function registerCommand(c: RegisteredCommand): () => void {
  commands.set(c.id, c); ping();
  return () => { commands.delete(c.id); ping(); };
}
export function registerCommands(list: RegisteredCommand[]): () => void {
  list.forEach((c) => commands.set(c.id, c)); ping();
  return () => { list.forEach((c) => commands.delete(c.id)); ping(); };
}
export function registerPanel(p: RegisteredPanel): () => void {
  panels.set(p.id, p); ping();
  return () => { panels.delete(p.id); ping(); };
}
export function registerOverlay(o: RegisteredOverlay): () => void {
  overlays.set(o.id, o); ping();
  return () => { overlays.delete(o.id); ping(); };
}

export const listCommands = (): RegisteredCommand[] => [...commands.values()];
export const listPanels = (side?: RegisteredPanel['side']): RegisteredPanel[] =>
  [...panels.values()].filter((p) => !side || p.side === side)
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
export const listOverlays = (layer: RegisteredOverlay['layer']): RegisteredOverlay[] =>
  [...overlays.values()].filter((o) => o.layer === layer)
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

export function subscribeRegistry(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/**
 * Auto layout (`src/layout`) brings up its own command set, right-rail panel
 * and canvas preview overlay. It is loaded from here, lazily and only in a
 * browser, because the registry is the one module every piece of chrome
 * already imports - which keeps the bootstrap out of the shared shell files
 * that other features own, and keeps this module importable from `node:test`.
 */
if (typeof document !== 'undefined') {
  void import('../layout/feature.tsx')
    .then((m) => m.initLayoutFeatures())
    .catch(() => { /* layout is additive; the editor works without it */ });

  /**
   * WebMCP: publish the editor as tools a browser-resident agent can call, so
   * an agent can work on the document that is open rather than on a copy of
   * its own. A browser without WebMCP (most of them today) loads nothing
   * beyond this check — see `src/webmcp/register.ts`.
   */
  void import('../webmcp/register.ts')
    .then((m) => m.initWebMCP())
    .catch(() => { /* the editor does not depend on being agent-callable */ });
}
