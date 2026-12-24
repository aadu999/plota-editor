/**
 * The data model: SQL migrations, Prisma, TypeORM, Django and SQLAlchemy
 * models → entities (build_erd attribute lines) and relationships.
 *
 * When one schema is described twice (migrations and an ORM), the first
 * source read wins per entity name; ORM sources are read first because they
 * carry relationship names that migrations lose.
 */
import { parseSql } from '../../ai/codeImport.ts';
import type { RepoFiles } from '../files.ts';
import { extOf, lineAt, lineOf } from '../files.ts';
import type { Entity, EntityRelation, Evidence, RepoModel } from '../model.ts';

interface Acc { entities: Map<string, Entity>; relations: EntityRelation[] }

const key = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function addEntity(acc: Acc, e: Entity): void {
  if (acc.entities.has(key(e.name))) return;
  acc.entities.set(key(e.name), e);
}

function addRel(acc: Acc, r: EntityRelation): void {
  if (acc.relations.some((x) => key(x.from) === key(r.from) && key(x.to) === key(r.to))) return;
  acc.relations.push(r);
}

/** Close the brace/paren opened at `open`; returns the index of the closer. */
function closeAt(text: string, open: number, o = '{', c = '}'): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === o) depth++;
    else if (text[i] === c && --depth === 0) return i;
  }
  return text.length;
}

