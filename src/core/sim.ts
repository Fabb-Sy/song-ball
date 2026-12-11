import type { Config } from './config';
import { Rng, Noise1D, TAU, wrapPi, clamp, smoothstep, easeInOutCubic } from './rng';

/**
 * World model (measured from the reference video):
 * rings are geometric — ring j has radius q^j — so the tunnel is self-similar.
 * We simulate in *local units*: the innermost alive ring always has radius 1.
 * Every time the ball breaks through a ring we renormalise (divide by q), which
 * keeps the numbers small no matter how many rings there are, and makes the ball
 * effectively speed up in world space (exactly the reference's accelerating streaks).
 */

export type Phase = 'intro' | 'play' | 'lock' | 'finale' | 'escaped';

export interface SimEvent {
  type: 'bounce' | 'ring' | 'streakEnd' | 'lock' | 'finale' | 'escape';
  /** Video time of the event. */
  wall: number;
  /** Innermost ring index when the event happened (x/y are in units of that ring). */
  k: number;
  /** Ball position in local units at event time. */
  x: number;
  y: number;
  nx?: number;
  ny?: number;
  strength?: number;
  ring?: number;
  streak?: number;
  /** Material arc of a broken ring: from a0 to a1 (radians, increasing). */
  a0?: number;
  a1?: number;
  tip?: boolean;
}

export const TICK = 1 / 240;
export const INTRO = 0.75;
const HORIZON = 120;
const CAM_LAG_MAX = 10;
const MAX_STEP = 0.006;
const FINALE_HALF = 0.42;
const SLOWMO = 0.42;

export class Sim {
  readonly q: number;
  readonly lnq: number;
  readonly N: number;
  readonly b: number;

  wall = 0;
  t = 0;
  k = 0;
  px = 0;
  py = 0;
  vx = 0;
  vy = 0;
  speed: number;
  camK = 0;
  streak = 0;
  phase: Phase = 'intro';
  openness = 0;
  timeScale = 1;
  events: SimEvent[] = [];
  escapeWall = -1;
  lockWall = -1;
  finaleWall = -1;

  private c: Float64Array;
  private wl: Float64Array;
  private wr: Float64Array;
  private om: Float64Array;
  private d0: Float64Array;
  private tgt: Float64Array;
  private gen = 0;
  private rng: Rng;
  private prng: Rng;
  private noiseW: Noise1D;
  private noiseOm: Noise1D;
  private drift = 0;
  private rhoTab: Float64Array;

  // lock / finale state
  private locked = false;
  private lockT0 = 0;
  private lockK0 = 0;
  private lockTween = 0.3;
  private lockStagger = 0.2;
  private rayPx = 0;
  private rayPy = 0;
  private rayUx = 1;
  private rayUy = 0;
  private finaleA = 0;
  private finaleV0 = 0;
  private finaleSolveWall = 0;
  private ticks = 0;
  private lastBreakWall = 0;
  private readonly finaleAt: number;
  private gapOut = { c: 0, l: 0, r: 0, w: 0 };

  /** Beat times in video seconds (from the song analysis), used for beat-synced bounces. */
  readonly beats: Float64Array;
  private beatIdx = 0;
  private syncSpeed = 0;

  constructor(public cfg: Config, opts: { beats?: ArrayLike<number> } = {}) {
    this.beats = Float64Array.from(opts.beats ?? []).sort();
    this.N = Math.max(1, Math.floor(cfg.rings));
    this.q = cfg.ringRatio;
    this.lnq = Math.log(this.q);
    this.b = cfg.ballRadius;
    this.speed = cfg.ballSpeed;
    const n = this.N;
    this.c = new Float64Array(n);
    this.wl = new Float64Array(n);
    this.wr = new Float64Array(n);
    this.om = new Float64Array(n);
    this.d0 = new Float64Array(n);
    this.tgt = new Float64Array(n);
    this.rng = new Rng(cfg.seed * 7919 + 1);
    this.prng = new Rng(cfg.seed * 104729 + 3);
    this.noiseW = new Noise1D(cfg.seed + 11);
    this.noiseOm = new Noise1D(cfg.seed + 23);
    this.rhoTab = new Float64Array(8);
    for (let i = 0; i < 8; i++) this.rhoTab[i] = Math.pow(this.q, i);
    this.finaleAt = Math.max(INTRO + 1, cfg.escapeAt - cfg.finaleDuration - 1.1);

    const a = this.prng.range(0, TAU);
    this.px = 0;
    this.py = 0.04;
    this.vx = Math.cos(a) * this.speed;
    this.vy = Math.sin(a) * this.speed;
    this.ensureGenerated();
  }

