/**
 * Reading a source file as text, for the tests that pin structure rather than
 * behaviour.
 *
 * JSX cannot be mounted under `node --test`, so a handful of suites assert on
 * the *text* of a `.tsx` file instead: that the toolbar really renders the
 * button it defines, that a dropdown dismisses in the capture phase, that the
 * context menu and the toolbar reach the same action id. That is a deliberate
 * pattern here and it earns its keep — it caught a component that existed,
 * compiled, was unit-tested by name, and was never placed in the header.
 *
 * What it must not do is fail on things it never meant to pin. A formatter run
 * over ten of these files flipped `'` to `"` and split object literals across
 * lines; no behaviour changed, and seven tests went red claiming actions were
 * missing that were sitting right there. Those failures cost more than they
 * were worth, and worse, they were the kind of noise that teaches people to
 * ignore a red suite.
 *
 * So `canon` erases exactly the two things a formatter is free to change —
 * which quote character, and how much whitespace — and nothing else. Which
 * identifiers appear, in which order, with which arguments, all still count.
 * Patterns written against it use single quotes and single spaces.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Quote style and whitespace normalised away; everything else preserved. */
export const canon = (s) => s.replace(/["'`]/g, "'").replace(/\s+/g, ' ');

/** A repo-relative source file, canonicalised. */
export const canonSrc = (rel) => canon(readFileSync(path.join(ROOT, rel), 'utf8'));

/** A repo-relative source file, exactly as written. */
export const rawSrc = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
