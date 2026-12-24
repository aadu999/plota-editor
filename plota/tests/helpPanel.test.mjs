/**
 * The Help panel's shortcut reference must be *generated* from
 * `src/ui/shortcuts.ts`, not transcribed. These tests fail the moment someone
 * hand-writes a row, drops one, or renames a combo in only one of the two
 * places.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { ALL_SHORTCUTS, displayCombo } from '../src/ui/shortcuts.ts';
import {
  FIRST_FIVE_MINUTES, HELP_TASKS, SHORTCUT_GROUP_OF, WHATS_NEW,
  filterShortcuts, filterTasks, shortcutGroups, shortcutRows,
} from '../src/ui/helpFeature.ts';

test('every shortcut in ALL_SHORTCUTS becomes exactly one help row, in order', () => {
  const rows = shortcutRows(false);
  assert.equal(rows.length, ALL_SHORTCUTS.length);
  assert.deepEqual(rows.map((r) => r.id), ALL_SHORTCUTS.map((s) => s.id));
  assert.deepEqual(rows.map((r) => r.label), ALL_SHORTCUTS.map((s) => s.label));
});

test('the printed keys come from displayCombo, on both platforms', () => {
  for (const mac of [false, true]) {
    const rows = shortcutRows(mac);
    for (const [i, spec] of ALL_SHORTCUTS.entries()) {
      assert.equal(rows[i].combo, spec.combo, `${spec.id}: raw combo`);
      assert.equal(rows[i].keys, displayCombo(spec.combo, mac), `${spec.id}: printed combo (mac=${mac})`);
    }
  }
});

test('every row lands in a named group, and the groups cover every row', () => {
  const rows = shortcutRows(false);
  for (const r of rows) {
    assert.equal(r.group, SHORTCUT_GROUP_OF[r.boundIn], `${r.id}: group for owner ${r.boundIn}`);
    assert.ok(r.group && r.group !== 'Other', `${r.id}: owner ${r.boundIn} has no group`);
  }
  const grouped = shortcutGroups(rows).flatMap((g) => g.rows);
  assert.equal(grouped.length, rows.length);
  assert.deepEqual(new Set(grouped.map((r) => r.id)), new Set(rows.map((r) => r.id)));
});

test('the panel does not carry a second, hand-written key table', () => {
  const panel = fs.readFileSync(new URL('../src/ui/HelpPanel.tsx', import.meta.url), 'utf8');
  // the component may reference the generators, but must not spell combos out
  const literals = panel.match(/['"`](?:mod|Ctrl|⌘)\s*\+\s*\w/g) ?? [];
  assert.deepEqual(literals, [], `hand-written combos in HelpPanel.tsx: ${literals.join(', ')}`);
  assert.ok(/shortcutRows\(/.test(panel), 'HelpPanel must render shortcutRows()');
});

test('search filters the shortcut list', () => {
  const rows = shortcutRows(false);
  assert.equal(filterShortcuts('', rows).length, rows.length);

  const undo = filterShortcuts('undo', rows);
  assert.ok(undo.length >= 1);
  assert.ok(undo.every((r) => /undo/i.test(r.label) || /undo/i.test(r.id)));

  const byId = filterShortcuts('smartRoute', rows);
  assert.deepEqual(byId.map((r) => r.id), ['smartRoute']);

  assert.deepEqual(filterShortcuts('zzzz-nothing', rows), []);
});

test('every "how do I…" entry is actionable and searchable', () => {
  assert.ok(HELP_TASKS.length >= 12);
  const ids = HELP_TASKS.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate task ids');
  for (const t of HELP_TASKS) {
    assert.ok(t.title.trim().length > 0, `${t.id}: empty title`);
    assert.ok(t.hint.trim().length > 0, `${t.id}: every entry needs a one-line hint`);
    assert.ok(t.command || t.act, `${t.id}: neither a command id nor an action`);
  }
  const found = filterTasks('erd');
  assert.ok(found.length >= 1 && found.every((t) => /erd/i.test(t.title + t.hint)));
});

test('every task that names a command names one the app really registers', () => {
  // the registry is populated at runtime, so check against the source instead
  const roots = ['src/ui', 'src/view', 'src/data', 'src/ai', 'src/stencils', 'src/style'];
  const src = roots
    .flatMap((d) => fs.readdirSync(new URL(`../${d}`, import.meta.url)).map((f) => `${d}/${f}`))
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'))
    .join('\n');
  for (const t of HELP_TASKS) {
    if (!t.command) continue;
    assert.ok(src.includes(`id: '${t.command}'`), `${t.id}: no command registered with id ${t.command}`);
  }
});

test('the walkthrough and the release notes are non-empty', () => {
  assert.equal(FIRST_FIVE_MINUTES.length, 5);
  for (const s of FIRST_FIVE_MINUTES) assert.ok(s.title && s.body.length > 40);
  assert.ok(WHATS_NEW.length >= 3);
  for (const n of WHATS_NEW) assert.ok(n.points.length > 0);
});

test('every user-guide link in the Help panel is a page the docs site publishes', async () => {
  const { SLUG_OF } = await import('../docs-site/build.mjs');
  const slugs = new Set(SLUG_OF.values());
  const panel = fs.readFileSync(new URL('../src/ui/HelpPanel.tsx', import.meta.url), 'utf8');
  const linked = [...panel.matchAll(/https:\/\/docs\.plota\.live\/([a-z0-9-]+)\//g)].map((m) => m[1]);
  assert.ok(linked.length >= 4, 'the panel links the guide chapters for decks, charts and agents');
  for (const slug of linked) assert.ok(slugs.has(slug), `HelpPanel links docs.plota.live/${slug}/, which is not a page`);
});
