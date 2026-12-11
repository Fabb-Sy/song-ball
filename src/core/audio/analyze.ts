/**
 * Lightweight music analysis (no dependencies; runs in Node and the browser):
 *  - onset envelope (log spectral flux)
 *  - tempo (autocorrelation) + beat tracking (dynamic programming, Ellis 2007)
 *  - downbeats / bars
 *  - per-bar loudness + chroma, and chorus ("reff") candidates:
 *    loud, a clear energy lift from what came before, and harmonically repeated elsewhere.
 */

export interface ChorusCandidate {
  /** Song time (s) of the downbeat where the section starts. */
  start: number;
  /** Song time (s) where the loud section ends. */
  end: number;
  score: number;
  /** Loudness of the section relative to the song's loudest bars (dB, <= 0). */
  level: number;
  /** Energy jump versus the preceding bars (dB). */
  lift: number;
  /** Instant energy jump right at the hit (dB, 0.35 s windows). */
  hit: number;
  /** How strongly this section's harmony repeats elsewhere (0..1). */
  repeat: number;
}

export interface SongAnalysis {
  duration: number;
  bpm: number;
  beats: number[];
  downbeats: number[];
  /** dB loudness per bar (aligned with downbeats). */
  barDb: number[];
  chorus: ChorusCandidate[];
  /** Integrated loudness estimate (LUFS-ish, BS.1770 style gating). */
  lufs: number;
}

/** Bump when the analysis output changes (invalidates analysis.json caches). */
export const ANALYSIS_VERSION = 3;

const SR = 22050;
const N_FFT = 2048;
const HOP = 512;

// ------------------------------------------------------------------ helpers

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Simple windowed-sinc-free decimation: box filter + pick (fine for onset/chroma work). */
function toMono22k(L: Float32Array, R: Float32Array, sr: number): Float32Array {
  const ratio = sr / SR;
  const n = Math.floor(L.length / ratio);
  const out = new Float32Array(n);
  const w = Math.max(1, Math.round(ratio));
  for (let i = 0; i < n; i++) {
    const s = Math.floor(i * ratio);
    let acc = 0;
    for (let k = 0; k < w && s + k < L.length; k++) acc += L[s + k] + R[s + k];
    out[i] = acc / (2 * w);
  }
  return out;
}

const mean = (a: ArrayLike<number>, s = 0, e = a.length) => {
  let t = 0;
  for (let i = s; i < e; i++) t += a[i];
  return e > s ? t / (e - s) : 0;
};

function cosine(a: Float64Array, b: Float64Array): number {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
}

// ------------------------------------------------------------------ loudness

