/**
 * Fast headless sanity sweep: simulate many seeds (no drawing) and report pacing.
 *   npx tsx scripts/check.ts --seeds 1-20 --rings 3000 --escape 38
 */
import { Sim } from '../src/core/sim';
import { DEFAULT_CONFIG, totalDuration, type Config } from '../src/core/config';
import { parseArgs, applyArgs } from './args';
import { prepareSong, fmtTime } from './songs';

const args = parseArgs(process.argv.slice(2));
const base: Config = applyArgs({ ...DEFAULT_CONFIG }, args);
const [a, b] = String(args.seeds ?? '1-10').split('-').map(Number);
let beats: number[] = [];
if (typeof args.song === 'string') {
  const s = prepareSong(args.song, base, args.drop !== undefined ? Number(args.drop) : undefined);
  beats = base.beatSync ? s.beats : [];
  console.log(`${s.path}: ${s.analysis.bpm.toFixed(1)} BPM, escape di lagu ${fmtTime(s.drop)} (${s.source})`);
}
const offBeat = (t: number) => {
  let m = Infinity;
  for (const bt of beats) m = Math.min(m, Math.abs(bt - t));
  return m;
};
for (let seed = a; seed <= (b ?? a); seed++) {
  const cfg = { ...base, seed };
  const s = new Sim(cfg, { beats });
  const offs: number[] = [];
  let bounces = 0, maxStreak = 0, longestIdle = 0, lastBreak = 0, preFinale = 0;
  let lock = Infinity, escape = -1;
  for (let f = 0; f <= Math.round(totalDuration(cfg) * cfg.fps); f++) {
    s.advanceTo(f / cfg.fps);
    for (const e of s.drainEvents()) {
      if (e.type === 'bounce') {
        bounces++;
        if (beats.length && e.wall < lock) offs.push(offBeat(e.wall));
      }
      if (e.type === 'ring' && lock === Infinity) {
        longestIdle = Math.max(longestIdle, e.wall - lastBreak);
        lastBreak = e.wall;
        preFinale++;
      }
      if (e.type === 'streakEnd') maxStreak = Math.max(maxStreak, e.streak ?? 0);
      if (e.type === 'lock') lock = e.wall;
      if (e.type === 'escape') escape = e.wall;
    }
  }
  const onBeat = offs.length ? ` on-beat(<20ms)=${((100 * offs.filter((o) => o < 0.02).length) / offs.length).toFixed(0)}%` : '';
  console.log(
    `seed ${String(seed).padStart(3)}  broken-before-finale=${String(preFinale).padStart(4)}  bounces=${bounces}  best-streak=${maxStreak}  longest-idle=${longestIdle.toFixed(1)}s  lock=${lock.toFixed(2)}  escape=${escape.toFixed(2)}${onBeat}`,
  );
}
