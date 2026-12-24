/**
 * Every `localStorage` key the app owns, and the one-time carry-over from the
 * keys an earlier build used.
 *
 * Earlier builds stored the same values under a different first segment
 * (`<old>.saved-diagrams.v1` for `plota.saved-diagrams.v1`). Renaming a storage
 * key is not free: the naive version silently loses a user's saved diagrams,
 * recent colours and model settings, because the app stops looking where they
 * are. So `migrateLegacyKeys()` copies any `<prefix>.<rest>` whose `<rest>`
 * matches a key below to `plota.<rest>` once, on startup, before anything
 * reads storage, and leaves the old one in place. A user who opens an older
 * build, or rolls back, still finds their data. The copy is skipped when the
 * new key already exists, so a later edit is never overwritten.
 */

export const LS = {
  aiProvider: 'plota.ai.provider',
  aiEmbedModel: 'plota.ai.embedModel',
  aiLlmModel: 'plota.ai.llmModel',
  assetsRecent: 'plota.assets.recent',
  colourRecent: 'plota.colour.recent',
  dslPane: 'plota.dsl.pane',
  recovery: 'plota.recovery.v1',
  savedDiagrams: 'plota.saved-diagrams.v1',
  viewPrefs: 'plota.view.prefs',
} as const;

/**
 * Copy anything stored under an old key to its new name. Idempotent, and safe
 * to call before the first read. Returns the keys it carried across, which is
 * what the test asserts on.
 */
export function migrateLegacyKeys(store?: Storage): string[] {
  const ls = store ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
  if (!ls) return [];
  const moved: string[] = [];
  let keys: string[] = [];
  try {
    for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k) keys.push(k); }
  } catch {
    keys = [];
  }
  for (const next of Object.values(LS)) {
    const rest = next.slice('plota.'.length);
    try {
      if (ls.getItem(next) !== null) continue;      // never clobber current data
      const old = keys.find((k) => k !== next && /^[a-z]+\./.test(k) && k.slice(k.indexOf('.') + 1) === rest);
      if (!old) continue;
      const value = ls.getItem(old);
      if (value === null) continue;
      ls.setItem(next, value);
      moved.push(next);
    } catch {
      // a full or blocked store is not a reason to fail startup
    }
  }
  return moved;
}
