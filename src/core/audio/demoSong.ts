/**
 * Royalty-free placeholder track, synthesised from scratch so the project works
 * without any audio file. It is arranged around the video: a groove while the ball
 * bounces, a riser into the finale, and a full drop exactly on the escape.
 */
import { Rng } from '../rng';

export interface Pcm {
  L: Float32Array;
  R: Float32Array;
  sr: number;
}

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export function demoSong(duration: number, dropAt: number, sr = 48000): Pcm {
  const n = Math.ceil(duration * sr);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rng = new Rng(1234);
  const bpm = 120;
  const beat = 60 / bpm;
  const bar = beat * 4;
  // Shift the grid so a bar line lands exactly on the drop.
  const origin = dropAt - Math.ceil(dropAt / bar) * bar;
  const bars = Math.ceil((duration - origin) / bar) + 1;

  // A minor: Am – F – C – G
  const prog = [
    [57, 60, 64],
    [53, 57, 60],
    [48, 55, 64],
    [55, 59, 62],
  ];
  const roots = [45, 41, 48, 43];

  const add = (i: number, l: number, r: number) => {
    if (i >= 0 && i < n) {
      L[i] += l;
      R[i] += r;
    }
  };

  const isDrop = (t: number) => t >= dropAt - 1e-6;
  const riserStart = dropAt - bar * 2;

  for (let b = 0; b < bars; b++) {
    const t0 = origin + b * bar;
    if (t0 > duration) break;
    const chord = prog[((b % 4) + 4) % 4];
    const root = roots[((b % 4) + 4) % 4];
    const drop = isDrop(t0);
    const building = t0 >= riserStart && !drop;

    // ---- pad (detuned saws, softened)
    const padGain = drop ? 0.05 : 0.035;
    for (const [ni, note] of chord.entries()) {
      const f = mtof(note + (drop ? 12 : 0) * (ni === 2 ? 1 : 0));
      const s0 = Math.floor(t0 * sr);
      const len = Math.floor(bar * sr);
      let ph1 = rng.next(), ph2 = rng.next(), lp = 0;
      const d1 = (f * 1.003) / sr, d2 = (f * 0.997) / sr;
      const pan = (ni - 1) * 0.5;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.min(1, t / 0.25) * Math.min(1, (bar - t) / 0.2);
        ph1 += d1; ph1 -= Math.floor(ph1);
        ph2 += d2; ph2 -= Math.floor(ph2);
        const x = ph1 * 2 - 1 + (ph2 * 2 - 1);
        lp += (x - lp) * 0.08;
        const v = lp * env * padGain;
        add(s0 + i, v * (1 - pan * 0.5), v * (1 + pan * 0.5));
      }
    }

    // ---- arpeggio plucks (16ths)
    for (let s = 0; s < 16; s++) {
      const t = t0 + s * (beat / 4);
      const seq = [0, 1, 2, 1, 0, 2, 1, 2];
      const note = chord[seq[s % 8]] + 12 + (s >= 8 && drop ? 12 : 0);
      const f = mtof(note);
      const s0 = Math.floor(t * sr);
      const len = Math.floor(0.22 * sr);
      const g = (drop ? 0.07 : 0.05) * (s % 4 === 0 ? 1 : 0.75);
      const pan = s % 2 ? 0.35 : -0.35;
      let ph = 0;
      for (let i = 0; i < len; i++) {
        const tt = i / sr;
        ph += f / sr;
        const tri = 1 - 4 * Math.abs((ph % 1) - 0.5);
        const sq = (ph % 1) < 0.5 ? 1 : -1;
        const env = Math.exp(-tt * 18);
        const v = (tri * 0.8 + sq * 0.12 * env) * env * g;
        add(s0 + i, v * (1 - pan), v * (1 + pan));
        // simple echo (dotted 8th)
        const e = s0 + i + Math.floor(beat * 0.75 * sr);
        add(e, v * 0.35 * (1 + pan), v * 0.35 * (1 - pan));
      }
    }

    // ---- bass (8ths, ducked by the kick)
    for (let s = 0; s < 8; s++) {
      const t = t0 + s * (beat / 2);
      const f = mtof(root - 12 + (s % 2 ? 12 : 0) * (drop ? 1 : 0));
      const s0 = Math.floor(t * sr);
      const len = Math.floor((beat / 2) * sr);
      let ph = 0;
      for (let i = 0; i < len; i++) {
        const tt = i / sr;
        ph += f / sr;
        const duck = Math.min(1, tt / 0.09);
        const env = Math.exp(-tt * 3) * duck * Math.min(1, (len - i) / 200);
        const v = (Math.sin(ph * Math.PI * 2) + 0.25 * Math.sin(ph * Math.PI * 4)) * env * 0.16;
        add(s0 + i, v, v);
      }
    }

    // ---- drums
    for (let q = 0; q < 4; q++) {
      const t = t0 + q * beat;
      // kick
      {
        const s0 = Math.floor(t * sr);
        const len = Math.floor(0.35 * sr);
        let ph = 0;
        for (let i = 0; i < len; i++) {
          const tt = i / sr;
          const f = 45 + 110 * Math.exp(-tt * 28);
          ph += f / sr;
          const v = Math.sin(ph * Math.PI * 2) * Math.exp(-tt * 9) * (drop ? 0.5 : 0.38);
          add(s0 + i, v, v);
        }
      }
      // clap on 2 & 4
      if (q % 2 === 1) {
        const s0 = Math.floor(t * sr);
        const len = Math.floor(0.2 * sr);
        let hp = 0, prev = 0;
        for (let i = 0; i < len; i++) {
          const tt = i / sr;
          const x = rng.next() * 2 - 1;
          hp = 0.85 * (hp + x - prev);
          prev = x;
          const env = Math.exp(-tt * 22) * (tt < 0.01 ? 0.7 : 1);
          const v = hp * env * 0.16;
          add(s0 + i, v * 0.9, v);
        }
      }
      // hats (8ths, offbeat accent)
      for (let h = 0; h < 2; h++) {
        const s0 = Math.floor((t + h * beat * 0.5) * sr);
        const len = Math.floor(0.05 * sr);
        let prev = 0;
        for (let i = 0; i < len; i++) {
          const x = rng.next() * 2 - 1;
          const hp = x - prev;
          prev = x;
          const v = hp * Math.exp(-(i / sr) * 70) * (h ? 0.06 : 0.035);
          add(s0 + i, v * 0.8, v);
        }
      }
    }

    // ---- build-up: snare roll accelerating into the drop
    if (building) {
      const steps = 16;
      for (let s = 0; s < steps; s++) {
        const div = b * bar + origin >= dropAt - bar ? 8 : 4;
        const t = t0 + (s * bar) / steps;
        if (t >= dropAt) break;
        if (div === 4 && s % 2) continue;
        const s0 = Math.floor(t * sr);
        const len = Math.floor(0.08 * sr);
        const lvl = 0.05 + 0.1 * ((t - riserStart) / (dropAt - riserStart));
        let prev = 0;
        for (let i = 0; i < len; i++) {
          const x = rng.next() * 2 - 1;
          const hp = x - prev * 0.5;
          prev = x;
          const v = hp * Math.exp(-(i / sr) * 35) * lvl;
          add(s0 + i, v, v * 0.9);
        }
      }
    }
  }

  // ---- noise riser into the drop
  {
    const s0 = Math.max(0, Math.floor(riserStart * sr));
    const s1 = Math.min(n, Math.floor(dropAt * sr));
    let lp = 0;
    for (let i = s0; i < s1; i++) {
      const u = (i - s0) / Math.max(1, s1 - s0);
      const x = rng.next() * 2 - 1;
      lp += (x - lp) * (0.02 + 0.5 * u * u);
      const v = lp * u * u * 0.22;
      L[i] += v;
      R[i] += v;
    }
  }

  // ---- crash on the drop
  {
    const s0 = Math.floor(dropAt * sr);
    const len = Math.floor(2.5 * sr);
    let prev = 0;
    for (let i = 0; i < len && s0 + i < n; i++) {
      const x = rng.next() * 2 - 1;
      const hp = x - prev;
      prev = x;
      const v = hp * Math.exp(-(i / sr) * 1.8) * 0.12;
      L[s0 + i] += v;
      R[s0 + i] += v * 0.95;
    }
  }

  return { L, R, sr };
}
