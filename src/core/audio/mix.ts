/**
 * Offline audio mix, shared by the web preview, the web exporter and the CLI renderer,
 * so what you hear in the browser is exactly what ends up in the MP4.
 *
 *  - Song is low-passed ("muffled") and turned down while the ball is inside the
 *    main area, and opens up to full, dry sound the moment the ball gets out.
 *  - Sound effects (bounces, ring breaks, lock, escape) are synthesised and mixed on top.
 */
import type { Config } from '../config';
import { totalDuration } from '../config';
import type { SimEvent } from '../sim';
import type { Pcm } from './demoSong';
import { Rng, clamp, smoothstep } from '../rng';
import { measureLufs } from './analyze';

export interface Timeline {
  /** Ball-out-of-main-area amount per video frame, 0..1. */
  openness: Float32Array;
  events: SimEvent[];
  escapeWall: number;
}

export const SAMPLE_RATE = 48000;

// ------------------------------------------------------------------ filter

class Biquad {
  b0 = 1; b1 = 0; b2 = 0; a1 = 0; a2 = 0;
  z1 = 0; z2 = 0;
  setLowpass(fc: number, q: number, sr: number) {
    const w0 = (2 * Math.PI * Math.min(fc, sr * 0.45)) / sr;
    const cs = Math.cos(w0), sn = Math.sin(w0);
    const alpha = sn / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 - cs) / 2) / a0;
    this.b1 = (1 - cs) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cs) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  run(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

// ------------------------------------------------------------------ sfx

type Bus = { L: Float32Array; R: Float32Array; sr: number };

function put(bus: Bus, i: number, v: number, pan: number) {
  if (i < 0 || i >= bus.L.length) return;
  bus.L[i] += v * (1 - pan) * 0.5 * 2 * 0.7071;
  bus.R[i] += v * (1 + pan) * 0.5 * 2 * 0.7071;
}

function sfxBounce(bus: Bus, t: number, strength: number, pan: number, gain: number, rng: Rng) {
  const sr = bus.sr;
  const s0 = Math.floor(t * sr);
  const len = Math.floor(0.12 * sr);
  const f0 = 420 + 260 * strength + rng.range(-20, 20);
  let ph = 0;
  for (let i = 0; i < len; i++) {
    const tt = i / sr;
    const f = f0 * (0.55 + 0.45 * Math.exp(-tt * 60));
    ph += f / sr;
    const body = Math.sin(ph * 2 * Math.PI) * Math.exp(-tt * 38);
    const click = (rng.next() * 2 - 1) * Math.exp(-tt * 900) * 0.4;
    put(bus, s0 + i, (body + click) * gain * (0.35 + 0.65 * strength), pan);
  }
}

// Major pentatonic, climbing with the streak.
const PENTA = [0, 2, 4, 7, 9];
function pentaFreq(step: number, base = 72) {
  const oct = Math.floor(step / PENTA.length);
  const note = base + PENTA[step % PENTA.length] + 12 * oct;
  return 440 * Math.pow(2, (note - 69) / 12);
}

function sfxBell(bus: Bus, t: number, f: number, pan: number, gain: number, decay = 0.45) {
  const sr = bus.sr;
  const s0 = Math.floor(t * sr);
  const len = Math.floor(decay * 2.2 * sr);
  const k = 1 / decay;
  for (let i = 0; i < len; i++) {
    const tt = i / sr;
    const w = 2 * Math.PI * tt;
    const v =
      Math.sin(w * f) * Math.exp(-tt * k * 3) +
      0.45 * Math.sin(w * f * 2.0) * Math.exp(-tt * k * 5) +
      0.18 * Math.sin(w * f * 3.01) * Math.exp(-tt * k * 8);
    const att = Math.min(1, tt / 0.002);
    put(bus, s0 + i, v * att * gain, pan);
  }
}

function sfxLock(bus: Bus, t: number, dur: number, gain: number, rng: Rng) {
  const sr = bus.sr;
  // a quick ratchet of clicks as the rings align...
  const clicks = 7;
  for (let c = 0; c < clicks; c++) {
    const tc = t + (c / clicks) * Math.min(0.5, dur * 0.6);
    const s0 = Math.floor(tc * sr);
    const len = Math.floor(0.03 * sr);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const x = rng.next() * 2 - 1;
      lp += (x - lp) * 0.35;
      put(bus, s0 + i, lp * Math.exp(-(i / sr) * 160) * gain * 0.9, (c % 2 ? 0.3 : -0.3));
    }
  }
  // ...then a rising swell into the release.
  const s0 = Math.floor(t * sr);
  const len = Math.floor(dur * sr);
  let ph = 0;
  for (let i = 0; i < len; i++) {
    const u = i / len;
    const f = 180 + 520 * u * u;
    ph += f / sr;
    const v = Math.sin(ph * 2 * Math.PI) * u * u * 0.35 + (rng.next() * 2 - 1) * u * u * u * 0.12;
    put(bus, s0 + i, v * gain, 0);
  }
}

