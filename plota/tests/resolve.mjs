/**
 * Bundler-style module resolution for `node --test`.
 *
 * The app is built by Vite, so a handful of its modules import each other
 * without a file extension (`from '../engine/shapes'`). Node's ESM resolver
 * needs the extension; this hook adds `.ts` / `.tsx` / `/index.ts` when the bare
 * specifier does not resolve. That is what lets a test import the app's real
 * `docToSvg` and assert the export against the canvas, rather than testing a
 * copy of the renderer.
 */
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    if (!specifier.startsWith('.') && !specifier.startsWith('/')) throw err;
    for (const ext of ['.ts', '.tsx', '/index.ts', '.js']) {
      try {
        return await next(specifier + ext, context);
      } catch { /* try the next candidate */ }
    }
    throw err;
  }
}

register(pathToFileURL(import.meta.filename));
