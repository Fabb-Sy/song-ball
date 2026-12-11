/**
 * Render a finished TikTok-ready MP4 (1080x1920, 60 fps, H.264 + AAC).
 *
 *   npm run render -- --seed 7 --out out/ball.mp4
 *   npm run render -- --song never-mine --out out/ball.mp4            (public/songs/never-mine/audio.mp3)
 *   npm run render -- --song path/to/track.mp3 --drop 52.3 --escape 40
 *
 * --song   a slug in public/songs/ or any audio file ffmpeg can read. Omit for the demo track.
 * --drop   song time (s) where the escape lands. Default: meta.json "drop", else the detected chorus.
 * Every Config field can be passed as a flag: --rings 5000 --theme sunset --hook "..." etc.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DEFAULT_CONFIG, totalDuration, totalFrames, type Config } from '../src/core/config';
import { Sim } from '../src/core/sim';
import { Renderer } from '../src/core/render';
import { precompute } from '../src/core/timeline';
import { mixAudio, SAMPLE_RATE } from '../src/core/audio/mix';
import { demoSong } from '../src/core/audio/demoSong';
import { makeCanvas } from './node-canvas';
import { parseArgs, applyArgs } from './args';
import { prepareSong, fmtTime } from './songs';

const args = parseArgs(process.argv.slice(2));
const cfg: Config = applyArgs({ ...DEFAULT_CONFIG }, args);
const out = resolve(String(args.out ?? `out/song-ball-seed${cfg.seed}.mp4`));
const songArg = typeof args.song === 'string' ? args.song : null;
mkdirSync(dirname(out), { recursive: true });

async function main() {
  const t0 = performance.now();
  const frames = totalFrames(cfg);
  console.log(`song-ball: seed=${cfg.seed} rings=${cfg.rings} escape@${cfg.escapeAt}s  ${cfg.width}x${cfg.height}@${cfg.fps}  ${frames} frames`);

  // 1) song: decode, analyse (cached), pick the drop
  let beats: number[] = [];
  let song;
  let songLabel = 'lagu demo';
  if (songArg) {
    const s = prepareSong(songArg, cfg, args.drop !== undefined ? Number(args.drop) : undefined);
    song = s.pcm;
    beats = cfg.beatSync ? s.beats : [];
    songLabel = s.meta.title ?? songArg;
    console.log(
      `  lagu: ${s.path}\n  ${s.analysis.bpm.toFixed(1)} BPM · drop/escape di ${fmtTime(s.drop)} (${s.source}) · potongan ${fmtTime(Math.max(0, cfg.songOffset))} – ${fmtTime(cfg.songOffset + totalDuration(cfg))}`,
    );
    if (cfg.songOffset < 0) console.warn(`  ! drop terlalu awal: ${(-cfg.songOffset).toFixed(1)}s pertama video tanpa musik`);
  } else {
    song = demoSong(totalDuration(cfg) + 1, cfg.escapeAt, SAMPLE_RATE);
    cfg.songOffset = 0;
  }

  // 2) simulate once for audio automation
  const tl = precompute(cfg, beats);
  console.log(`  simulated, escape at ${tl.escapeWall.toFixed(2)}s${beats.length ? ' · pantulan sinkron beat' : ''}`);

  // 3) audio
  const mix = mixAudio(cfg, song, tl);
  const inter = new Float32Array(mix.L.length * 2);
  for (let i = 0; i < mix.L.length; i++) {
    inter[2 * i] = mix.L[i];
    inter[2 * i + 1] = mix.R[i];
  }
  const audioFile = join(tmpdir(), `song-ball-${process.pid}.f32`);
  writeFileSync(audioFile, Buffer.from(inter.buffer));
  console.log(`  audio mixed (${songLabel}, target ${cfg.targetLufs} LUFS)`);

  // 3) video -> ffmpeg
  const ff = spawn(
    'ffmpeg',
    [
      '-v', 'error', '-y',
      '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${cfg.width}x${cfg.height}`, '-r', String(cfg.fps), '-i', '-',
      '-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', '2', '-i', audioFile,
      '-map', '0:v', '-map', '1:a',
      '-c:v', 'libx264', '-preset', String(args.preset ?? 'medium'), '-crf', String(args.crf ?? 16),
      '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-g', String(cfg.fps * 2),
      '-c:a', 'aac', '-b:a', '256k',
      '-movflags', '+faststart', '-shortest', out,
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  );
  const done = new Promise<number>((res) => ff.on('close', (code) => res(code ?? 1)));

  const { canvas, ctx } = makeCanvas(cfg.width, cfg.height);
  const sim = new Sim(cfg, { beats });
  const r = new Renderer(ctx, cfg, sim);
  const write = (b: Buffer) => new Promise<void>((res) => (ff.stdin.write(b) ? res() : ff.stdin.once('drain', () => res())));
  let lastLog = 0;
  for (let f = 0; f < frames; f++) {
    sim.advanceTo(f / cfg.fps);
    r.onEvents(sim.drainEvents());
    r.draw();
    await write((canvas as any).data());
    const now = performance.now();
    if (now - lastLog > 2000) {
      lastLog = now;
      process.stdout.write(`\r  rendering ${((100 * f) / frames).toFixed(0)}%   `);
    }
  }
  ff.stdin.end();
  const code = await done;
  rmSync(audioFile, { force: true });
  if (code !== 0) throw new Error(`ffmpeg exited with ${code}`);
  writeFileSync(out.replace(/\.mp4$/i, '') + '.json', JSON.stringify({ ...cfg, song: songArg }, null, 2));
  console.log(`\r  done in ${((performance.now() - t0) / 1000).toFixed(1)}s -> ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
