/** Ids scoped per slide, so markers and filters of one SVG never resolve to another's on the same page. */
/** Prefix every id in an SVG, and every reference to one, with `p`. */
export function scopeIds(svg: string, p: string): string {
  return svg
    .replace(/(\s)id="([^"]+)"/g, `$1id="${p}$2"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${p}$1)`)
    .replace(/\b(xlink:href|href)="#([^"]+)"/g, `$1="#${p}$2"`)
    .replace(/\baria-labelledby="([^"]+)"/g, (_, ids: string) => `aria-labelledby="${ids.split(/\s+/).map((i) => p + i).join(' ')}"`);
}
