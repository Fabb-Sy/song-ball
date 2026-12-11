/**
 * Render a few still frames to PNG for a quick look without encoding a video.
 *   npx tsx scripts/stills.ts --seed 7 --at 0.5,10,33,36,38.3 --out stills
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Sim } from '../src/core/sim';
import { Renderer } from '../src/core/render';
import { DEFAULT_CONFIG, type Config } from '../src/core/config';
import { makeCanvas } from './node-canvas';
import { parseArgs, applyArgs } from './args';
import { prepareSong } from './songs';

const args = parseArgs(process.argv.slice(2));
const cfg: Config = applyArgs({ ...DEFAULT_CONFIG }, args);
const times = String(args.at ?? '0.5,5,20,36,38.4').split(',').map(Number).sort((a, b) => a - b);
const out = String(args.out ?? 'stills');
mkdirSync(out, { recursive: true });

const { canvas, ctx } = makeCanvas(cfg.width, cfg.height);
const beats =
  typeof args.song === 'string' && cfg.beatSync
    ? prepareSong(args.song, cfg, args.drop !== undefined ? Number(args.drop) : undefined).beats
    : [];
const sim = new Sim(cfg, { beats });
const r = new Renderer(ctx, cfg, sim);
const last = Math.round(times[times.length - 1] * cfg.fps);
let ti = 0;
const t0 = performance.now();
for (let f = 0; f <= last; f++) {
  sim.advanceTo(f / cfg.fps);
  r.onEvents(sim.drainEvents());
  r.draw();
  while (ti < times.length && Math.round(times[ti] * cfg.fps) === f) {
    const file = join(out, `t${times[ti].toFixed(2)}.png`);
    writeFileSync(file, (canvas as any).toBuffer('image/png'));
    console.log('wrote', file);
    ti++;
  }
}
console.log(`${((performance.now() - t0) / (last + 1)).toFixed(2)} ms/frame`);
