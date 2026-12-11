import type { Config } from './config';
import { totalFrames } from './config';
import { Sim, type SimEvent } from './sim';
import type { Timeline } from './audio/mix';

/** Run the whole simulation once (no drawing) to get audio automation + events. */
export function precompute(cfg: Config, beats?: ArrayLike<number>): Timeline {
  const frames = totalFrames(cfg);
  const sim = new Sim(cfg, { beats });
  const openness = new Float32Array(frames + 1);
  const events: SimEvent[] = [];
  for (let f = 0; f <= frames; f++) {
    sim.advanceTo(f / cfg.fps);
    openness[f] = sim.openness;
    for (const e of sim.drainEvents()) events.push(e);
  }
  return { openness, events, escapeWall: sim.escapeWall };
}
