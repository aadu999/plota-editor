/**
 * "the app should auto save and ask the user when they are exiting or quitting".
 *
 * Autosave already existed — and reached almost nobody. `workspace/store.ts`
 * arms it only when the user has picked a folder (with permission granted and
 * a filename chosen) or opened a file handle, AND switched the setting on.
 * Someone who opened the app, drew for an hour and closed the tab had no
 * autosave of any kind, and nothing asked them anything on the way out: there
 * was no `beforeunload` handler anywhere in `src/`.
 *
 * `io/recovery.ts` is the other half: one slot, always on, browser storage, no
 * permission and no picker. This pins the rules that decide when it writes,
 * when it is offered back, and when closing is interrupted — the three places
 * where getting it wrong either loses work or nags.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_RECOVERY_CHARS, RECOVERY_KEY, RECOVERY_MAX_AGE_MS,
  clearRecovery, describeRecovery, parseRecovery, readRecovery,
  recoveryWorthOffering, shouldBlockExit, writeRecovery,
} from '../src/io/recovery.ts';

/** A Storage stand-in that records what happened to it. */
function fakeStorage({ throwOnWrite = false } = {}) {
  const map = new Map();
  return {
    writes: 0,
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) {
      this.writes++;
      if (throwOnWrite) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
      map.set(k, v);
    },
    removeItem(k) { map.delete(k); },
    get length() { return map.size; },
    key() { return null; },
    clear() { map.clear(); },
  };
}

const file = (over = {}) => ({
  id: 'doc1', version: 2, title: 'Serverless ingest',
  pages: [{ id: 'p1', name: 'Page 1', doc: { id: 'p1', title: 'Page 1', nodes: {}, edges: {}, order: [] } }],
  ...over,
});

// ───────────────────────────────────────────── writing
test('a snapshot round-trips through storage', () => {
  const s = fakeStorage();
  assert.equal(writeRecovery(file(), s, 1000), 'written');
  const back = readRecovery(s);
  assert.equal(back.id, 'doc1');
  assert.equal(back.title, 'Serverless ingest');
  assert.equal(back.at, 1000);
  assert.equal(back.pages, 1);
  assert.equal(back.file.version, 2);
});

test('there is exactly one slot — a snapshot replaces the last', () => {
  const s = fakeStorage();
  writeRecovery(file({ title: 'First' }), s, 1000);
  writeRecovery(file({ title: 'Second' }), s, 2000);
  assert.equal(readRecovery(s).title, 'Second');
  assert.equal(s.length, 1, 'a history of crash snapshots is a file manager, not a safety net');
});

test('a document too big for the slot is refused before the write, not after', () => {
  const s = fakeStorage();
  const huge = file({ title: 'x'.repeat(MAX_RECOVERY_CHARS + 10) });
  assert.equal(writeRecovery(huge, s, 1000), 'too-big');
  assert.equal(s.writes, 0, 'setItem can evict and then throw — the size is checked first');
  assert.equal(readRecovery(s), null);
});

test('storage that throws or is absent is reported, never propagated', () => {
  assert.equal(writeRecovery(file(), fakeStorage({ throwOnWrite: true }), 1000), 'unavailable',
    'private mode and disabled storage must not take the editor down with them');
  assert.equal(writeRecovery(file(), undefined, 1000), 'unavailable');
  assert.equal(readRecovery(undefined), null);
  clearRecovery(undefined);
});

test('corrupt or foreign storage contents read as "no snapshot"', () => {
  assert.equal(parseRecovery(null), null);
  assert.equal(parseRecovery(''), null);
  assert.equal(parseRecovery('not json'), null);
  assert.equal(parseRecovery('{}'), null);
  assert.equal(parseRecovery(JSON.stringify({ id: 'x', at: 1, file: { version: 1 } })), null,
    'a file from an older schema is not restored blindly');
  assert.equal(parseRecovery(JSON.stringify({ id: 'x', at: 1, file: { ...file(), pages: [] } })), null,
    'a file with no pages would open as an empty editor, which looks like data loss');
});

test('clearing actually clears', () => {
  const s = fakeStorage();
  writeRecovery(file(), s, 1000);
  clearRecovery(s);
  assert.equal(readRecovery(s), null);
  assert.equal(s.getItem(RECOVERY_KEY), null);
});

// ───────────────────────────────────────────── offering it back
const snap = (over = {}) => ({ id: 'doc1', title: 'T', at: 1000, pages: 1, file: file(), ...over });

test('a snapshot of the document already open is not offered', () => {
  assert.equal(recoveryWorthOffering(snap({ id: 'doc1' }), 'doc1', 2000), false,
    'restoring what is already open achieves nothing and reads as a bug');
  assert.equal(recoveryWorthOffering(snap({ id: 'doc1' }), 'other', 2000), true);
});

test('nothing to offer is not an offer', () => {
  assert.equal(recoveryWorthOffering(null, 'doc9', 2000), false);
});

test('a stale snapshot is dropped rather than offered', () => {
  const now = 10_000_000_000;
  assert.equal(recoveryWorthOffering(snap({ at: now - RECOVERY_MAX_AGE_MS + 1000 }), 'other', now), true);
  assert.equal(recoveryWorthOffering(snap({ at: now - RECOVERY_MAX_AGE_MS - 1000 }), 'other', now), false,
    'a forgotten session is noise, and restoring it risks overwriting newer work');
});

test('a snapshot dated in the future is not trusted', () => {
  // a clock change or a shared browser; "newer than yours" is the only claim
  // this feature makes, and here it cannot make it
  assert.equal(recoveryWorthOffering(snap({ at: 5000 }), 'other', 4000), false);
});

test('the prompt describes the snapshot in words a person can judge', () => {
  const now = 1_000_000_000;
  assert.equal(describeRecovery(snap({ at: now - 30_000, pages: 1 }), now), '1 page · less than a minute ago');
  assert.equal(describeRecovery(snap({ at: now - 4 * 60_000, pages: 3 }), now), '3 pages · 4 minutes ago');
  assert.equal(describeRecovery(snap({ at: now - 2 * 3_600_000, pages: 2 }), now), '2 pages · 2 hours ago');
  assert.equal(describeRecovery(snap({ at: now - 3 * 86_400_000, pages: 2 }), now), '2 pages · 3 days ago');
});

// ───────────────────────────────────────────── the exit prompt
test('closing is interrupted only when there are unsaved changes to lose', () => {
  assert.equal(shouldBlockExit(true, true), true);
  assert.equal(shouldBlockExit(false, true), false, 'saved work must never produce a prompt');
  assert.equal(shouldBlockExit(true, false), false,
    'an empty canvas marked dirty by a setting toggle is not work — prompting there trains people to click through');
  assert.equal(shouldBlockExit(false, false), false);
});
