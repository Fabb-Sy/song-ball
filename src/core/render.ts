import type { Config } from './config';
import { hookText } from './config';
import type { Sim, SimEvent } from './sim';
import { INTRO } from './sim';
import { getTheme, RingRamp, type Theme } from './palette';
import { Rng, TAU, clamp, easeOutCubic, easeOutBack, smoothstep } from './rng';

/** Minimal 2D context surface shared by the browser canvas and @napi-rs/canvas. */
export type Ctx = CanvasRenderingContext2D;

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  color: string;
  kind: 0 | 1 | 2; // 0 impact dot, 1 confetti, 2 ring chip
  rot: number;
  vr: number;
  drag: number;
  g: number;
}

interface Fade {
  ring: number;
  t: number;
  a0: number;
  a1: number;
}

interface Flash {
  ring: number;
  ang: number;
  t: number;
  s: number;
}

const FONT = 'Montserrat';
const MAX_PARTICLES = 1400;

export class Renderer {
  readonly W: number;
  readonly H: number;
  readonly S: number;
  readonly cx: number;
  readonly cy: number;
  readonly R: number;
  readonly maxR: number;
  theme: Theme;
  ramp: RingRamp;

  private parts: Particle[] = [];
  private fades: Fade[] = [];
  private flashes: Flash[] = [];
  private rng: Rng;
  private lastWall = 0;
  private counterPulse = 0;
  private shown = -1;
  private streakShow = 0;
  private streakShowT = -10;
  private lockT = -1;
  private finaleT = -1;
  private escapeT = -1;
  private shake = 0;
  private trail: { x: number; y: number }[] = [];
  private bg: CanvasGradient | null = null;
  private vignette: CanvasGradient | null = null;
  private band: CanvasGradient | null = null;
  private hook: string[];
  private beatI = 0;
  private beat = 0;

  constructor(private ctx: Ctx, private cfg: Config, private sim: Sim) {
    this.W = cfg.width;
    this.H = cfg.height;
    this.S = this.W / 1080;
    this.cx = this.W / 2;
    this.cy = this.H * 0.54;
    this.R = this.W * 0.185;
    this.maxR = Math.hypot(Math.max(this.cx, this.W - this.cx), Math.max(this.cy, this.H - this.cy)) + 30 * this.S;
    this.theme = getTheme(cfg.theme);
    this.ramp = new RingRamp(this.theme);
    this.rng = new Rng(cfg.seed * 31 + 5);
    this.hook = hookText(cfg).split('\n').filter((l) => l.trim().length);
  }

  // ------------------------------------------------------------ helpers

  /** Screen pixels per local unit for things measured relative to ring k. */
  private scaleFor(k: number, zoom: number): number {
    return this.R * zoom * this.sim.ringScale(k);
  }

  private zoom(wall: number): number {
    let z = 1;
    if (this.lockT >= 0) {
      const u = smoothstep(0, 0.9, wall - this.lockT);
      const back = this.finaleT >= 0 ? smoothstep(0, 0.6, wall - this.finaleT) : 0;
      z *= 1 + 0.07 * u * (1 - back);
    }
    return z;
  }

  private spawn(p: Partial<Particle> & { x: number; y: number }) {
    if (this.parts.length >= MAX_PARTICLES) this.parts.shift();
    this.parts.push({
      vx: 0, vy: 0, age: 0, life: 0.5, size: 3, color: '#000', kind: 0, rot: 0, vr: 0, drag: 3, g: 0,
      ...p,
    } as Particle);
  }

  // ------------------------------------------------------------ events

