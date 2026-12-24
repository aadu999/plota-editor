/**
 * Logos as ordinary canvas content.
 *
 * There is no second import path here on purpose. Dropping, pasting or
 * browsing to a logo already works — `ui/ImageTools.tsx` owns the drop zone and
 * the always-mounted paste/drag listener, and `assets/images.ts` stores the
 * picture once in `doc.meta.assets` and places an `image` node. This module
 * only makes that reachable *as a logo*: a command and a button that say the
 * word, and the bridge that promotes a picture already on the canvas to the
 * session's branding logo.
 */
import type { DNode, Doc, ID } from '../engine/types.ts';
import { importBlob, imageSrc, placeImageNode } from '../assets/images.ts';
import { useEditor } from '../engine/store.ts';
import type { BrandingLogo } from './model.ts';
import { setBranding } from './session.ts';

export const LOGO_FILE_ACCEPT = 'image/svg+xml,image/png';

/** Open a file dialog for an SVG/PNG and drop it on the canvas as a node. */
export async function pickLogoForCanvas(): Promise<ID | null> {
  const file = await pickFile(LOGO_FILE_ACCEPT);
  if (!file) return null;
  const img = await importBlob(file, file.name || 'logo');
  const id = placeImageNode(img, { label: '' });
  useEditor.getState().select({ nodes: [id], edges: [] });
  return id;
}

/** Open a file dialog for an SVG/PNG and make it the session's logo. */
export async function pickSessionLogo(): Promise<BrandingLogo | null> {
  const file = await pickFile(LOGO_FILE_ACCEPT);
  if (!file) return null;
  const img = await importBlob(file, file.name || 'logo');
  const logo: BrandingLogo = { src: img.src, w: img.w, h: img.h, name: img.name, mime: img.mime };
  setBranding({ logo, enabled: true });
  return logo;
}

/** Promote a picture already on the canvas to the session branding logo. */
export function adoptNodeAsSessionLogo(doc: Doc, node: DNode): BrandingLogo | null {
  const src = imageSrc(doc, node);
  if (!src) return null;
  const logo: BrandingLogo = {
    src,
    w: node.image?.naturalW ?? node.w,
    h: node.image?.naturalH ?? node.h,
    name: node.image?.alt ?? 'logo',
  };
  setBranding({ logo, enabled: true });
  return logo;
}

function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') { resolve(null); return; }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    input.addEventListener('change', () => {
      resolve(input.files?.[0] ?? null);
      input.remove();
    }, { once: true });
    document.body.appendChild(input);
    input.click();
  });
}
