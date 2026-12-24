/** Single-file build stub: keeps the background-removal UI present and skips
 *  the ONNX runtime + model loader. The instant (flood-fill) path in
 *  `src/assets/bgremove.ts` is pure canvas work and is unaffected — only the
 *  optional AI cut-out degrades, with the message below. */
export async function removeBackground(): Promise<never> {
  throw new Error(
    'AI matting is not bundled in the single-file build — ' +
    'use instant background removal, or run the full app.',
  );
}
export default { removeBackground };