  get escaped(): boolean {
    return this.phase === 'escaped';
  }

  get remaining(): number {
    return this.N - this.k;
  }

  /** Ball distance from centre in "hole radii" as seen by the (lagging) camera. */
  get viewRadius(): number {
    return Math.hypot(this.px, this.py) * Math.exp(this.lnq * (this.k - this.camK));
  }

  /** Camera-space scale of ring j relative to the hole. */
  ringScale(j: number): number {
    return Math.exp(this.lnq * (j - this.camK));
  }

  // ---------------------------------------------------------------- rings

  private plannedDestroyed(): number {
    const span = Math.max(0.1, this.finaleAt - INTRO);
    return this.N * this.cfg.playShare * clamp((this.wall - INTRO) / span, 0, 1);
  }

  private genRing(j: number) {
    const cfg = this.cfg;
    const r = this.rng;
    const om = cfg.rotationSpeed * (1 + cfg.twist * this.noiseOm.at(j / 70));
    const deg = Math.PI / 180;
    let width = (cfg.gapMinDeg + (cfg.gapMaxDeg - cfg.gapMinDeg) * (0.5 + 0.5 * this.noiseW.at(j / 45))) * deg;

    // Difficulty director: keep normal play near the planned destruction pace.
    const ahead = this.k - this.plannedDestroyed();
    let kink = cfg.kinkChance * (ahead > 0 ? 1 + ahead / 12 : Math.max(0.3, 1 + ahead / 40));
    if (ahead < -25) width *= 1.2;
    const reserve = this.N * Math.min(0.95, cfg.playShare * 1.8);
    const closed = !this.locked && j > reserve && this.N - j > 0 && this.k > reserve - HORIZON;
    kink = clamp(kink, 0.01, 0.6);

    let center: number;
    if (j === 0) {
      center = r.range(0, TAU);
    } else {
      const prevNat = this.c[j - 1] + this.om[j - 1] * this.t;
      let off: number;
      if (closed || r.next() < kink) {
        off = r.sign() * r.range(0.75, 1.9);
        this.drift = 0;
      } else {
        this.drift = this.drift * 0.96 + r.range(-0.012, 0.012);
        off = this.drift + r.range(-0.03, 0.03);
      }
      center = prevNat + off - om * this.t;
    }
    if (closed) width = 0.06;
    this.c[j] = center;
    this.om[j] = om;
    this.wl[j] = (width / 2) * r.range(0.84, 1.16);
    this.wr[j] = (width / 2) * r.range(0.84, 1.16);

    if (this.locked) {
      // Rings generated after the lock are born already aligned with the escape ray.
      const tg = this.rayAngle(j);
      this.c[j] = tg;
      this.om[j] = 0;
      this.tgt[j] = tg;
      this.d0[j] = 0;
      this.wl[j] = Math.max(this.wl[j], FINALE_HALF);
      this.wr[j] = Math.max(this.wr[j], FINALE_HALF);
    }
  }

  private ensureGenerated() {
    const want = Math.min(this.N, this.k + HORIZON);
    while (this.gen < want) this.genRing(this.gen++);
  }

  private alignAmount(j: number, t: number): number {
    if (!this.locked) return 0;
    const delay = Math.min(Math.max(0, j - this.lockK0) / 70, 1) * this.lockStagger;
    return easeInOutCubic(clamp((t - this.lockT0 - delay) / this.lockTween, 0, 1));
  }