  onEvents(events: SimEvent[]) {
    const sim = this.sim;
    const z = this.zoom(sim.wall);
    let chipsThisFrame = 0;
    for (const e of events) {
      // Events replayed during a seek/fast-forward only update state, no particle bursts.
      const fresh = sim.wall - e.wall < 0.5;
      const sc = this.scaleFor(e.k, z);
      const bx = this.cx + e.x * sc;
      const by = this.cy + e.y * sc;
      if (e.type === 'bounce') {
        const nx = e.nx ?? 0, ny = e.ny ?? 0;
        const cxp = bx - nx * this.cfg.ballRadius * sc;
        const cyp = by - ny * this.cfg.ballRadius * sc;
        const n = fresh ? 5 + Math.round((e.strength ?? 0.5) * 6) : 0;
        for (let i = 0; i < n; i++) {
          const a = Math.atan2(ny, nx) + this.rng.range(-1.1, 1.1);
          const v = this.rng.range(120, 420) * this.S * (0.5 + (e.strength ?? 0.5));
          this.spawn({
            x: cxp, y: cyp, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
            life: this.rng.range(0.25, 0.5), size: this.rng.range(2.2, 4.6) * this.S,
            color: this.theme.ball, kind: 0, drag: 5,
          });
        }
        this.flashes.push({ ring: e.ring ?? e.k, ang: Math.atan2(-ny, -nx), t: e.wall, s: e.strength ?? 0.5 });
        if (this.flashes.length > 12) this.flashes.shift();
        this.shake = Math.max(this.shake, (e.strength ?? 0) * 3 * this.S);
      } else if (e.type === 'ring') {
        this.fades.push({ ring: e.ring!, t: e.wall, a0: e.a0!, a1: e.a1! });
        if (this.fades.length > 70) this.fades.shift();
        this.counterPulse = 1;
        const streak = e.streak ?? 1;
        const p = streak < 25 ? 1 : 0.06;
        if (fresh && chipsThisFrame < 14 && this.rng.next() < p) {
          chipsThisFrame++;
          const nChips = streak < 25 ? 3 : 1;
          const th = Math.atan2(e.y, e.x);
          for (let i = 0; i < nChips; i++) {
            const a = th + this.rng.range(-0.9, 0.9);
            const v = this.rng.range(150, 520) * this.S;
            this.spawn({
              x: bx, y: by, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
              life: this.rng.range(0.4, 0.8), size: this.rng.range(3, 7) * this.S,
              color: this.ramp.css(e.ring!), kind: 2, rot: this.rng.range(0, TAU),
              vr: this.rng.range(-12, 12), drag: 2.5,
            });
          }
        }
      } else if (e.type === 'streakEnd') {
        if ((e.streak ?? 0) >= 3) {
          this.streakShow = e.streak!;
          this.streakShowT = e.wall;
        }
      } else if (e.type === 'lock') {
        this.lockT = e.wall;
      } else if (e.type === 'finale') {
        this.finaleT = e.wall;
        this.shake = Math.max(this.shake, 6 * this.S);
      } else if (e.type === 'escape') {
        this.escapeT = e.wall;
        this.shake = 14 * this.S;
        const cols = this.theme.confetti;
        for (let i = 0; i < (fresh ? 720 : 0); i++) {
          const a = this.rng.range(0, TAU);
          const v = Math.pow(this.rng.next(), 0.6) * 2600 * this.S + 200 * this.S;
          this.spawn({
            x: bx, y: by, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
            life: this.rng.range(1.6, 3.4), size: this.rng.range(5, 17) * this.S,
            color: cols[i % cols.length], kind: 1, drag: 2.1, g: 420 * this.S,
            rot: this.rng.range(0, TAU), vr: this.rng.range(-8, 8),
          });
        }
      }
    }
  }

  // ------------------------------------------------------------ drawing

