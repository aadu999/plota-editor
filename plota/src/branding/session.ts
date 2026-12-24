/**
 * The session's branding profile: one object, shared by every document, kept
 * in `localStorage` so it survives a reload.
 *
 * Deliberately not a zustand store — nothing outside `src/branding` needs to
 * subscribe, and keeping it dependency-free means `model.ts` and this module
 * can be exercised straight from `node --test`.
 */
import type { BrandingProfile } from './model.ts';
import { DEFAULT_BRANDING, normalizeProfile } from './model.ts';

export const BRANDING_KEY = 'dg.branding.v1';

let profile: BrandingProfile = { ...DEFAULT_BRANDING };
let loaded = false;
const listeners = new Set<() => void>();

const store = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // private mode, blocked site data — branding just stays in RAM
  }
};

function load(): void {
  if (loaded) return;
  loaded = true;
  const s = store();
  if (!s) return;
  try {
    const raw = s.getItem(BRANDING_KEY);
    if (raw) profile = normalizeProfile(JSON.parse(raw));
  } catch { /* corrupt blob — fall back to the defaults */ }
}

export function branding(): BrandingProfile {
  load();
  return profile;
}

export function setBranding(patch: Partial<BrandingProfile>): BrandingProfile {
  load();
  profile = normalizeProfile({ ...profile, ...patch });
  const s = store();
  try { s?.setItem(BRANDING_KEY, JSON.stringify(profile)); } catch { /* quota, blocked */ }
  listeners.forEach((l) => l());
  return profile;
}

export function resetBranding(): void {
  setBranding({ ...DEFAULT_BRANDING });
}

export function subscribeBranding(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
