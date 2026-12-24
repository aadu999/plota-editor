/**
 * Clean-build replacement for `src/product.ts`.
 *
 * `npm run build:single:clean` swaps this module in (see the
 * `strip-bundled-content` plugin in vite.config.ts), so the generic edition is
 * generic in the bundle itself: no customer name, no document classification,
 * no "31 sources" that this build does not ship. The export surface is
 * identical, so nothing that reads the product identity has to know which
 * build it is in.
 */
import type { ProductIdentity } from "../product"

export type { ProductIdentity }

export const PRODUCT: ProductIdentity = {
  version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
  name: "Plota",
  brandPrefix: "",
  brandName: "Plota",
  // a generic tool has no house kicker and classifies nothing by default
  defaultKicker: "",
  defaultBadge: "",
  referenceThemeName: "Classic",
  jsonLabel: "Diagram JSON",
  figureLibraryHint: "Your saved diagrams",
}
