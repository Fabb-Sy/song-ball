/**
 * Analyse a song: BPM, beats, bars and chorus ("reff") candidates.
 *   npm run analyze -- never-mine
 *   npm run analyze -- path/to/song.mp3 --escape 38 --outro 4
 */
import { recommendDrop } from '../src/core/audio/analyze';
import { DEFAULT_CONFIG } from '../src/core/config';
import { decodeSong, resolveSong, fmtTime, loadAnalysis } from './songs';
import { parseArgs } from './args';

const argv = process.argv.slice(2);
const args = parseArgs(argv);
const name = argv.find((a) => !a.startsWith('--') && !argv[argv.indexOf(a) - 1]?.startsWith('--')) ?? 'never-mine';
const escapeAt = Number(args.escape ?? args.escapeAt ?? DEFAULT_CONFIG.escapeAt);
const outro = Number(args.outro ?? DEFAULT_CONFIG.outro);

const path = resolveSong(name);
const t0 = performance.now();
const pcm = decodeSong(path);
const a = loadAnalysis(path, pcm); // cached in analysis.json next to the audio
console.log(`${path}\n  durasi ${fmtTime(a.duration)} · ${a.bpm.toFixed(1)} BPM · ${a.beats.length} beat · ${a.downbeats.length} bar · ${a.lufs.toFixed(1)} LUFS · ${(performance.now() - t0).toFixed(0)} ms`);
console.log('\n  Kandidat reff (skor tertinggi dulu):');
for (const c of a.chorus)
  console.log(`   ${fmtTime(c.start)} – ${fmtTime(c.end)}  skor ${c.score.toFixed(2)}  level ${c.level.toFixed(1)}dB  naik-bar +${c.lift.toFixed(1)}dB  hentakan +${c.hit.toFixed(1)}dB  repetisi ${(c.repeat * 100).toFixed(0)}%`);
const rec = recommendDrop(a, escapeAt, outro);
if (rec) console.log(`\n  Rekomendasi: escape di ${fmtTime(rec.start)} → video memakai lagu ${fmtTime(Math.max(0, rec.start - escapeAt))} – ${fmtTime(rec.start + outro)}`);

if (args.bars) {
  console.log('\n  Energi per bar:');
  const max = Math.max(...a.barDb), min = Math.min(...a.barDb.filter((v) => v > -80));
  a.barDb.forEach((db, i) => {
    const w = Math.round(((db - min) / (max - min)) * 40);
    console.log(`   ${fmtTime(a.downbeats[i]).padStart(7)} ${'█'.repeat(Math.max(0, w))}`);
  });
}
