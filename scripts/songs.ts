import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLE_RATE } from '../src/core/audio/mix';
import type { Pcm } from '../src/core/audio/demoSong';
import { analyzeSong, recommendDrop, videoBeats, ANALYSIS_VERSION, type SongAnalysis } from '../src/core/audio/analyze';
import { totalDuration, type Config } from '../src/core/config';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SONGS_DIR = join(ROOT, 'public/songs');
const EXT = ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac'];

/** Resolve "--song never-mine" (a slug in public/songs) or a plain file path. */
export function resolveSong(arg: string): string {
  if (existsSync(arg) && !arg.endsWith('/')) return resolve(arg);
  const dir = join(SONGS_DIR, arg);
  if (existsSync(dir)) {
    const f = readdirSync(dir).find((n) => EXT.some((e) => n.toLowerCase() === `audio.${e}`)) ??
      readdirSync(dir).find((n) => EXT.some((e) => n.toLowerCase().endsWith(`.${e}`)));
    if (f) return join(dir, f);
  }
  throw new Error(`Lagu "${arg}" tidak ditemukan (cek public/songs/<slug>/audio.mp3 atau path file).`);
}

export function decodeSong(path: string): Pcm {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'f32le', '-ac', '2', '-ar', String(SAMPLE_RATE), '-'], {
    maxBuffer: 1 << 30,
  });
  if (r.status !== 0) throw new Error(`ffmpeg tidak bisa membaca ${path}: ${r.stderr}`);
  const buf = r.stdout as Buffer;
  const f = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const n = f.length / 2;
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    L[i] = f[2 * i];
    R[i] = f[2 * i + 1];
  }
  return { L, R, sr: SAMPLE_RATE };
}

export const fmtTime = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

// ------------------------------------------------------------------ analysis cache + song prep


export interface SongMeta {
  title?: string;
  /** Song time (s) where the escape should land; overrides the automatic pick. */
  drop?: number;
}

export function readMeta(path: string): SongMeta {
  try {
    return JSON.parse(readFileSync(join(dirname(path), 'meta.json'), 'utf8'));
  } catch {
    return {};
  }
}

/** Analyse (or load the cached analysis.json next to the audio file). */
export function loadAnalysis(path: string, pcm: Pcm): SongAnalysis {
  const cacheFile = join(dirname(path), 'analysis.json');
  const bytes = statSync(path).size;
  try {
    const c = JSON.parse(readFileSync(cacheFile, 'utf8'));
    if (c.version === ANALYSIS_VERSION && c.bytes === bytes && c.file === basename(path)) return c.analysis;
  } catch {
    /* no cache */
  }
  const a = analyzeSong(pcm.L, pcm.R, pcm.sr);
  try {
    writeFileSync(cacheFile, JSON.stringify({ version: ANALYSIS_VERSION, file: basename(path), bytes, analysis: a }));
  } catch {
    /* read-only location: fine */
  }
  return a;
}

/** Decode + analyse a song and work out the drop / song offset / video beats for cfg. */
export function prepareSong(arg: string, cfg: Config, dropArg?: number) {
  const path = resolveSong(arg);
  const pcm = decodeSong(path);
  const analysis = loadAnalysis(path, pcm);
  const meta = readMeta(path);
  let drop = dropArg ?? meta.drop;
  let source = dropArg !== undefined ? '--drop' : meta.drop !== undefined ? 'meta.json' : 'otomatis';
  if (drop === undefined) {
    const rec = recommendDrop(analysis, cfg.escapeAt, cfg.outro);
    drop = rec ? rec.start : cfg.escapeAt;
    if (!rec) source = 'default';
  }
  cfg.songOffset = drop - cfg.escapeAt;
  const beats = videoBeats(analysis, cfg.songOffset, totalDuration(cfg));
  return { path, pcm, analysis, meta, drop, source, beats };
}