class Bq {
  z1 = 0; z2 = 0;
  constructor(public b0: number, public b1: number, public b2: number, public a1: number, public a2: number) {}
  run(x: number) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** K-weighting filters (BS.1770) designed for an arbitrary sample rate. */
function kWeighting(sr: number): [Bq, Bq] {
  // stage 1: high shelf (+4 dB @ ~1.68 kHz)
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / sr);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf = new Bq((Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
  // stage 2: high pass @ ~38 Hz
  f0 = 38.13547087602444;
  Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / sr);
  a0 = 1 + K / Q + K * K;
  const hp = new Bq(1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
  return [shelf, hp];
}

/** Integrated loudness (LUFS) of a stereo span, with BS.1770 gating. */
export function measureLufs(L: Float32Array, R: Float32Array, sr: number, start = 0, end = L.length): number {
  const [sL, hL] = kWeighting(sr);
  const [sR, hR] = kWeighting(sr);
  const block = Math.floor(0.4 * sr), step = Math.floor(0.1 * sr);
  const n = end - start;
  if (n < block) return -70;
  const sq = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const l = hL.run(sL.run(L[start + i]));
    const r = hR.run(sR.run(R[start + i]));
    sq[i] = l * l + r * r;
  }
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + sq[i];
  const blocks: number[] = [];
  for (let s = 0; s + block <= n; s += step) blocks.push((cum[s + block] - cum[s]) / block);
  const lk = (z: number) => -0.691 + 10 * Math.log10(z + 1e-12);
  let gated = blocks.filter((z) => lk(z) > -70);
  if (!gated.length) return -70;
  const rel = lk(mean(gated)) - 10;
  gated = gated.filter((z) => lk(z) > rel);
  return gated.length ? lk(mean(gated)) : -70;
}

// ------------------------------------------------------------------ main

export function analyzeSong(L: Float32Array, R: Float32Array, sr: number): SongAnalysis {
  const x = toMono22k(L, R, sr);
  const duration = x.length / SR;
  const nFrames = Math.max(1, Math.floor((x.length - N_FFT) / HOP));
  const fps = SR / HOP;
  const nBins = N_FFT / 2;

  const win = new Float64Array(N_FFT);
  for (let i = 0; i < N_FFT; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT);

  // chroma mapping for bins 60 Hz .. 5 kHz
  const binPc = new Int8Array(nBins).fill(-1);
  for (let k = 1; k < nBins; k++) {
    const f = (k * SR) / N_FFT;
    if (f < 60 || f > 5000) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    binPc[k] = ((Math.round(midi) % 12) + 12) % 12;
  }
  const lowBin = Math.ceil((150 * N_FFT) / SR);

  const onset = new Float64Array(nFrames);
  const lowOnset = new Float64Array(nFrames);
  const rms = new Float64Array(nFrames);
  const chroma = new Float64Array(nFrames * 12);
  let prev = new Float64Array(nBins);
  const re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  for (let f = 0; f < nFrames; f++) {
    const o = f * HOP;
    let e = 0;
    for (let i = 0; i < N_FFT; i++) {
      const v = x[o + i];
      e += v * v;
      re[i] = v * win[i];
      im[i] = 0;
    }
    rms[f] = Math.sqrt(e / N_FFT);
    fft(re, im);
    const cur = new Float64Array(nBins);
    let flux = 0, lflux = 0;
    for (let k = 1; k < nBins; k++) {
      const mag = Math.hypot(re[k], im[k]);
      const lm = Math.log1p(100 * mag);
      cur[k] = lm;
      const d = lm - prev[k];
      if (d > 0) {
        flux += d;
        if (k < lowBin) lflux += d;
      }
      const pc = binPc[k];
      if (pc >= 0) chroma[f * 12 + pc] += mag * mag;
    }
    onset[f] = flux;
    lowOnset[f] = lflux;
    prev = cur;
  }

  // normalise onset envelope: subtract local mean, half-wave rectify
  const oenv = new Float64Array(nFrames);
  const W = Math.round(fps * 0.5);
  for (let f = 0; f < nFrames; f++) {
    const m = mean(onset, Math.max(0, f - W), Math.min(nFrames, f + W));
    oenv[f] = Math.max(0, onset[f] - m);
  }
  const sd = Math.sqrt(mean(oenv.map((v) => v * v))) || 1;
  for (let f = 0; f < nFrames; f++) oenv[f] /= sd;

  // ---- tempo: autocorrelation with a log-gaussian prior around 115 BPM
  const minLag = Math.floor((60 / 190) * fps), maxLag = Math.ceil((60 / 60) * fps);
  let bestLag = minLag, bestScore = -Infinity;
  const acf = new Float64Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let f = lag; f < nFrames; f++) s += oenv[f] * oenv[f - lag];
    acf[lag] = s / (nFrames - lag);
  }
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 115) / 0.9, 2));
    // reward lags whose double also correlates (metrical support)
    const dbl = 2 * lag <= maxLag ? acf[2 * lag] : 0;
    const s = (acf[lag] + 0.5 * dbl) * prior;
    if (s > bestScore) {
      bestScore = s;
      bestLag = lag;
    }
  }
  // parabolic refinement
  let period = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const a = acf[bestLag - 1], b = acf[bestLag], c = acf[bestLag + 1];
    const den = a - 2 * b + c;
    if (den < 0) period = bestLag + (0.5 * (a - c)) / den;
  }
  const bpm = (60 * fps) / period;

  // ---- beat tracking (DP)
  const alpha = 100;
  const score = new Float64Array(nFrames);
  const back = new Int32Array(nFrames).fill(-1);
  const lo = Math.round(period * 0.5), hi = Math.round(period * 2);
  for (let f = 0; f < nFrames; f++) {
    let best = 0, arg = -1;
    for (let p = f - hi; p <= f - lo; p++) {
      if (p < 0) continue;
      const pen = -alpha * Math.pow(Math.log((f - p) / period), 2);
      const s = score[p] + pen;
      if (s > best || arg < 0) {
        best = s;
        arg = p;
      }
    }
    score[f] = oenv[f] + (arg >= 0 ? Math.max(0, best) : 0);
    back[f] = arg >= 0 && best > 0 ? arg : -1;
  }
  // start from the best-scoring frame in the last period
  let f = nFrames - 1;
  let bestEnd = -Infinity;
  for (let i = Math.max(0, nFrames - Math.ceil(period)); i < nFrames; i++)
    if (score[i] > bestEnd) {
      bestEnd = score[i];
      f = i;
    }
  const beatFrames: number[] = [];
  while (f >= 0) {
    beatFrames.push(f);
    f = back[f];
  }
  beatFrames.reverse();
  const frameTime = (fr: number) => (fr * HOP + N_FFT / 2) / SR;
  const beats = beatFrames.map(frameTime);

  // ---- downbeat phase: kicks + harmonic change tend to land on beat 1
  const beatChroma = beatFrames.map((bf, i) => {
    const e = i + 1 < beatFrames.length ? beatFrames[i + 1] : Math.min(nFrames, bf + Math.round(period));
    const c = new Float64Array(12);
    for (let fr = bf; fr < e; fr++) for (let p = 0; p < 12; p++) c[p] += chroma[fr * 12 + p];
    return c;
  });
  let phase = 0, phaseBest = -Infinity;
  for (let ph = 0; ph < 4; ph++) {
    let s = 0;
    for (let i = ph; i < beatFrames.length; i += 4) {
      const bf = beatFrames[i];
      s += lowOnset[bf] / (mean(lowOnset) || 1);
      if (i > 0) s += 1.5 * (1 - cosine(beatChroma[i], beatChroma[i - 1]));
    }
    if (s > phaseBest) {
      phaseBest = s;
      phase = ph;
    }
  }
  const downIdx: number[] = [];
  for (let i = phase; i < beats.length; i += 4) downIdx.push(i);
  const downbeats = downIdx.map((i) => beats[i]);

  // ---- per-bar loudness and chroma
  const nBars = downIdx.length - 1;
  const barDb: number[] = [];
  const barChroma: Float64Array[] = [];
  for (let b = 0; b < nBars; b++) {
    const s = beatFrames[downIdx[b]], e = beatFrames[downIdx[b + 1]];
    barDb.push(20 * Math.log10(mean(rms, s, e) + 1e-9));
    const c = new Float64Array(12);
    for (let i = downIdx[b]; i < downIdx[b + 1]; i++) for (let p = 0; p < 12; p++) c[p] += beatChroma[i][p];
    const n = Math.hypot(...c) || 1;
    for (let p = 0; p < 12; p++) c[p] /= n;
    barChroma.push(c);
  }
  const loudest = barDb.length ? [...barDb].sort((a, b) => b - a)[Math.floor(barDb.length * 0.05)] : 0;

  // ---- chorus candidates: 8-bar blocks starting on a downbeat
  const BLOCK = 8;
  const raw: ChorusCandidate[] = [];
  for (let b = 2; b + BLOCK <= nBars; b++) {
    const level = mean(barDb, b, b + BLOCK) - loudest;
    const before = mean(barDb, Math.max(0, b - 4), b);
    const lift = mean(barDb, b, b + 2) - before;
    // harmonic repetition: best match of this 8-bar block elsewhere (not overlapping)
    let rep = 0;
    for (let o = 0; o + BLOCK <= nBars; o++) {
      if (Math.abs(o - b) < BLOCK) continue;
      let s = 0;
      for (let k = 0; k < BLOCK; k++) s += cosine(barChroma[b + k], barChroma[o + k]);
      rep = Math.max(rep, s / BLOCK);
    }
    // where does the loud part end?
    let e = b + BLOCK;
    while (e < nBars && barDb[e] > mean(barDb, b, b + BLOCK) - 3) e++;
    const score =
      Math.max(0, 1 + level / 6) * 1.0 + // loud
      Math.max(0, Math.min(lift, 8)) / 8 * 1.2 + // energy lift into it
      Math.max(0, (rep - 0.75) / 0.25) * 1.0; // repeats
    raw.push({ start: downbeats[b], end: downbeats[Math.min(e, nBars)], score, level, lift, hit: 0, repeat: rep });
  }
  // ---- refine each candidate onto the actual hit: the beat (±2) with the biggest
  // instant energy jump, then snapped to the onset at 10 ms resolution.
  const hop10 = Math.round(SR * 0.01);
  const e10 = new Float64Array(Math.floor(x.length / hop10));
  for (let i = 0; i < e10.length; i++) {
    let a = 0;
    for (let k = 0; k < hop10; k++) {
      const v = x[i * hop10 + k];
      a += v * v;
    }
    e10[i] = a / hop10;
  }
  const db10 = (t0: number, t1: number) => {
    const k = SR / hop10; // frames per second
    const i0 = Math.max(0, Math.round(t0 * k)), i1 = Math.min(e10.length, Math.round(t1 * k));
    return 10 * Math.log10(mean(e10, i0, i1) + 1e-12);
  };
  const spb = 60 / bpm;
  for (const c of raw) {
    let best = c.start, bestHit = -Infinity;
    for (const bt of beats) {
      if (bt < c.start - 2.2 * spb || bt > c.start + 2.2 * spb) continue;
      const hit = db10(bt, bt + 0.35) - db10(bt - 0.35, bt) - 0.4 * Math.abs(bt - c.start) / spb;
      if (hit > bestHit) {
        bestHit = hit;
        best = bt;
      }
    }
    // onset snap
    let snap = best, jump = -Infinity;
    for (let t = best - 0.1; t <= best + 0.1; t += 0.01) {
      const j = db10(t, t + 0.03) - db10(t - 0.06, t);
      if (j > jump) {
        jump = j;
        snap = t;
      }
    }
    c.start = Math.round(snap * 100) / 100;
    c.hit = db10(c.start, c.start + 0.35) - db10(c.start - 0.35, c.start);
    c.score += Math.max(0, Math.min(c.hit, 12)) / 12 * 1.4;
    // a chorus is one of the loud parts: quiet sections (e.g. the beat entering after an intro) lose
    c.score -= Math.max(0, -c.level - 5) * 0.3;
  }

  // non-maximum suppression: keep the best candidate per ~8 bars
  raw.sort((a, b) => b.score - a.score);
  const barLen = (60 / bpm) * 4;
  const chorus: ChorusCandidate[] = [];
  for (const c of raw) {
    if (chorus.every((k) => Math.abs(k.start - c.start) > barLen * 6)) chorus.push(c);
    if (chorus.length >= 6) break;
  }

  return { duration, bpm, beats, downbeats, barDb, chorus, lufs: measureLufs(L, R, sr) };
}

/** Pick the drop: best chorus candidate that leaves enough song before it for the build-up. */
export function recommendDrop(a: SongAnalysis, escapeAt: number, outro: number): ChorusCandidate | null {
  const ok = a.chorus.filter((c) => c.start - escapeAt >= -2 && c.start + outro <= a.duration);
  return ok[0] ?? a.chorus[0] ?? null;
}

/** Song beats shifted into video time for a given song offset. */
export function videoBeats(a: Pick<SongAnalysis, 'beats'>, songOffset: number, duration: number): number[] {
  return a.beats.map((b) => b - songOffset).filter((t) => t >= 0 && t <= duration + 1);
}