// ───────────────────────────────────────────── Prisma
function readPrisma(path: string, text: string, acc: Acc): void {
  const enums = new Set([...text.matchAll(/enum\s+(\w+)\s*\{/g)].map((m) => m[1]));
  const models = new Set([...text.matchAll(/model\s+(\w+)\s*\{/g)].map((m) => m[1]));
  for (const m of text.matchAll(/model\s+(\w+)\s*\{/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const body = text.slice(open + 1, closeAt(text, open));
    const attrs: string[] = [];
    const fks = new Map<string, string>();
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      const f = /^(\w+)\s+([\w]+)(\[\])?(\?)?\s*(.*)$/.exec(line);
      if (!f || line.startsWith('//') || line.startsWith('@@')) continue;
      const [, field, type, list, , rest] = f;
      if (models.has(type)) {
        const rel = /@relation\([^)]*fields:\s*\[([^\]]+)\]/.exec(rest);
        if (rel) {
          fks.set(rel[1].split(',')[0].trim(), type);
          addRel(acc, { from: m[1], to: type, cardinality: 'n-1', label: field.slice(0, 14), evidence: [{ file: path, line: lineAt(text, open + 1 + body.indexOf(raw)) }] });
        } else if (list) {
          // the other side of a 1-n: recorded on the side that holds the key
        }
        continue;
      }
      const marker = /@id\b/.test(rest) ? 'PK ' : /@unique\b/.test(rest) ? 'UQ ' : '';
      attrs.push(`${marker}${field}: ${enums.has(type) ? `enum ${type}` : type}${list ? '[]' : ''}`);
    }
    const withFk = attrs.map((a) => { const name = a.replace(/^(PK|UQ) /, '').split(':')[0]; return fks.has(name) && !a.startsWith('PK') ? `FK ${a.replace(/^UQ /, '')}` : a; });
    addEntity(acc, { name: m[1], attributes: withFk, source: 'prisma', evidence: [{ file: path, line: lineAt(text, m.index ?? 0) }] });
  }
}

// ───────────────────────────────────────────── TypeORM
function readTypeorm(path: string, text: string, acc: Acc): void {
  for (const m of text.matchAll(/@Entity\(\s*(?:['"]([\w.]+)['"]|\{[^}]*name:\s*['"](\w+)['"][^}]*\})?\s*\)\s*(?:export\s+)?(?:default\s+)?class\s+(\w+)/g)) {
    const cls = m[3];
    const open = text.indexOf('{', (m.index ?? 0) + m[0].length);
    if (open < 0) continue;
    const body = text.slice(open + 1, closeAt(text, open));
    const attrs: string[] = [];
    for (const f of body.matchAll(/((?:@\w+\([^)]*(?:\([^)]*\))?[^)]*\)\s*)+)(?:public\s+|readonly\s+|private\s+)*(\w+)[!?]?\s*:\s*([\w<>[\]| ]+)/g)) {
      const deco = f[1];
      const name = f[2];
      const type = f[3].trim();
      const rel = /@(ManyToOne|OneToOne|OneToMany|ManyToMany)\(\s*\(\)\s*=>\s*(\w+)/.exec(deco);
      const ev: Evidence = { file: path, line: lineAt(text, open + 1 + (f.index ?? 0)) };
      if (rel) {
        if (rel[1] === 'ManyToOne') { attrs.push(`FK ${name}Id: ref ${rel[2]}`); addRel(acc, { from: cls, to: rel[2], cardinality: 'n-1', label: name.slice(0, 14), evidence: [ev] }); }
        else if (rel[1] === 'OneToOne' && /@JoinColumn/.test(deco)) { attrs.push(`FK ${name}Id: ref ${rel[2]}`); addRel(acc, { from: cls, to: rel[2], cardinality: '1-1', label: name.slice(0, 14), evidence: [ev] }); }
        else if (rel[1] === 'ManyToMany' && /@JoinTable/.test(deco)) addRel(acc, { from: cls, to: rel[2], cardinality: 'n-n', label: name.slice(0, 14), evidence: [ev] });
        continue;
      }
      if (!/@(PrimaryGeneratedColumn|PrimaryColumn|Column|CreateDateColumn|UpdateDateColumn|DeleteDateColumn|VersionColumn)/.test(deco)) continue;
      const marker = /@Primary/.test(deco) ? 'PK ' : /unique:\s*true/.test(deco) ? 'UQ ' : '';
      attrs.push(`${marker}${name}: ${type}`);
    }
    addEntity(acc, { name: cls, attributes: attrs, source: 'typeorm', evidence: [{ file: path, line: lineAt(text, m.index ?? 0) }] });
  }
}

// ───────────────────────────────────────────── Django
function readDjango(path: string, text: string, acc: Acc): void {
  const classes = [...text.matchAll(/^class\s+(\w+)\s*\(([^)]*)\)\s*:/gm)];
  for (const [i, m] of classes.entries()) {
    if (!/models\.Model|\bModel\b|AbstractUser|AbstractBaseUser|TimeStampedModel/.test(m[2])) continue;
    const start = (m.index ?? 0) + m[0].length;
    const end = classes[i + 1]?.index ?? text.length;
    const body = text.slice(start, end);
    if (/^\s+abstract\s*=\s*True/m.test(body)) continue;
    const attrs: string[] = [];
    let hasPk = false;
    for (const f of body.matchAll(/^\s{4}(\w+)\s*=\s*(?:models\.)?(\w+Field|ForeignKey|OneToOneField|ManyToManyField)\(([^\n]*)/gm)) {
      const [, name, kind, args] = f;
      const ev: Evidence = { file: path, line: lineAt(text, start + (f.index ?? 0)) };
      const target = /^\s*['"]?(?:\w+\.)?(\w+)['"]?/.exec(args)?.[1];
      if (kind === 'ForeignKey' || kind === 'OneToOneField') {
        attrs.push(`FK ${name}_id: ref ${target}`);
        if (target && target !== 'self') addRel(acc, { from: m[1], to: target, cardinality: kind === 'ForeignKey' ? 'n-1' : '1-1', label: name.slice(0, 14), evidence: [ev] });
        continue;
      }
      if (kind === 'ManyToManyField') { if (target) addRel(acc, { from: m[1], to: target, cardinality: 'n-n', label: name.slice(0, 14), evidence: [ev] }); continue; }
      const pk = /primary_key\s*=\s*True/.test(args);
      if (pk) hasPk = true;
      attrs.push(`${pk ? 'PK ' : /unique\s*=\s*True/.test(args) ? 'UQ ' : ''}${name}: ${kind.replace(/Field$/, '').toLowerCase() || 'field'}`);
    }
    if (!hasPk) attrs.unshift('PK id: auto');
    addEntity(acc, { name: m[1], attributes: attrs, source: 'django', evidence: [{ file: path, line: lineAt(text, m.index ?? 0) }] });
  }
}

// ───────────────────────────────────────────── SQLAlchemy
function readSqlalchemy(path: string, text: string, acc: Acc): void {
  const classes = [...text.matchAll(/^class\s+(\w+)\s*\(([^)]*)\)\s*:/gm)];
  const tableToClass = new Map<string, string>();
  const found: { cls: string; table?: string; attrs: string[]; fks: { col: string; table: string; ev: Evidence }[]; at: number }[] = [];
  for (const [i, m] of classes.entries()) {
    const start = (m.index ?? 0) + m[0].length;
    const body = text.slice(start, classes[i + 1]?.index ?? text.length);
    if (!/__tablename__|Column\(|mapped_column\(/.test(body)) continue;
    const table = /__tablename__\s*=\s*['"](\w+)['"]/.exec(body)?.[1];
    if (table) tableToClass.set(table, m[1]);
    const attrs: string[] = [];
    const fks: { col: string; table: string; ev: Evidence }[] = [];
    for (const f of body.matchAll(/^\s{4}(\w+)\s*(?::\s*[^=\n]+)?=\s*(?:db\.)?(?:Column|mapped_column)\(([^\n]*)/gm)) {
      const [, name, args] = f;
      const type = /(?:db\.)?(Integer|BigInteger|String|Text|Boolean|DateTime|Date|Float|Numeric|UUID|JSON|JSONB|Enum|LargeBinary|Time|SmallInteger)\b/.exec(args)?.[1]?.toLowerCase() ?? 'value';
      const fk = /ForeignKey\(\s*['"](\w+)\.(\w+)['"]/.exec(args);
      const ev = { file: path, line: lineAt(text, start + (f.index ?? 0)) };
      if (fk) fks.push({ col: name, table: fk[1], ev });
      attrs.push(`${/primary_key\s*=\s*True/.test(args) ? 'PK ' : fk ? 'FK ' : /unique\s*=\s*True/.test(args) ? 'UQ ' : ''}${name}: ${type}`);
    }
    found.push({ cls: m[1], table, attrs, fks, at: m.index ?? 0 });
  }
  for (const f of found) {
    addEntity(acc, { name: f.cls, attributes: f.attrs, source: 'sqlalchemy', evidence: [{ file: path, line: lineAt(text, f.at) }] });
    for (const fk of f.fks) addRel(acc, { from: f.cls, to: tableToClass.get(fk.table) ?? fk.table, cardinality: 'n-1', label: fk.col.replace(/_id$/, '').slice(0, 14), evidence: [fk.ev] });
  }
}

// ───────────────────────────────────────────── SQL
function readSql(path: string, text: string, acc: Acc): void {
  const { tables } = parseSql(text);
  for (const t of tables) {
    const ev: Evidence = { file: path, line: lineOf(text, new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?[\`"\\[]?(?:\\w+\\.)?${t.name}\\b`, 'i')) };
    const attrs = t.columns.map((c) => `${c.pk && c.fk ? 'PFK ' : c.pk ? 'PK ' : c.fk ? 'FK ' : c.unique ? 'UQ ' : c.notNull ? 'NN ' : ''}${c.name}: ${c.type.toLowerCase()}`);
    addEntity(acc, { name: t.name, attributes: attrs, source: 'sql', evidence: [ev] });
    for (const c of t.columns) if (c.fk) addRel(acc, { from: t.name, to: c.fk.table, cardinality: c.unique || c.pk ? '1-1' : 'n-1', label: c.name.replace(/_id$/i, '').slice(0, 14), evidence: [ev] });
  }
}

export function analyzeData(files: RepoFiles, model: RepoModel): void {
  const acc: Acc = { entities: new Map(), relations: [] };
  const sqlFiles: string[] = [];
  for (const p of files.paths) {
    const text = files.read(p);
    if (!text) continue;
    const ext = extOf(p);
    if (ext === 'prisma') readPrisma(p, text, acc);
    else if ((ext === 'ts' || ext === 'js') && /@Entity\(/.test(text) && /typeorm/.test(text)) readTypeorm(p, text, acc);
    else if (ext === 'py' && /from django\.db import models|models\.Model/.test(text)) readDjango(p, text, acc);
    else if (ext === 'py' && /sqlalchemy/.test(text)) readSqlalchemy(p, text, acc);
    else if (ext === 'sql' && /CREATE\s+TABLE/i.test(text)) sqlFiles.push(p);
  }
  // migrations in order (001_x.sql before 002_y.sql), after any ORM
  for (const p of sqlFiles.sort()) readSql(p, files.read(p) ?? '', acc);
  const known = new Set([...acc.entities.keys()]);
  model.data.entities.push(...acc.entities.values());
  // relations name entities as written; keep those whose ends exist, spelled as the entity is
  const nameOf = (s: string): string | undefined => {
    const k = key(s);
    if (known.has(k)) return acc.entities.get(k)!.name;
    // `users` table vs `User` model
    for (const cand of [k.replace(/s$/, ''), `${k}s`, k.replace(/ies$/, 'y')]) if (known.has(cand)) return acc.entities.get(cand)!.name;
    return undefined;
  };
  for (const r of acc.relations) {
    const from = nameOf(r.from);
    const to = nameOf(r.to);
    if (from && to) model.data.relations.push({ ...r, from, to });
  }
}
