/**
 * The part of the vendored ppu-paddle-ocr web API the app uses (see ../VENDORED.txt).
 * Resources must be supplied as bytes; the vendored copy never fetches.
 */
export interface PaddleOcrResult {
  text: string;
  /** 0..1 */
  confidence: number;
  box: { x: number; y: number; width: number; height: number };
}

export interface PaddleOcrOptions {
  model: { detection: ArrayBuffer; recognition: ArrayBuffer; charactersDictionary: ArrayBuffer };
  session?: { executionProviders?: string[] };
}

export declare class PaddleOcrService {
  constructor(options: PaddleOcrOptions);
  initialize(): Promise<void>;
  recognize(image: ArrayBuffer, options?: { flatten?: boolean }): Promise<{ results?: PaddleOcrResult[] }>;
  destroy?(): Promise<void>;
}
