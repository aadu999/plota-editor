/** `plota live` is not part of the public source; the published `@plota/cli` has it. */
export interface LiveOptions { port?: number; dir?: string; allTools: boolean; open: boolean; version: string; here: string }
export class LiveError extends Error {}
export async function runLive(o: LiveOptions): Promise<void> {
  void o;
  throw new LiveError('plota live is not in a build from the public source. Use the published package: npx -y @plota/cli live');
}