function sfxEscape(bus: Bus, t: number, gain: number, rng: Rng) {
  const sr = bus.sr;
  const s0 = Math.floor(t * sr);
  // sub boom
  {
    const len = Math.floor(1.4 * sr);
    let ph = 0;
    for (let i = 0; i < len; i++) {
      const tt = i / sr;
      ph += (38 + 60 * Math.exp(-tt * 6)) / sr;
      put(bus, s0 + i, Math.sin(ph * 2 * Math.PI) * Math.exp(-tt * 2.6) * gain * 1.1, 0);
    }
  }
  // airy burst
  {
    const len = Math.floor(1.2 * sr);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const tt = i / sr;
      const x = rng.next() * 2 - 1;
      lp += (x - lp) * (0.6 * Math.exp(-tt * 3) + 0.05);
      put(bus, s0 + i, lp * Math.exp(-tt * 3.5) * gain * 0.5, rng.range(-0.4, 0.4));
    }
  }
  // sparkle chord
  [84, 88, 91, 96, 100].forEach((m, i) => {
    const f = 440 * Math.pow(2, (m - 69) / 12);
    sfxBell(bus, t + i * 0.035, f, (i - 2) * 0.25, gain * 0.32, 0.9);
  });
}

// ------------------------------------------------------------------ mix