  /** Gap of ring j at sim time t: centre angle, half-widths left/right, angular velocity. */
  gap(j: number, t = this.t) {
    const o = this.gapOut;
    const nat = this.c[j] + this.om[j] * t;
    const e = this.alignAmount(j, t);
    if (e > 0) {
      const delta = this.d0[j] - this.om[j] * (t - this.lockT0);
      o.c = nat + delta * e;
      o.l = this.wl[j] + (Math.max(this.wl[j], FINALE_HALF) - this.wl[j]) * e;
      o.r = this.wr[j] + (Math.max(this.wr[j], FINALE_HALF) - this.wr[j]) * e;
      o.w = this.om[j] * (1 - e);
    } else {
      o.c = nat;
      o.l = this.wl[j];
      o.r = this.wr[j];
      o.w = this.om[j];
    }
    return o;
  }

  private rayAngle(j: number): number {
    const rho = (1 - this.b) * Math.exp(this.lnq * (j - this.lockK0));
    if (rho > 1e9) return Math.atan2(this.rayUy, this.rayUx);
    const pu = this.rayPx * this.rayUx + this.rayPy * this.rayUy;
    const disc = pu * pu - (this.rayPx * this.rayPx + this.rayPy * this.rayPy) + rho * rho;
    const s = -pu + Math.sqrt(Math.max(0, disc));
    return Math.atan2(this.rayPy + s * this.rayUy, this.rayPx + s * this.rayUx);
  }

  /** Align every ring's gap with the ball's current straight-line path. */
  private lock(tween: number, stagger: number) {
    if (this.locked) {
      // Re-lock: freeze rings where they are now, then tween from there.
      for (let j = this.k; j < this.gen; j++) {
        const g = this.gap(j);
        this.c[j] = g.c;
        this.om[j] = 0;
        this.wl[j] = g.l;
        this.wr[j] = g.r;
      }
    }
    const sp = Math.hypot(this.vx, this.vy) || 1;
    this.rayPx = this.px;
    this.rayPy = this.py;
    this.rayUx = this.vx / sp;
    this.rayUy = this.vy / sp;
    this.lockK0 = this.k;
    this.lockT0 = this.t;
    this.lockTween = tween;
    this.lockStagger = stagger;
    for (let j = this.k; j < this.gen; j++) {
      const tg = this.rayAngle(j);
      this.tgt[j] = tg;
      const nat = this.c[j] + this.om[j] * this.t;
      this.d0[j] = wrapPi(tg - nat);
    }
    this.locked = true;
  }

  /** Time (sim seconds) until the ball centre reaches radius 1 on its current path. */
  private timeToRing(): number {
    const sp = Math.hypot(this.vx, this.vy) || 1;
    const ux = this.vx / sp, uy = this.vy / sp;
    const pu = this.px * ux + this.py * uy;
    const R = 1 - this.b;
    const disc = pu * pu - (this.px * this.px + this.py * this.py) + R * R;
    return (-pu + Math.sqrt(Math.max(0, disc))) / sp;
  }

  // ---------------------------------------------------------------- physics

  private emit(e: Omit<SimEvent, 'wall' | 'x' | 'y' | 'k'> & Partial<SimEvent>) {
    this.events.push({ wall: this.wall, k: this.k, x: this.px, y: this.py, ...e } as SimEvent);
  }

  private breakRing() {
    const g = this.gap(this.k);
    this.streak++;
    this.syncSpeed = 0;
    this.lastBreakWall = this.wall;
    this.emit({ type: 'ring', ring: this.k, streak: this.streak, a0: g.c + g.r, a1: g.c - g.l + TAU });
    this.k++;
    this.px /= this.q;
    this.py /= this.q;
    if (this.phase === 'lock') this.startFinale();
    if (this.k >= this.N) {
      this.phase = 'escaped';
      this.escapeWall = this.wall;
      this.emit({ type: 'escape', streak: this.streak });
    } else {
      this.ensureGenerated();
    }
  }

