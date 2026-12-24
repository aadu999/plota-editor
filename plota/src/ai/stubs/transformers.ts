/** Single-file build stub: keeps the AI UI present, skips the 23 MB runtime.
 *  Embeddings degrade to the lexical similarity path already in suggest.ts. */
export async function pipeline(): Promise<never> {
  throw new Error('transformers.js is not bundled in the single-file build — ' +
                  'run the full project for on-device embeddings');
}
export const env = { allowLocalModels: false, backends: { onnx: { wasm: {} } } } as Record<string, unknown>;
export default { pipeline, env };