  draw() {
    const ctx = this.ctx;
    const sim = this.sim;
    const wall = sim.wall;
    const dt = clamp(wall - this.lastWall, 0, 0.1);
    this.lastWall = wall;
    const W = this.W, H = this.H, S = this.S;
    const z = this.zoom(wall);

    // ---- background
    if (!this.bg) {
      this.bg = ctx.createLinearGradient(0, 0, 0, H);
      this.bg.addColorStop(0, this.theme.bgTop);
      this.bg.addColorStop(1, this.theme.bgBottom);
      this.vignette = ctx.createRadialGradient(this.cx, this.cy, this.R * 1.5, this.cx, this.cy, this.maxR);
      this.vignette.addColorStop(0, 'rgba(90,70,120,0)');
      this.vignette.addColorStop(1, 'rgba(90,70,120,0.10)');
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, W, H);

    // ---- camera shake
    this.shake *= Math.exp(-dt * 9);
    const sx = this.shake > 0.3 ? this.rng.range(-1, 1) * this.shake : 0;
    const sy = this.shake > 0.3 ? this.rng.range(-1, 1) * this.shake : 0;
    ctx.translate(sx, sy);

    const cx = this.cx, cy = this.cy;
    const lw0 = 0.44 * (sim.q - 1);
    const intro = clamp(wall / INTRO, 0, 1);

    // beat pulse (only with an analysed song): rings thicken a touch on every beat
    const beats = sim.beats;
    this.beat = 0;
    if (beats.length) {
      const prevI = this.beatI;
      while (this.beatI < beats.length - 1 && beats[this.beatI + 1] <= wall) this.beatI++;
      const age = wall - beats[this.beatI];
      if (age >= 0) this.beat = Math.exp(-age * 13);
      // after the escape: a little confetti rain on every beat while the chorus plays
      if (this.escapeT >= 0 && wall - this.escapeT > 0.4 && this.beatI !== prevI && age >= 0 && age < 0.1) {
        const cols = this.theme.confetti;
        for (let i = 0; i < 16; i++) {
          this.spawn({
            x: this.rng.range(0, W), y: -20 * S, vx: this.rng.range(-60, 60) * S, vy: this.rng.range(150, 420) * S,
            life: this.rng.range(2.5, 4), size: this.rng.range(5, 13) * S, color: cols[(this.beatI + i) % cols.length],
            kind: 1, drag: 0.6, g: 260 * S, rot: this.rng.range(0, TAU), vr: this.rng.range(-6, 6),
          });
        }
      }
    }
    const lwBeat = 1 + 0.22 * this.beat;

    // ---- rings
    ctx.lineCap = 'butt';
    if (sim.phase !== 'escaped') {
      for (let j = sim.k; j < sim.N; j++) {
        const Rs = this.R * z * sim.ringScale(j);
        if (Rs > this.maxR) break;
        if (Rs < 1.5) continue;
        let alpha = 1;
        let Rr = Rs;
        if (intro < 1) {
          // Rings sweep in from the outside during the intro.
          const order = 1 - (j - sim.k) / 75;
          const u = clamp((intro * 1.35 - order * 0.9) / 0.45, 0, 1);
          alpha = easeOutCubic(u);
          Rr = Rs * (1 + 0.25 * (1 - easeOutCubic(u)));
          if (alpha <= 0.01) continue;
        }
        const g = sim.gap(j);
        const a0 = g.c + g.r;
        const a1 = g.c - g.l + TAU;
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = this.ramp.css(j);
        ctx.lineWidth = Math.max(1.1 * S, lw0 * Rr * lwBeat);
        ctx.beginPath();
        ctx.arc(cx, cy, Rr, a0, a1);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // ---- impact flashes: a soft bright arc on the ring that was hit
    for (const f of this.flashes) {
      const age = wall - f.t;
      if (age > 0.35 || f.ring < sim.k) continue;
      const e = age / 0.35;
      const Rs = this.R * z * sim.ringScale(f.ring);
      const span = 0.35 + 0.25 * f.s;
      ctx.globalAlpha = (1 - e) * (0.5 + 0.5 * f.s);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(2 * S, lw0 * Rs * 1.6);
      ctx.beginPath();
      ctx.arc(cx, cy, Rs, f.ang - span * (1 - e * 0.5), f.ang + span * (1 - e * 0.5));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // ---- broken rings shatter outwards
    const fadeLife = sim.phase === 'finale' ? 0.13 : 0.32;
    const fadeAlpha = sim.phase === 'finale' ? 0.45 : 0.95;
    for (const f of this.fades) {
      const age = wall - f.t;
      if (age > fadeLife) continue;
      const e = easeOutCubic(age / fadeLife);
      const Rs = this.R * z * sim.ringScale(f.ring) * (1 + 0.22 * e);
      if (Rs > this.maxR) continue;
      const lw = Math.max(1 * S, lw0 * Rs * (1 - 0.6 * e));
      ctx.globalAlpha = (1 - e) * (1 - e) * fadeAlpha;
      ctx.strokeStyle = this.ramp.css(f.ring);
      ctx.lineWidth = lw;
      const seg = Rs * 0.16;
      ctx.setLineDash([seg * (1 - 0.65 * e), seg * (0.12 + 0.9 * e)]);
      ctx.lineDashOffset = f.ring * 13.7;
      ctx.beginPath();
      ctx.arc(cx, cy, Rs, f.a0, f.a1);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // ---- counter (sits under the ball)
    this.drawCounter(wall, dt, intro);

    // ---- ball
    if (sim.phase !== 'escaped' || wall - sim.escapeWall < 0.06) this.drawBall(wall, z);

    // ---- particles
    this.drawParticles(dt);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.vignette) {
      ctx.fillStyle = this.vignette;
      ctx.fillRect(0, 0, W, H);
    }

    // ---- soft band behind the hook so it always reads
    if (this.hook.length) {
      if (!this.band) {
        this.band = ctx.createLinearGradient(0, 0, 0, H * 0.27);
        this.band.addColorStop(0, this.theme.bgTop);
        this.band.addColorStop(0.62, this.theme.bgTop);
        this.band.addColorStop(1, 'rgba(255,255,255,0)');
      }
      ctx.fillStyle = this.band;
      ctx.fillRect(0, 0, W, H * 0.27);
    }

    // ---- hook text
    this.drawHook(wall);

    // ---- escape
    if (this.escapeT >= 0) this.drawEscape(wall);
  }

  private drawBall(wall: number, z: number) {
    const ctx = this.ctx;
    const sim = this.sim;
    const sc = this.scaleFor(sim.k, z);
    const x = this.cx + sim.px * sc;
    const y = this.cy + sim.py * sc;
    const r = Math.max(4 * this.S, this.cfg.ballRadius * sc);
    const sp = Math.hypot(sim.vx, sim.vy) || 1;
    const ux = sim.vx / sp, uy = sim.vy / sp;

    // trail of recent screen positions
    this.trail.push({ x, y });
    if (this.trail.length > 9) this.trail.shift();
    for (let i = 0; i < this.trail.length - 1; i++) {
      const p = this.trail[i];
      const u = (i + 1) / this.trail.length;
      ctx.globalAlpha = 0.16 * u;
      ctx.fillStyle = this.theme.ball;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * (0.35 + 0.6 * u), 0, TAU);
      ctx.fill();
    }

    // speed tail (mostly visible in the finale, when the ball is pinned on screen)
    const tail = clamp((sp - this.cfg.ballSpeed * 1.4) / 30, 0, 1) * this.R * 1.3;
    if (tail > 2) {
      const grad = ctx.createLinearGradient(x, y, x - ux * tail, y - uy * tail);
      grad.addColorStop(0, 'rgba(70,63,79,0.35)');
      grad.addColorStop(1, 'rgba(70,63,79,0)');
      ctx.globalAlpha = 1;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(x + uy * r * 0.9, y - ux * r * 0.9);
      ctx.lineTo(x - ux * tail, y - uy * tail);
      ctx.lineTo(x - uy * r * 0.9, y + ux * r * 0.9);
      ctx.closePath();
      ctx.fill();
    }

    // halo while streaking / in the finale (reference look)
    const streaking = sim.streak >= 3 || sim.phase === 'finale';
    if (streaking || sim.phase === 'lock') {
      const pulse = 1 + 0.08 * Math.sin(wall * 30);
      ctx.globalAlpha = sim.phase === 'lock' ? 0.55 : 0.85;
      ctx.fillStyle = this.theme.ballHalo;
      ctx.beginPath();
      ctx.arc(x, y, r * 2.05 * pulse, 0, TAU);
      ctx.fill();
    }

    ctx.globalAlpha = 1;
    ctx.save();
    ctx.shadowColor = 'rgba(60,40,80,0.28)';
    ctx.shadowBlur = 10 * this.S;
    ctx.shadowOffsetY = 3 * this.S;
    ctx.fillStyle = this.theme.ball;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    ctx.restore();
    // specular
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x - r * 0.32, y - r * 0.32, r * 0.3, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  private drawCounter(wall: number, dt: number, intro: number) {
    const ctx = this.ctx;
    const sim = this.sim;
    let value = sim.remaining;
    if (intro < 1) value = Math.round(sim.N * easeOutCubic(intro));
    if (value !== this.shown) this.shown = value;
    this.counterPulse *= Math.exp(-dt * 10);
    const fadeOut = this.escapeT >= 0 ? 1 - smoothstep(0, 0.25, wall - this.escapeT) : 1;
    if (fadeOut <= 0) return;
    const pulse = 1 + 0.07 * Math.min(1, this.counterPulse) + 0.025 * this.beat;
    const size = this.R * 0.56 * pulse;
    ctx.save();
    ctx.globalAlpha = fadeOut;
    ctx.translate(this.cx, this.cy);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${size.toFixed(1)}px ${FONT}`;
    ctx.fillStyle = this.theme.counterShadow;
    const txt = value.toLocaleString('en-US');
    ctx.fillText(txt, 0, 3 * this.S);
    ctx.fillStyle = this.theme.counter;
    ctx.fillText(txt, 0, 0);

    // streak label
    let streak = 0;
    let a = 0;
    if (sim.streak >= 3 && sim.phase !== 'escaped') {
      streak = sim.streak;
      a = 1;
    } else if (wall - this.streakShowT < 0.9) {
      streak = this.streakShow;
      a = 1 - smoothstep(0.35, 0.9, wall - this.streakShowT);
    }
    if (streak >= 3 && a > 0) {
      ctx.globalAlpha = a * fadeOut;
      ctx.font = `800 ${(this.R * 0.13).toFixed(1)}px ${FONT}`;
      ctx.fillStyle = 'rgba(150,138,170,0.9)';
      ctx.fillText(`STREAK x${streak}`, 0, this.R * 0.42);
    }
    ctx.restore();
  }

  private drawParticles(dt: number) {
    const ctx = this.ctx;
    const out: Particle[] = [];
    for (const p of this.parts) {
      p.age += dt;
      if (p.age >= p.life) continue;
      const d = Math.exp(-p.drag * dt);
      p.vx *= d;
      p.vy = p.vy * d + p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      out.push(p);
      const u = p.age / p.life;
      if (p.kind === 0) {
        ctx.globalAlpha = (1 - u) * 0.85;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (1 - 0.5 * u), 0, TAU);
        ctx.fill();
      } else if (p.kind === 2) {
        ctx.globalAlpha = (1 - u) * 0.9;
        ctx.fillStyle = p.color;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillRect(-p.size, -p.size * 0.3, p.size * 2, p.size * 0.6);
        ctx.restore();
      } else {
        ctx.globalAlpha = u < 0.75 ? 0.95 : (1 - u) / 0.25 * 0.95;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        const squish = 0.55 + 0.45 * Math.abs(Math.cos(p.rot));
        ctx.ellipse(p.x, p.y, p.size, p.size * squish, p.rot * 0.3, 0, TAU);
        ctx.fill();
      }
    }
    this.parts = out;
    ctx.globalAlpha = 1;
  }

  private drawHook(wall: number) {
    if (!this.hook.length) return;
    const ctx = this.ctx;
    const S = this.S;
    const a = smoothstep(0.05, 0.45, wall) * (this.escapeT >= 0 ? 1 - smoothstep(0, 0.4, wall - this.escapeT) : 1);
    if (a <= 0) return;
    const size = 70 * S;
    const lineH = size * 1.12;
    const top = this.H * 0.085;
    const rise = (1 - easeOutCubic(clamp(wall / 0.5, 0, 1))) * 30 * S;
    ctx.save();
    ctx.globalAlpha = a;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = `900 ${size}px ${FONT}`;
    ctx.lineJoin = 'round';
    this.hook.forEach((line, i) => {
      const y = top + i * lineH + rise;
      ctx.lineWidth = 14 * S;
      ctx.strokeStyle = this.theme.hookShadow;
      ctx.strokeText(line, this.cx, y);
      ctx.fillStyle = this.theme.hook;
      ctx.fillText(line, this.cx, y);
    });
    ctx.restore();
  }

  private drawEscape(wall: number) {
    const ctx = this.ctx;
    const S = this.S;
    const age = wall - this.escapeT;
    // white flash
    if (age < 0.35) {
      ctx.globalAlpha = (1 - age / 0.35) * 0.85;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, this.W, this.H);
      ctx.globalAlpha = 1;
    }
    const u = clamp(age / 0.55, 0, 1);
    const scale = easeOutBack(u, 2.2) * (1 + 0.015 * Math.sin(age * 5) + (u >= 1 ? 0.045 * this.beat : 0));
    if (scale <= 0.01) return;
    const size = 132 * S;
    ctx.save();
    ctx.translate(this.cx, this.cy - this.R * 0.15);
    ctx.rotate(-0.05 * (1 - u) + 0.012 * Math.sin(age * 3.2));
    ctx.scale(scale, scale);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${size}px ${FONT}`;
    ctx.lineJoin = 'round';
    ctx.fillStyle = 'rgba(80,60,110,0.18)';
    ctx.fillText('ESCAPED!', 0, 10 * S);
    ctx.lineWidth = 22 * S;
    ctx.strokeStyle = this.theme.escapedStroke;
    ctx.strokeText('ESCAPED!', 0, 0);
    ctx.fillStyle = this.theme.escapedFill;
    ctx.fillText('ESCAPED!', 0, 0);
    const sub = smoothstep(0.35, 0.8, age);
    if (sub > 0) {
      ctx.globalAlpha = sub;
      ctx.font = `800 ${46 * S}px ${FONT}`;
      ctx.fillStyle = this.theme.hook;
      ctx.fillText(`${this.sim.N.toLocaleString('en-US')} rings · ${this.cfg.escapeAt.toFixed(1)}s`, 0, size * 0.78);
    }
    ctx.restore();
  }
}

