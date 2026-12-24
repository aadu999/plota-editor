/**
 * CSV / delimited text. Pure, dependency-free, and deliberately forgiving:
 * quoted fields (including embedded commas, quotes and newlines), CRLF, a BOM,
 * and ragged rows all round-trip.
 */
export interface CsvTable {
  header: string[];
  rows: string[][];
  /** rows keyed by header name — what the importer actually consumes */
  records: Array<Record<string, string>>;
  delimiter: string;
}

/** Guess between comma, semicolon and tab by counting them outside quotes. */
export function sniffDelimiter(text: string): string {
  const head = text.split(/\r?\n/).slice(0, 5).join('\n');
  let best = ',', bestN = -1;
  for (const d of [',', ';', '\t', '|']) {
    let n = 0, q = false;
    for (let i = 0; i < head.length; i++) {
      const c = head[i];
      if (c === '"') q = !q;
      else if (!q && c === d) n++;
    }
    if (n > bestN) { bestN = n; best = d; }
  }
  return bestN > 0 ? best : ',';
}

/** Split raw CSV text into a matrix of strings. */
export function parseCsvRows(text: string, delimiter?: string): string[][] {
  const src = String(text ?? '').replace(/^﻿/, '');
  const d = delimiter ?? sniffDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let any = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') { quoted = true; any = true; continue; }
    if (c === d) { row.push(field); field = ''; any = true; continue; }
    if (c === '\r') continue;
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; any = false; continue; }
    field += c;
    any = true;
  }
  if (any || field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r[0] ?? '').trim() !== '');
}

/** Parse with a header row. */
export function parseCsv(text: string, opts: { delimiter?: string; header?: boolean } = {}): CsvTable {
  const delimiter = opts.delimiter ?? sniffDelimiter(String(text ?? ''));
  const matrix = parseCsvRows(text, delimiter);
  const useHeader = opts.header !== false;
  const rawHeader = useHeader ? (matrix[0] ?? []) : (matrix[0] ?? []).map((_, i) => `column ${i + 1}`);
  const header = dedupe(rawHeader.map((h, i) => (h.trim() || `column ${i + 1}`)));
  const rows = (useHeader ? matrix.slice(1) : matrix).map((r) => r.map((c) => c.trim()));
  const records = rows.map((r) => {
    const o: Record<string, string> = {};
    header.forEach((h, i) => { o[h] = r[i] ?? ''; });
    return o;
  });
  return { header, rows, records, delimiter };
}

const dedupe = (names: string[]): string[] => {
  const seen = new Map<string, number>();
  return names.map((n) => {
    const k = n.toLowerCase();
    const c = seen.get(k) ?? 0;
    seen.set(k, c + 1);
    return c ? `${n} (${c + 1})` : n;
  });
};

const needsQuote = (s: string, d: string): boolean =>
  s.includes(d) || s.includes('"') || s.includes('\n') || s.includes('\r') || /^\s|\s$/.test(s);

export function toCsvRow(cells: Array<string | number | boolean | undefined>, d = ','): string {
  return cells.map((c) => {
    const s = c === undefined || c === null ? '' : String(c);
    return needsQuote(s, d) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(d);
}

export function toCsv(rows: Array<Array<string | number | boolean | undefined>>, d = ','): string {
  return rows.map((r) => toCsvRow(r, d)).join('\r\n');
}

/** JSON payloads the importer accepts: an array of objects, or `{ rows|records|data: [...] }`. */
export function recordsFromJson(text: string): { ok: true; records: Array<Record<string, string>>; header: string[] } | { ok: false; error: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(String(text ?? '')); }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : 'invalid JSON' }; }
  const arr = Array.isArray(parsed) ? parsed
    : Array.isArray((parsed as Record<string, unknown>)?.rows) ? (parsed as { rows: unknown[] }).rows
    : Array.isArray((parsed as Record<string, unknown>)?.records) ? (parsed as { records: unknown[] }).records
    : Array.isArray((parsed as Record<string, unknown>)?.data) ? (parsed as { data: unknown[] }).data
    : null;
  if (!arr) return { ok: false, error: 'expected an array of objects, or { rows: [...] }' };
  const header: string[] = [];
  const records = arr.map((row) => {
    const o: Record<string, string> = {};
    if (row && typeof row === 'object' && !Array.isArray(row)) {
      for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
        if (!header.includes(k)) header.push(k);
        o[k] = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      }
    } else {
      if (!header.includes('value')) header.push('value');
      o.value = String(row ?? '');
    }
    return o;
  });
  records.forEach((r) => header.forEach((h) => { if (!(h in r)) r[h] = ''; }));
  return { ok: true, records, header };
}
