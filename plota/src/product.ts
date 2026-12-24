/// <reference path="./build-env.d.ts" />
/**
 * Product identity — the one place the build's own name is written down.
 *
 * There are two editions of the same code: the Plota edition
 * (`npm run build:single`) and the generic edition
 * (`npm run build:single:clean`), which must not carry a customer's name
 * anywhere a user can see it. Rather than sprinkle `if (clean)` through the
 * chrome, every product-specific string lives here and the clean build swaps
 * this whole module for `src/cleanBuild/product.ts` — exactly how
 * `vite.config.ts` already empties out the bundled figure library. The strings
 * are then not merely hidden in the generic build, they are not in the bundle
 * at all.
 *
 * Anything that reads as marketing, ownership or classification belongs here.
 * Anything that is a file-format fact (".svg", "mxGraph") does not.
 */
export interface ProductIdentity {
  /** Semver shown in the application chrome (the status bar's build item). */
  version: string
  /** Full product name, for titles and prose. */
  name: string
  /** Owner shown before the product name in the toolbar; '' for none. */
  brandPrefix: string
  /** The product word itself, set bold in the toolbar. */
  brandName: string
  /** Kicker line a brand-new document starts with; '' for none. */
  defaultKicker: string
  /** Classification badge a brand-new document starts with; '' for none. */
  defaultBadge: string
  /** Display name of the reference theme (its id never changes). */
  referenceThemeName: string
  /** How the native JSON format is described to the user. */
  jsonLabel: string
  /** One-line hint for the bundled figure library in the Assets menu. */
  figureLibraryHint: string
}

export const PRODUCT: ProductIdentity = {
  // injected from package.json by vite.config.ts; a bare node:test run has no
  // bundler, so it reads the dev marker instead of a number that could lie
  version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
  name: "Plota Intelligent Diagrams",
  brandPrefix: "Plota",
  brandName: "Plota",
  // A new document has no kicker and no classification badge: those are the
  // author's to write. They used to default to one project's wording, which
  // then appeared on every new diagram.
  defaultKicker: "",
  defaultBadge: "",
  referenceThemeName: "Plota Reference",
  jsonLabel: "Plota JSON",
  figureLibraryHint: "Your saved diagrams",
}