  private bounce(nx: number, ny: number, j: number, tip: boolean) {
    const vn = this.vx * nx + this.vy * ny;
    if (vn >= 0) return;
    const sp = Math.hypot(this.vx, this.vy);
    let vx = this.vx - 2 * vn * nx;
    let vy = this.vy - 2 * vn * ny;
    // The spinning wall drags the ball a little (breaks the periodic billiard orbit).
    const g = this.gap(j);
    const th = Math.atan2(this.py, this.px);
    const rho = this.rhoTab[Math.min(7, j - this.k)];
    const tx = -Math.sin(th), ty = Math.cos(th);
    const wallV = g.w * rho;
    const vt = vx * tx + vy * ty;
    const dv = (wallV - vt) * 0.12;
    vx += tx * dv;
    vy += ty * dv;
    // Small deterministic jitter.
    const jit = this.prng.range(-0.08, 0.08);
    const cj = Math.cos(jit), sj = Math.sin(jit);
    [vx, vy] = [vx * cj - vy * sj, vx * sj + vy * cj];

    // Director "aim assist": the longer nothing breaks (or the further behind plan),
    // the more the rebound leans towards the innermost ring's gap. Circular billiards
    // are quasi-periodic, so without this the ball can miss the gap for 15+ seconds.
    if (this.phase === 'play' && this.wall < this.finaleAt) {
      const idle = this.wall - this.lastBreakWall;
      const behind = this.plannedDestroyed() - this.k;
      let w = clamp((idle - 1.2) / 3.5, 0, 1) * 0.8 + clamp(behind / 60, 0, 1) * 0.2;
      if (behind < -25) w = 0;
      if (w > 0) {
        const gk = this.gap(this.k);
        const gc = gk.c + (gk.r - gk.l) / 2, gw = gk.w;
        const R = 1 - this.b;
        let a = gc, ax = 0, ay = 0;
        for (let it = 0; it < 3; it++) {
          ax = Math.cos(a) * R;
          ay = Math.sin(a) * R;
          a = gc + gw * (Math.hypot(ax - this.px, ay - this.py) / sp);
        }
        // rotate the rebound towards the aim point by a fraction w of the angle between them
        const aim = Math.atan2(ay - this.py, ax - this.px);
        const cur = Math.atan2(vy, vx);
        const na = cur + wrapPi(aim - cur) * Math.min(1, w);
        const s0 = Math.hypot(vx, vy) || 1;
        vx = Math.cos(na) * s0;
        vy = Math.sin(na) * s0;
      }
    }
    // Never skim along the wall.
    let s = Math.hypot(vx, vy) || 1;
    let along = (vx * nx + vy * ny) / s;
    if (along < 0.28) {
      const k = 0.28 - along;
      vx += nx * k * s;
      vy += ny * k * s;
      s = Math.hypot(vx, vy);
    }
    this.vx = (vx / s) * sp;
    this.vy = (vy / s) * sp;
    const strength = clamp(-vn / sp, 0, 1);
    if (this.streak > 0) this.emit({ type: 'streakEnd', streak: this.streak });
    this.streak = 0;
    this.emit({ type: 'bounce', nx, ny, strength, ring: j, tip });

    const lockAt = this.lockTime();
    if (this.phase === 'play' && this.wall >= lockAt) {
      const th2 = this.timeToRing();
      const late = this.wall >= lockAt + 1.2;
      if (th2 >= 0.24 || (late && th2 >= 0.1)) {
        this.phase = 'lock';
        this.lockWall = this.wall;
        this.lock(th2 * 0.5, th2 * 0.3);
        this.emit({ type: 'lock' });
      }
    } else if (this.phase === 'play') {
      this.syncToBeat();
    } else if (this.phase === 'lock' || this.phase === 'finale') {
      // Safety net: something knocked the ball off the ray — realign quickly.
      const th2 = Math.max(0.02, this.timeToRing());
      this.lock(Math.min(0.12, th2 * 0.5), Math.min(0.06, th2 * 0.3));
    }
  }

