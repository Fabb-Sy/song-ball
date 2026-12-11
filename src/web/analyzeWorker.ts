/// <reference lib="webworker" />
import { analyzeSong } from '../core/audio/analyze';

self.onmessage = (e: MessageEvent<{ L: Float32Array; R: Float32Array; sr: number }>) => {
  const { L, R, sr } = e.data;
  try {
    const analysis = analyzeSong(L, R, sr);
    (self as unknown as Worker).postMessage({ analysis });
  } catch (err) {
    (self as unknown as Worker).postMessage({ error: (err as Error).message });
  }
};
