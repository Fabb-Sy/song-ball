/**
 * In-browser MP4 export with WebCodecs (H.264 + AAC, falling back to Opus audio).
 * Uses the exact same Sim/Renderer/mix as the preview and the CLI.
 */
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import type { Config } from '../core/config';
import { totalFrames } from '../core/config';
import { Sim } from '../core/sim';
import { Renderer } from '../core/render';

export interface Mixed {
  L: Float32Array;
  R: Float32Array;
  sr: number;
}

export function canExport(): boolean {
  return typeof window !== 'undefined' && 'VideoEncoder' in window && 'AudioEncoder' in window;
}

async function pickVideo(cfg: Config): Promise<VideoEncoderConfig> {
  const codecs = ['avc1.640034', 'avc1.64002A', 'avc1.640028', 'avc1.4D4034', 'avc1.42E034'];
  for (const accel of ['prefer-hardware', 'no-preference', 'prefer-software'] as const) {
    for (const codec of codecs) {
      const c: VideoEncoderConfig = {
        codec,
        width: cfg.width,
        height: cfg.height,
        bitrate: 16_000_000,
        framerate: cfg.fps,
        hardwareAcceleration: accel,
        avc: { format: 'avc' },
      };
      try {
        const s = await VideoEncoder.isConfigSupported(c);
        if (s.supported) return c;
      } catch {
        /* try next */
      }
    }
  }
  throw new Error('Browser ini tidak bisa meng-encode H.264. Pakai Chrome/Edge terbaru, atau CLI (npm run render).');
}

async function pickAudio(sr: number): Promise<{ config: AudioEncoderConfig; mux: 'aac' | 'opus' } | null> {
  const options: { config: AudioEncoderConfig; mux: 'aac' | 'opus' }[] = [
    { config: { codec: 'mp4a.40.2', sampleRate: sr, numberOfChannels: 2, bitrate: 256_000 }, mux: 'aac' },
    { config: { codec: 'opus', sampleRate: sr, numberOfChannels: 2, bitrate: 192_000 }, mux: 'opus' },
  ];
  for (const o of options) {
    try {
      const s = await AudioEncoder.isConfigSupported(o.config);
      if (s.supported) return o;
    } catch {
      /* try next */
    }
  }
  return null;
}

export async function exportMp4(
  cfg: Config,
  mixed: Mixed,
  beats: number[],
  onProgress: (p: number) => void,
  signal: AbortSignal,
): Promise<{ blob: Blob; audio: string }> {
  const vcfg = await pickVideo(cfg);
  const acfg = await pickAudio(mixed.sr);

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width: cfg.width, height: cfg.height, frameRate: cfg.fps },
    audio: acfg ? { codec: acfg.mux, numberOfChannels: 2, sampleRate: mixed.sr } : undefined,
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let failure: unknown = null;

  // ---- audio
  if (acfg) {
    const aenc = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (e) => (failure = e),
    });
    aenc.configure(acfg.config);
    const n = mixed.L.length;
    const CH = 4800;
    for (let i = 0; i < n; i += CH) {
      const len = Math.min(CH, n - i);
      const data = new Float32Array(len * 2);
      data.set(mixed.L.subarray(i, i + len), 0);
      data.set(mixed.R.subarray(i, i + len), len);
      const ad = new AudioData({
        format: 'f32-planar',
        sampleRate: mixed.sr,
        numberOfFrames: len,
        numberOfChannels: 2,
        timestamp: Math.round((i / mixed.sr) * 1e6),
        data,
      });
      aenc.encode(ad);
      ad.close();
    }
    await aenc.flush();
    aenc.close();
  }

  // ---- video
  const venc = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => (failure = e),
  });
  venc.configure(vcfg);

  const canvas = document.createElement('canvas');
  canvas.width = cfg.width;
  canvas.height = cfg.height;
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const sim = new Sim(cfg, { beats });
  const r = new Renderer(ctx, cfg, sim);
  const frames = totalFrames(cfg);
  const frameDur = 1e6 / cfg.fps;

  for (let f = 0; f < frames; f++) {
    if (signal.aborted) {
      venc.close();
      throw new DOMException('Export dibatalkan', 'AbortError');
    }
    if (failure) throw failure;
    sim.advanceTo(f / cfg.fps);
    r.onEvents(sim.drainEvents());
    r.draw();
    const frame = new VideoFrame(canvas, { timestamp: Math.round(f * frameDur), duration: Math.round(frameDur) });
    venc.encode(frame, { keyFrame: f % (cfg.fps * 2) === 0 });
    frame.close();
    while (venc.encodeQueueSize > 6) await new Promise((res) => setTimeout(res, 2));
    if (f % 6 === 0) {
      onProgress(f / frames);
      await new Promise((res) => setTimeout(res, 0));
    }
  }
  await venc.flush();
  venc.close();
  if (failure) throw failure;
  muxer.finalize();
  onProgress(1);
  return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), audio: acfg ? acfg.mux.toUpperCase() : 'tanpa audio' };
}