  private collide(): boolean {
    const b = this.b;
    let guard = 0;
    for (let j = this.k; j < this.N && j < this.k + 6; j++) {
      if (++guard > 64) return false;
      const rho = this.rhoTab[j - this.k];
      const r = Math.hypot(this.px, this.py);
      if (r + b <= rho) return false;
      if (r < 1e-9) return false;
      const th = Math.atan2(this.py, this.px);
      const g = this.gap(j);
      const d = wrapPi(th - g.c);
      const cosA = (r * r + rho * rho - b * b) / (2 * r * rho);
      const alpha = Math.acos(clamp(cosA, -1, 1));
      if (d - alpha >= -g.l && d + alpha <= g.r) {
        // The ball slipped into the gap of the innermost ring: that ring breaks.
        if (j === this.k) {
          this.breakRing();
          if (this.phase === 'escaped') return false;
          j = this.k - 1; // re-check from the new innermost ring
        }
        continue;
      }
      if (d < -g.l || d > g.r) {
        // Centre is in front of solid ring: push back radially.
        const nx = -this.px / r, ny = -this.py / r;
        const target = rho - b;
        this.px = (this.px / r) * target;
        this.py = (this.py / r) * target;
        this.bounce(nx, ny, j, false);
        return true;
      }
      // Centre is inside the gap but the ball clips a gap edge (the tip).
      const edge = d + g.l < g.r - d ? g.c - g.l : g.c + g.r;
      const tx = Math.cos(edge) * rho, ty = Math.sin(edge) * rho;
      let dx = this.px - tx, dy = this.py - ty;
      let dist = Math.hypot(dx, dy);
      if (dist >= b) continue;
      if (dist < 1e-9) {
        dx = -this.px;
        dy = -this.py;
        dist = Math.hypot(dx, dy) || 1;
      }
      const nx = dx / dist, ny = dy / dist;
      this.px = tx + nx * b;
      this.py = ty + ny * b;
      this.bounce(nx, ny, j, true);
      return true;
    }
    return false;
  }

  private substep(h: number) {
    this.t += h;
    this.px += this.vx * h;
    this.py += this.vy * h;
    const r = Math.hypot(this.px, this.py);
    if (r >= 1) {
      const g = this.gap(this.k);
      const d = wrapPi(Math.atan2(this.py, this.px) - g.c);
      if (d >= -g.l && d <= g.r) {
        this.breakRing();
        if (this.phase === 'escaped') return;
      } else {
        const nx = -this.px / r, ny = -this.py / r;
        this.px = (this.px / r) * (1 - this.b);
        this.py = (this.py / r) * (1 - this.b);
        this.bounce(nx, ny, this.k, false);
      }
    }
    this.collide();
  }

  // ---------------------------------------------------------------- director

  /**
   * Beat sync: after a bounce, pick the ball speed so the next wall hit lands exactly on a
   * beat (or an off-beat 8th when the flight is too short), within 0.55x..1.8x normal speed.
   */
  private syncToBeat() {
    this.syncSpeed = 0;
    if (!this.cfg.beatSync || this.beats.length < 2) return;
    const base = this.cfg.ballSpeed;
    const sp = Math.hypot(this.vx, this.vy) || 1;
    const dist = this.timeToRing() * sp; // straight-line distance to the wall
    if (dist < 0.05) return;
    const tMin = this.wall + dist / (base * 1.8);
    const tMax = this.wall + dist / (base * 0.55);
    while (this.beatIdx < this.beats.length - 1 && this.beats[this.beatIdx + 1] < this.wall) this.beatIdx++;
    let best = 0, bestErr = Infinity;
    for (let i = this.beatIdx; i < this.beats.length && this.beats[i] <= tMax + 1; i++) {
      const b0 = this.beats[i];
      const b1 = i + 1 < this.beats.length ? this.beats[i + 1] : b0 + (b0 - this.beats[Math.max(0, i - 1)]);
      for (const [t, w] of [[b0, 0], [(b0 + b1) / 2, 0.35]] as const) {
        if (t < tMin || t > tMax) continue;
        const v = dist / (t - this.wall);
        const err = Math.abs(Math.log(v / base)) + w;
        if (err < bestErr) {
          bestErr = err;
          best = v;
        }
      }
    }
    if (best > 0) {
      this.syncSpeed = best;
      this.speed = best;
      this.vx = (this.vx / sp) * best;
      this.vy = (this.vy / sp) * best;
    }
  }

  /** Distance (local units) the ball must still travel to break every remaining ring. */
  private finaleDistance(): number {
    const r = Math.hypot(this.px, this.py);
    return Math.max(0.005, 1 - this.b - r) + Math.max(0, this.remaining - 1) * (1 - this.b) * (1 - 1 / this.q);
  }

  /**
   * When to start the lock. Normally escapeAt - finaleDuration - ~1s of slow-mo, but with
   * few rings left the run would be too short to *accelerate* through, so we start later.
   */
  private lockTime(): number {
    const a = 0.45;
    const v0 = this.cfg.ballSpeed;
    const need = Math.log(1 + (this.finaleDistance() * a) / v0) / a;
    return Math.max(INTRO + 1, this.cfg.escapeAt - Math.min(this.cfg.finaleDuration, need) - 1.05);
  }

