/** Single-file build stub: no WebLLM runtime, generative features report unavailable. */
export async function CreateMLCEngine(): Promise<never> {
  throw new Error('WebLLM is not bundled in the single-file build');
}
export const prebuiltAppConfig = { model_list: [] as unknown[] };
export default { CreateMLCEngine, prebuiltAppConfig };
