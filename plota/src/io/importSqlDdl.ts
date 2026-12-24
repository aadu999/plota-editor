/**
 * SQL DDL (`CREATE TABLE`) -> ERD importer, inspired by ArkDraw's `sql.ts`.
 *
 * Parses `CREATE TABLE [schema.]name ( ... )` blocks with column definitions,
 * `PRIMARY KEY`, `UNIQUE`, `NOT NULL`, inline `REFERENCES`, and table-level
 * `FOREIGN KEY (...) REFERENCES target(...)` constraints, producing native
 * `erdEntity` nodes sized via `erdEntitySize` and crow's-foot `one-to-many` edges.
 */
import type { DEdge, DNode, ID } from '../engine/types.ts';
import {
  erdEntitySize, erdEntityStyle, formatAttribute, type ErdAttribute,
} from '../stencils/erd.ts';
import { cardinalityById, cardinalityPatch } from '../stencils/erdRelations.ts';
import type { ImportedDiagram } from './importedDiagram.ts';
import { emptyDiagram, fitDiagram } from './importedDiagram.ts';

interface ParsedTable {
  name: string;
  attrs: ErdAttribute[];
  fks: Array<{ fromCol: string; toTable: string; toCol?: string }>;
}

const SQL_CREATE_RE = /CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"\[]?[\w]+[`"\]]?\.)?[`"\[]?([\w]+)[`"\]]?\s*\(/gi;

export function looksLikeSqlDdl(text: string): boolean {
  return /\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\b/i.test(text);
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ');
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      if (ch === quote && body[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function findMatchingParen(s: string, openIdx: number): number {
  let depth = 1;
  let quote: string | null = null;
  for (let i = openIdx + 1; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote && s[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const unquoteIdent = (raw: string) => raw.trim().replace(/^[`"\[]|[`"\]]$/g, '');

export function parseSqlDdl(rawSql: string): ParsedTable[] {
  const sql = stripSqlComments(rawSql);
  const tables: ParsedTable[] = [];
  SQL_CREATE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SQL_CREATE_RE.exec(sql)) !== null) {
    const tableName = unquoteIdent(m[1]);
    const openIdx = sql.indexOf('(', m.index + m[0].length - 1);
    const closeIdx = openIdx >= 0 ? findMatchingParen(sql, openIdx) : -1;
    if (closeIdx < 0) continue;
    const body = sql.slice(openIdx + 1, closeIdx);
    const items = splitTopLevelCommas(body);

    const attrs: ErdAttribute[] = [];
    const pks = new Set<string>();
    const uks = new Set<string>();
    const fkCols = new Set<string>();
    const fks: ParsedTable['fks'] = [];

    for (const item of items) {
      if (!item) continue;
      // Table-level PRIMARY KEY (col1, col2)
      const pkMatch = /^(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*\(([^)]+)\)/i.exec(item);
      if (pkMatch) {
        for (const c of pkMatch[1].split(',')) pks.add(unquoteIdent(c).toLowerCase());
        continue;
      }
      // Table-level UNIQUE (col1, ...)
      const ukMatch = /^(?:CONSTRAINT\s+\S+\s+)?UNIQUE\s*(?:KEY|INDEX)?\s*(?:\S+\s*)?\(([^)]+)\)/i.exec(item);
      if (ukMatch) {
        for (const c of ukMatch[1].split(',')) uks.add(unquoteIdent(c).toLowerCase());
        continue;
      }
      // Table-level FOREIGN KEY (col) REFERENCES target(col)
      const fkMatch = /^(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+(?:[`"\[]?\w+[`"\]]?\.)?([`"\[]?\w+[`"\]]?)\s*(?:\(([^)]+)\))?/i.exec(item);
      if (fkMatch) {
        const fromCol = unquoteIdent(fkMatch[1].split(',')[0]);
        const toTable = unquoteIdent(fkMatch[2]);
        const toCol = fkMatch[3] ? unquoteIdent(fkMatch[3].split(',')[0]) : undefined;
        fkCols.add(fromCol.toLowerCase());
        fks.push({ fromCol, toTable, toCol });
        continue;
      }
      // Skip standalone INDEX / CHECK / KEY constraints
      if (/^(?:CONSTRAINT|INDEX|KEY|FULLTEXT|SPATIAL|CHECK)\b/i.test(item)) continue;

      // Column definition: colName type(...) [constraints...]
      const colMatch = /^([`"\[]?\w+[`"\]]?)\s+([a-zA-Z0-9_]+(?:\s*\([^)]*\))?(?:\s+unsigned|\s+varying)?)(.*)$/i.exec(item);
      if (!colMatch) continue;
      const colName = unquoteIdent(colMatch[1]);
      const colType = colMatch[2].replace(/\s+/g, '').toLowerCase();
      const rest = colMatch[3] ?? '';
      const isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
      const isUk = /\bUNIQUE\b/i.test(rest);
      const refMatch = /\bREFERENCES\s+(?:[`"\[]?\w+[`"\]]?\.)?([`"\[]?\w+[`"\]]?)\s*(?:\(([^)]+)\))?/i.exec(rest);
      if (refMatch) {
        fkCols.add(colName.toLowerCase());
        fks.push({
          fromCol: colName,
          toTable: unquoteIdent(refMatch[1]),
          toCol: refMatch[2] ? unquoteIdent(refMatch[2]) : undefined,
        });
      }
      if (isPk) pks.add(colName.toLowerCase());
      if (isUk) uks.add(colName.toLowerCase());

      attrs.push({
        marker: isPk ? 'PK' : refMatch ? 'FK' : isUk ? 'UQ' : null,
        name: colName,
        type: colType,
        raw: item,
      });
    }

    for (const a of attrs) {
      const k = a.name.toLowerCase();
      if (pks.has(k)) a.marker = 'PK';
      else if (fkCols.has(k)) a.marker = 'FK';
      else if (uks.has(k)) a.marker = 'UQ';
    }
    tables.push({ name: tableName, attrs, fks });
  }
  return tables;
}

export function sqlDdlToDiagram(sql: string): { ok: true; diagram: ImportedDiagram; warnings: string[] } | { ok: false; error: string } {
  const tables = parseSqlDdl(sql);
  if (!tables.length) {
    return { ok: false, error: 'No CREATE TABLE statements found in SQL DDL.' };
  }
  const d = emptyDiagram();
  const warnings: string[] = [];
  const tableId = new Map<string, ID>();
  const cols = Math.max(1, Math.ceil(Math.sqrt(tables.length)));
  const gapX = 64;
  const gapY = 56;
  let col = 0;
  let rowY = 40;
  let rowMaxH = 0;
  let curX = 40;

  for (let i = 0; i < tables.length; i++) {
    const t = tables[i];
    const lines = t.attrs.map((a) => formatAttribute(a)).join('\n');
    const style = erdEntityStyle(undefined);
    const [w, h] = erdEntitySize({ text: t.name, body: lines, style });
    const id = `erd_${i + 1}`;
    tableId.set(t.name.toLowerCase(), id);

    const node: DNode = {
      id,
      kind: 'erdEntity',
      x: curX,
      y: rowY,
      w,
      h,
      text: t.name,
      body: lines,
      style,
    };
    d.nodes[id] = node;
    rowMaxH = Math.max(rowMaxH, h);
    col++;
    if (col >= cols) {
      col = 0;
      curX = 40;
      rowY += rowMaxH + gapY;
      rowMaxH = 0;
    } else {
      curX += w + gapX;
    }
  }

  let edgeIdx = 1;
  for (const t of tables) {
    const fromId = tableId.get(t.name.toLowerCase());
    if (!fromId) continue;
    for (const fk of t.fks) {
      const toId = tableId.get(fk.toTable.toLowerCase());
      if (!toId) {
        warnings.push(`Foreign key ${t.name}.${fk.fromCol} references unknown table "${fk.toTable}"`);
        continue;
      }
      const eid = `fk_${edgeIdx++}`;
      const oneToMany = cardinalityById('1-n');
      const edge: DEdge = {
        id: eid,
        from: { node: toId },
        to: { node: fromId },
        routing: 'orthogonal',
        label: fk.fromCol,
        ...(oneToMany ? { style: cardinalityPatch(undefined, oneToMany) } : {}),
      };
      d.edges[eid] = edge;
    }
  }

  return { ok: true, diagram: fitDiagram(d), warnings };
}