  private startFinale() {
    this.phase = 'finale';
    this.finaleWall = this.wall;
    this.timeScale = 1;
    this.emit({ type: 'finale' });
    this.solveFinale();
  }

  /** Pick an exponential speed ramp that lands the escape exactly on cfg.escapeAt. */
  private solveFinale() {
    const T = Math.max(0.08, this.cfg.escapeAt - this.wall);
    const D = this.finaleDistance();
    const v0 = Math.max(0.5, Math.hypot(this.vx, this.vy));
    const f = (a: number) => (Math.abs(a) < 1e-6 ? v0 * T : (v0 * (Math.exp(a * T) - 1)) / a) - D;
    let lo = -3, hi = 8;
    if (f(lo) > 0) hi = lo;
    else if (f(hi) < 0) lo = hi;
    else
      for (let i = 0; i < 60; i++) {
        const m = (lo + hi) / 2;
        if (f(m) > 0) hi = m;
        else lo = m;
      }
    this.finaleA = (lo + hi) / 2;
    this.finaleV0 = v0;
    this.finaleSolveWall = this.wall;
  }

  private tick() {
    this.wall = this.ticks * TICK;
    if (this.phase === 'intro') {
      this.t += TICK;
      if (this.wall >= INTRO) {
        this.phase = 'play';
        this.syncToBeat();
      }
      return;
    }

    if (this.phase === 'lock') {
      const u = clamp((this.wall - this.lockWall) / 0.12, 0, 1);
      this.timeScale = 1 + (SLOWMO - 1) * u;
    } else {
      this.timeScale = 1;
    }
    const dt = TICK * this.timeScale;

    if (this.phase !== 'escaped') {
      const base = this.cfg.ballSpeed;
      if (this.phase === 'finale') {
        if (this.wall - this.finaleSolveWall > 0.1 && this.cfg.escapeAt - this.wall > 0.12) this.solveFinale();
        this.speed = this.finaleV0 * Math.exp(this.finaleA * (this.wall - this.finaleSolveWall));
        this.speed = clamp(this.speed, base * 0.5, 2500);
      } else {
        if (this.syncSpeed > 0 && this.streak === 0 && this.phase === 'play') {
          this.speed = this.syncSpeed;
        } else {
          const target = base * (1 + (0.7 * Math.min(this.streak, 60)) / 60);
          this.speed += (target - this.speed) * (1 - Math.exp(-dt * 7));
        }
      }
      const sp = Math.hypot(this.vx, this.vy) || 1;
      this.vx = (this.vx / sp) * this.speed;
      this.vy = (this.vy / sp) * this.speed;
      const n = Math.max(1, Math.ceil((this.speed * dt) / MAX_STEP));
      const h = dt / n;
      for (let i = 0; i < n; i++) {
        this.substep(h);
        if (this.escaped) break;
      }
    } else {
      this.t += dt;
    }

    // Camera: chase the innermost ring, but never lag more than CAM_LAG_MAX rings
    // (that lag is what makes the ball appear *outside* the hole during a streak).
    const target = this.phase === 'escaped' ? this.N : this.k;
    this.camK += (target - this.camK) * (1 - Math.exp(-11 * dt));
    if (this.phase !== 'escaped' && this.camK < this.k - CAM_LAG_MAX) this.camK = this.k - CAM_LAG_MAX;

    // Audio: muffled while the ball is inside the main area, open once it gets out.
    let open: number;
    if (this.phase === 'finale' || this.phase === 'escaped') open = 1;
    else open = smoothstep(0.99, 1.05, this.viewRadius);
    const tau = open > this.openness ? 0.035 : 0.22;
    this.openness += (open - this.openness) * (1 - Math.exp(-TICK / tau));
  }

  /** Advance to a video time. Integer tick count => deterministic regardless of chunking. */
  advanceTo(wall: number) {
    const target = Math.round(wall / TICK);
    while (this.ticks < target) {
      this.ticks++;
      this.tick();
    }
  }

  drainEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }
}
