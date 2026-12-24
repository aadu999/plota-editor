/**
 * Saved presentation templates on disk, for the CLI (`plota template save |
 * list | rm`, `plota deck --template <name>`) and the local MCP server
 * (`save_presentation_template`, `create_presentation {template:"<name>"}`).
 *
 *   <dir>/<slug>/template.diagram.json   the template (asset store: pictures and fonts once)
 *   <dir>/<slug>/template.json           name, description, tags, kind, facts, version, dates
 *   <dir>/<slug>/previous.diagram.json   the version the last save replaced
 *
 * The directory is `PLOTA_TEMPLATES_DIR`, else `~/.plota/templates`, so the
 * CLI and a local MCP server share one library. Node only (node:fs).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { DiagramFile } from '../engine/types';
import {
  type TemplateFacts, type TemplateKind, type TemplateSettings,
  readTemplateFile, renamedTemplate, slug, templateFacts, templateFileJson, templateName, withSettings,
} from './templateKit.ts';

export interface DirTemplate {
  name: string;
  /** the folder under the library directory */
  slug: string;
  description?: string;
  tags: string[];
  kind: TemplateKind;
  version: number;
  createdAt: number;
  updatedAt: number;
  facts: Omit<TemplateFacts, 'settings' | 'logo' | 'name'>;
  /** bytes of template.diagram.json */
  bytes: number;
  /** the template file */
  path: string;
}

const FILE = 'template.diagram.json';
const META = 'template.json';
const PREV = 'previous.diagram.json';

/** The library directory: `PLOTA_TEMPLATES_DIR`, else `~/.plota/templates`. */
export function templatesDir(env: Record<string, string | undefined> = process.env): string {
  const v = env.PLOTA_TEMPLATES_DIR?.trim();
  return v ? resolve(v) : join(homedir(), '.plota', 'templates');
}

function readMeta(dir: string, s: string): DirTemplate | undefined {
  try {
    const m = JSON.parse(readFileSync(join(dir, s, META), 'utf8')) as DirTemplate;
    if (typeof m.name !== 'string') return undefined;
    return { ...m, slug: s, tags: Array.isArray(m.tags) ? m.tags : [], path: join(dir, s, FILE) };
  } catch { return undefined; }
}

/** Every saved template, newest first. */
export function listDirTemplates(dir = templatesDir()): DirTemplate[] {
  if (!existsSync(dir)) return [];
  const out: DirTemplate[] = [];
  for (const s of readdirSync(dir)) {
    if (!existsSync(join(dir, s, FILE))) continue;
    const m = readMeta(dir, s);
    if (m) out.push(m);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** A saved template by name (case-insensitive) or folder name. */
export function findDirTemplate(ref: string, dir = templatesDir()): DirTemplate | undefined {
  const low = ref.trim().toLowerCase();
  const list = listDirTemplates(dir);
  return list.find((t) => t.name.toLowerCase() === low) ?? list.find((t) => t.slug === low || t.slug === slug(ref));
}

/** The template document saved under that name, or undefined. */
export function loadDirTemplate(ref: string, dir = templatesDir()): DiagramFile | undefined {
  const t = findDirTemplate(ref, dir);
  if (!t) return undefined;
  return readTemplateFile(readFileSync(t.path, 'utf8'));
}

export interface SaveDirOptions { name?: string; description?: string; tags?: string[]; now?: number }

/**
 * Save a template under its name (or `o.name`). Saving over a name keeps the
 * version it replaces as previous.diagram.json.
 */
export function saveDirTemplate(file: DiagramFile, o: SaveDirOptions = {}, dir = templatesDir()): DirTemplate {
  let f = o.name?.trim() ? renamedTemplate(file, o.name) : file;
  if (o.description !== undefined || o.tags !== undefined) {
    f = withSettings(f, {
      ...(o.description !== undefined ? { description: o.description.trim() || undefined } : {}),
      ...(o.tags !== undefined ? { tags: [...new Set(o.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))] } : {}),
    } as TemplateSettings);
  }
  const facts = templateFacts(f);
  if (!facts) throw new Error(`“${f.title}” is not a presentation template`);
  const name = templateName(f);
  const prior = findDirTemplate(name, dir);
  const s = prior?.slug ?? slug(name);
  const folder = join(dir, s);
  mkdirSync(folder, { recursive: true });
  const target = join(folder, FILE);
  if (existsSync(target)) renameSync(target, join(folder, PREV));
  const text = templateFileJson(f);
  writeFileSync(target, text);
  const now = o.now ?? Date.now();
  const { settings, logo: _logo, name: _n, ...rest } = facts;
  const meta: DirTemplate = {
    name, slug: s, ...(settings.description ? { description: settings.description } : {}), tags: settings.tags ?? [],
    kind: facts.kind, version: (prior?.version ?? 0) + 1, createdAt: prior?.createdAt ?? now, updatedAt: now,
    facts: rest, bytes: Buffer.byteLength(text), path: target,
  };
  const { path: _p, ...stored } = meta;
  writeFileSync(join(folder, META), JSON.stringify(stored, null, 2) + '\n');
  return meta;
}

/** Remove a saved template. Returns what was removed, or undefined. */
export function removeDirTemplate(ref: string, dir = templatesDir()): DirTemplate | undefined {
  const t = findDirTemplate(ref, dir);
  if (!t) return undefined;
  rmSync(join(dir, t.slug), { recursive: true, force: true });
  return t;
}
