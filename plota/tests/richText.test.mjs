import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseRich, plainText, hasMarkup, serializeRuns, escapeRich,
  toggleMarkup, insertLink, wrapRuns, measureRuns, applyTextCase,
} from '../src/style/richText.ts';

const marks = (r) => {
  const { text, ...rest } = r;
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== false));
};

test('plain text parses to a single run and round-trips unchanged', () => {
  const s = 'Provisioning gateway (phase 3)';
  const runs = parseRich(s);
  assert.equal(runs.length, 1);
  assert.deepEqual(marks(runs[0]), {});
  assert.equal(runs[0].text, s);
  assert.equal(plainText(s), s);
  assert.equal(serializeRuns(runs), s);
  assert.equal(hasMarkup(s), false);
});

test('empty and undefined input', () => {
  assert.deepEqual(parseRich(''), []);
  assert.deepEqual(parseRich(undefined), []);
  assert.equal(plainText(undefined), '');
  assert.equal(hasMarkup(''), false);
});

test('bold, italic, underline, strike and code', () => {
  assert.deepEqual(parseRich('**b**').map(marks), [{ bold: true }]);
  assert.deepEqual(parseRich('*i*').map(marks), [{ italic: true }]);
  assert.deepEqual(parseRich('_u_').map(marks), [{ underline: true }]);
  assert.deepEqual(parseRich('~~s~~').map(marks), [{ strike: true }]);
  assert.deepEqual(parseRich('`c`').map(marks), [{ code: true }]);
  assert.equal(plainText('**b** *i* _u_ ~~s~~ `c`'), 'b i u s c');
});

test('mixed line keeps the plain segments plain', () => {
  const runs = parseRich('Boot **secure** chain');
  assert.deepEqual(runs.map((r) => r.text), ['Boot ', 'secure', ' chain']);
  assert.deepEqual(runs.map((r) => !!r.bold), [false, true, false]);
});

test('nesting composes marks', () => {
  const runs = parseRich('**bold and *both* again**');
  assert.equal(plainText('**bold and *both* again**'), 'bold and both again');
  const inner = runs.find((r) => r.text === 'both');
  assert.ok(inner.bold && inner.italic);
  const deep = parseRich('~~**_all three_**~~')[0];
  assert.ok(deep.bold && deep.underline && deep.strike);
});

test('code spans are literal', () => {
  const runs = parseRich('`**not bold**`');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].text, '**not bold**');
  assert.ok(runs[0].code);
});

test('backslash escapes the marker', () => {
  assert.equal(plainText('\\*literal\\*'), '*literal*');
  assert.deepEqual(parseRich('\\*literal\\*').map(marks), [{}]);
  assert.equal(plainText('100\\% \\[x\\]'), '100% [x]');
});

test('unmatched markers stay literal', () => {
  assert.equal(plainText('2 * 3 * 4 = 24'), '2 * 3 * 4 = 24');
  assert.equal(plainText('unclosed **bold'), 'unclosed **bold');
  assert.equal(plainText('a ` b'), 'a ` b');
});

test('underscores inside words are not underline markers', () => {
  const s = 'device_id_field';
  assert.equal(plainText(s), s);
  assert.equal(parseRich(s).length, 1);
  assert.ok(!parseRich(s)[0].underline);
  assert.ok(parseRich('an _under_ score')[1].underline);
});

test('links carry href and may contain emphasis', () => {
  const runs = parseRich('see [the **spec**](https://example.com/a_b) now');
  assert.deepEqual(runs.map((r) => r.text), ['see ', 'the ', 'spec', ' now']);
  assert.equal(runs[1].href, 'https://example.com/a_b');
  assert.equal(runs[2].href, 'https://example.com/a_b');
  assert.ok(runs[2].bold);
  assert.equal(runs[0].href, undefined);
  assert.equal(runs[3].href, undefined);
});

test('malformed links are literal', () => {
  assert.equal(plainText('[label](  )'), '[label](  )');
  assert.equal(plainText('[label] (url)'), '[label] (url)');
  assert.equal(plainText('[unclosed](http://x'), '[unclosed](http://x');
});

test('serializeRuns round-trips a parsed document', () => {
  for (const s of [
    'plain words only',
    '**b** and *i* and ~~s~~',
    'a [link](https://example.com) here',
    '`code` stays',
  ]) assert.equal(serializeRuns(parseRich(s)), s, s);
  assert.equal(escapeRich('a*b'), 'a\\*b');
  assert.equal(plainText(escapeRich('**x**')), '**x**');
});

test('hasMarkup only fires on real markup', () => {
  assert.equal(hasMarkup('nothing here'), false);
  assert.equal(hasMarkup('a * b'), false);
  assert.equal(hasMarkup('**yes**'), true);
  assert.equal(hasMarkup('[a](b)'), true);
  assert.equal(hasMarkup('esc \\* here'), true);
});

test('measure and wrap runs', () => {
  const runs = parseRich('alpha beta gamma delta');
  const w = measureRuns(runs, 10, false);
  assert.ok(w > 100 && w < 140, String(w));
  const lines = wrapRuns(runs, 60, 10, false);
  assert.ok(lines.length >= 2);
  assert.equal(lines.map((l) => l.map((r) => r.text).join('')).join(' ').replace(/\s+/g, ' ').trim(),
    'alpha beta gamma delta');
  // a single word never disappears
  assert.equal(wrapRuns(parseRich('supercalifragilistic'), 5, 10, false).length, 1);
  assert.deepEqual(wrapRuns([], 100, 10, false), []);
});

test('wrapping keeps formatting on each fragment', () => {
  const lines = wrapRuns(parseRich('**one two** three'), 40, 10, false);
  const flat = lines.flat();
  assert.ok(flat.filter((r) => r.bold).length >= 1);
  assert.equal(flat.map((r) => r.text).join('').replace(/\s+/g, ' ').trim(), 'one two three');
});

test('text case transforms rendered runs only', () => {
  const runs = parseRich('secure **boot**');
  assert.equal(applyTextCase(runs, 'upper').map((r) => r.text).join(''), 'SECURE BOOT');
  assert.equal(applyTextCase(runs, 'title').map((r) => r.text).join(''), 'Secure Boot');
  assert.equal(applyTextCase(runs, 'none'), runs);
});

test('toggleMarkup wraps and unwraps a selection', () => {
  let r = toggleMarkup('hello world', 6, 11, '**');
  assert.equal(r.text, 'hello **world**');
  assert.equal(r.text.slice(r.start, r.end), 'world');
  r = toggleMarkup('hello **world**', 8, 13, '**');
  assert.equal(r.text, 'hello world');
  r = toggleMarkup('abc', 3, 3, '*');
  assert.equal(r.text, 'abc*text*');
});

test('insertLink wraps the selection and selects the url', () => {
  const r = insertLink('read spec', 5, 9, 'https://x.dev');
  assert.equal(r.text, 'read [spec](https://x.dev)');
  assert.equal(r.text.slice(r.start, r.end), 'https://x.dev');
});
