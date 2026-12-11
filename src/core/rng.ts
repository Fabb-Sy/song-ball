/** Small deterministic PRNG (mulberry32). Same seed => same video, on web and in the CLI. */
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = (seed >>> 0) ^ 0x9e3779b9;
    for (let i = 0; i < 4; i++) this.next();
  }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
  sign(): number {
    return this.next() < 0.5 ? -1 : 1;
  }
  int(a: number, b: number): number {
    return Math.floor(this.range(a, b + 1));
  }
}

/** Smooth 1D value noise in [-1, 1], driven by a lattice of seeded values. */
export class Noise1D {
  private lattice: Float64Array;
  constructor(seed: number, size = 1024) {
    const r = new Rng(seed);
    this.lattice = new Float64Array(size);
    for (let i = 0; i < size; i++) this.lattice[i] = r.next() * 2 - 1;
  }
  at(x: number): number {
    const n = this.lattice.length;
    const i = Math.floor(x);
    const f = x - i;
    const a = this.lattice[((i % n) + n) % n];
    const b = this.lattice[(((i + 1) % n) + n) % n];
    const u = f * f * (3 - 2 * f);
    return a + (b - a) * u;
  }
}

export const TAU = Math.PI * 2;

export function wrapPi(a: number): number {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
export const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
export const easeInOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
export function easeOutBack(t: number, s = 1.70158): number {
  const u = t - 1;
  return 1 + (s + 1) * u * u * u + s * u * u;
}