export function mixAudio(cfg: Config, song: Pcm | null, tl: Timeline): { L: Float32Array; R: Float32Array; sr: number } {
  const sr = SAMPLE_RATE;
  const dur = totalDuration(cfg);
  const n = Math.ceil(dur * sr);
  const L = new Float32Array(n);
  const R = new Float32Array(n);

  // ---- music with the muffle filter
  if (song) {
    const ratio = song.sr / sr;
    const off = cfg.songOffset * song.sr;
    // Loudness-normalise the part of the song we actually use (TikTok-friendly level).
    const segA = Math.max(0, Math.floor(off)), segB = Math.min(song.L.length, Math.floor(off + dur * song.sr));
    const lufs = segB - segA > song.sr ? measureLufs(song.L, song.R, song.sr, segA, segB) : -70;
    const norm = lufs > -60 ? clamp(Math.pow(10, (cfg.targetLufs - lufs) / 20), 0.25, 4) : 1;
    // Starting mid-song: a short fade-in so it doesn't sound like a cut.
    const fadeInSong = cfg.songOffset > 0.05 ? 0.35 * sr : 1;
    const fL1 = new Biquad(), fL2 = new Biquad(), fR1 = new Biquad(), fR2 = new Biquad();
    const fps = cfg.fps;
    const nf = tl.openness.length;
    const logLo = Math.log(Math.max(80, cfg.muffleHz));
    const logHi = Math.log(19000);
    const BLOCK = 32;
    let open = 0;
    for (let i = 0; i < n; i += BLOCK) {
      const fpos = (i / sr) * fps;
      const f0 = Math.min(nf - 1, Math.floor(fpos));
      const f1 = Math.min(nf - 1, f0 + 1);
      const u = fpos - f0;
      open = tl.openness[f0] * (1 - u) + tl.openness[f1] * u;
      const fc = Math.exp(logLo + (logHi - logLo) * Math.pow(open, 0.8));
      fL1.setLowpass(fc, 0.5412, sr); fR1.setLowpass(fc, 0.5412, sr);
      fL2.setLowpass(fc, 1.3066, sr); fR2.setLowpass(fc, 1.3066, sr);
      const dry = smoothstep(0.7, 1, open);
      const gain = norm * cfg.musicVolume * (cfg.muffleGain + (1 - cfg.muffleGain) * open) * Math.min(1, i / fadeInSong);
      const end = Math.min(n, i + BLOCK);
      for (let j = i; j < end; j++) {
        const sp = off + j * ratio;
        const s = Math.floor(sp);
        let xl = 0, xr = 0;
        if (s >= 0 && s + 1 < song.L.length) {
          const fr = sp - s;
          xl = song.L[s] + (song.L[s + 1] - song.L[s]) * fr;
          xr = song.R[s] + (song.R[s + 1] - song.R[s]) * fr;
        }
        const yl = fL2.run(fL1.run(xl));
        const yr = fR2.run(fR1.run(xr));
        L[j] = (yl + (xl - yl) * dry) * gain;
        R[j] = (yr + (xr - yr) * dry) * gain;
      }
    }
  }

  // ---- sound effects
  const g = cfg.sfxVolume;
  if (g > 0) {
    const bus: Bus = { L, R, sr };
    const rng = new Rng(cfg.seed * 17 + 9);
    let lastRing = -1;
    let lockT = -1;
    for (const e of tl.events) {
      const pan = clamp(e.x * 0.7, -0.8, 0.8);
      if (e.type === 'bounce') {
        sfxBounce(bus, e.wall, e.strength ?? 0.5, pan, g * 0.5, rng);
      } else if (e.type === 'ring') {
        const streak = e.streak ?? 1;
        if (e.wall - lastRing < (streak > 20 ? 0.055 : 0.045)) continue;
        lastRing = e.wall;
        let f: number;
        if (lockT >= 0) {
          // finale: a continuous climb across the whole remaining run
          const prog = clamp((e.ring ?? 0) / cfg.rings, 0, 1);
          f = pentaFreq(Math.floor(prog * 14), 67);
        } else {
          f = pentaFreq(Math.min(streak - 1, 12));
        }
        sfxBell(bus, e.wall, f, pan, g * (lockT >= 0 ? 0.12 : 0.2), 0.32);
      } else if (e.type === 'lock') {
        lockT = e.wall;
      } else if (e.type === 'finale') {
        if (lockT >= 0) sfxLock(bus, lockT, Math.max(0.2, e.wall - lockT), g * 0.55, rng);
      } else if (e.type === 'escape') {
        sfxEscape(bus, e.wall, g, rng);
      }
    }
  }

  // ---- master: short fades + soft limiter
  const fadeIn = Math.floor(0.02 * sr);
  const fadeOut = Math.floor(Math.min(1.5, cfg.outro * 0.6) * sr);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    let gn = 1;
    if (i < fadeIn) gn = i / fadeIn;
    if (i > n - fadeOut) gn *= (n - i) / fadeOut;
    L[i] = soft(L[i] * gn);
    R[i] = soft(R[i] * gn);
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  }
  if (peak > 0.89) {
    const k = 0.89 / peak; // -1 dBFS headroom for AAC
    for (let i = 0; i < n; i++) {
      L[i] *= k;
      R[i] *= k;
    }
  }
  return { L, R, sr };
}

function soft(x: number): number {
  const a = Math.abs(x);
  if (a <= 0.8) return x;
  return Math.sign(x) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
}
