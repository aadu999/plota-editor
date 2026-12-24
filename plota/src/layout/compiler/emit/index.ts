/** The layout compiler's emitters (A0 §4.7): `SolveState` → `Doc`, `SolveState` → `SceneIR`, scene → SVG. */
export { emitDoc, emitDocProvenance } from './doc.ts';
export { emitScene, emitSceneProvenance } from './scene.ts';
export { docOfScene, sceneToSvg } from './svg.ts';
