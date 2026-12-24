/**
 * The store-only .zip writer that bundles multi-page SVG / PNG / HTML exports
 * into one download (a burst of one download per page lost all but the first
 * 18-19 files of a 21- or 91-page export). Checked by parsing the archive back
 * with an independent reader and node's own CRC-32, and by `unzip -t` when the
 * machine has it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { crc32, uniqueZipNames, zipParts } from '../src/io/zip.ts';

const concat = (parts) => Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength)));

/** A minimal reader: walks the central directory, returns name → bytes. */
function readZip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'end of central directory record');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'central header signature');
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    assert.equal(buf.readUInt32LE(local), 0x04034b50, 'local header signature');
    const lName = buf.readUInt16LE(local + 26), lExtra = buf.readUInt16LE(local + 28);
    const data = buf.subarray(local + 30 + lName + lExtra, local + 30 + lName + lExtra + size);
    assert.equal(zlib.crc32(data), crc, `crc of ${name}`);
    out.set(name, data);
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

test('crc32 matches the reference implementation', () => {
  for (const s of ['', 'a', 'The quick brown fox jumps over the lazy dog', '— ⚠ ünïcode']) {
    const b = new TextEncoder().encode(s);
    assert.equal(crc32(b), zlib.crc32(Buffer.from(b)), JSON.stringify(s));
  }
  const big = new Uint8Array(1 << 20).map((_, i) => (i * 31) & 0xff);
  assert.equal(crc32(big), zlib.crc32(Buffer.from(big)));
});

test('a 91-page export round-trips through one archive, byte for byte', () => {
  const entries = Array.from({ length: 91 }, (_, i) => ({
    name: `deck-page-${i + 1}.svg`,
    data: i % 2 ? `<svg data-page="${i + 1}">— ${'x'.repeat(i * 100)}</svg>` : new Uint8Array(5000 + i).map((_, j) => (j + i) & 0xff),
  }));
  const files = readZip(concat(zipParts(entries, new Date(2026, 0, 2, 3, 4, 6))));
  assert.equal(files.size, 91);
  for (const e of entries) {
    const want = typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : Buffer.from(e.data);
    assert.ok(files.get(e.name)?.equals(want), e.name);
  }
});

test('names are made safe and distinct, so nothing overwrites anything on unpack', () => {
  assert.deepEqual(
    uniqueZipNames(['a.svg', 'a.svg', 'A.svg', '../../etc/passwd', '/abs/x.png', 'dir\\y.png', '']),
    ['a.svg', 'a-2.svg', 'A-3.svg', 'etc/passwd', 'abs/x.png', 'dir/y.png', 'file'],
  );
});

test('the archive opens with the system unzip, when there is one', (t) => {
  let has = true;
  try { execFileSync('unzip', ['-v'], { stdio: 'ignore' }); } catch { has = false; }
  if (!has) { t.skip('no unzip on this machine'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zipw-'));
  const file = path.join(dir, 'out.zip');
  fs.writeFileSync(file, concat(zipParts([{ name: 'one.txt', data: 'hello' }, { name: 'sub/two.txt', data: 'world' }])));
  const log = execFileSync('unzip', ['-t', file], { encoding: 'utf8' });
  assert.match(log, /No errors detected/);
  fs.rmSync(dir, { recursive: true, force: true });
});
