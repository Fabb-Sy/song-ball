import { DEFAULT_CONFIG, totalDuration, type Config } from '../core/config';
import { THEMES } from '../core/palette';
import { Sim } from '../core/sim';
import { Renderer } from '../core/render';
import { precompute } from '../core/timeline';
import { mixAudio, SAMPLE_RATE } from '../core/audio/mix';
import { demoSong, type Pcm } from '../core/audio/demoSong';
import { exportMp4, canExport, type Mixed } from './exporter';
import { ANALYSIS_VERSION, recommendDrop, videoBeats, type SongAnalysis } from '../core/audio/analyze';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const STORE = 'song-ball-config-v1';
const SONG_STORE = 'song-ball-song-v1';

interface SongEntry {
  slug: string;
  title: string;
  url: string;
  bytes: number;
  drop: number | null;
  analysis: string | null;
}

// ------------------------------------------------------------------ state

let cfg: Config = loadConfig();
let song: Pcm | null = null;
let songName = '';
let songSlug = ''; // '' = demo, 'upload' = uploaded file, else library slug
let songBuffer: AudioBuffer | null = null;
let analysis: SongAnalysis | null = null;
let songs: SongEntry[] = [];
let dropAt: number | null = null;
let beatsV: number[] = [];
let audition: AudioBufferSourceNode | null = null;
let mixed: Mixed | null = null;
let audioBuf: AudioBuffer | null = null;
let actx: AudioContext | null = null;
let source: AudioBufferSourceNode | null = null;
let playing = false;
let startCtx = 0;
let startPos = 0;
let pausedAt = 0;
let building = false;
let exportAbort: AbortController | null = null;

const canvas = $<HTMLCanvasElement>('view');
const ctx = canvas.getContext('2d', { alpha: false })!;
let sim: Sim;
let renderer: Renderer;
let drawnFrame = -1;

function loadConfig(): Config {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) return { ...DEFAULT_CONFIG, ...JSON.parse(raw), width: 1080, height: 1920, fps: 60 };
  } catch {
    /* storage unavailable */
  }
  return { ...DEFAULT_CONFIG };
}
function saveConfig() {
  try {
    localStorage.setItem(STORE, JSON.stringify(cfg));
  } catch {
    /* ignore */
  }
}

const duration = () => totalDuration(cfg);
const hd = () => $<HTMLInputElement>('hd').checked;
function previewCfg(): Config {
  return hd() ? { ...cfg } : { ...cfg, width: 540, height: 960 };
}

// ------------------------------------------------------------------ form

const numberKeys: (keyof Config)[] = [
  'seed', 'rings', 'escapeAt', 'outro', 'finaleDuration', 'muffleHz', 'muffleGain', 'sfxVolume',
  'musicVolume', 'targetLufs', 'ballSpeed', 'rotationSpeed', 'gapMinDeg', 'gapMaxDeg', 'kinkChance', 'twist', 'playShare',
];

function fillForm() {
  const themeSel = $<HTMLSelectElement>('theme');
  themeSel.innerHTML = Object.values(THEMES)
    .map((t) => `<option value="${t.id}">${t.name}</option>`)
    .join('');
  for (const k of numberKeys) {
    const el = $<HTMLInputElement>(k);
    if (el) el.value = String(cfg[k]);
  }
  $<HTMLSelectElement>('playShare').value = String(cfg.playShare);
  themeSel.value = cfg.theme;
  $<HTMLTextAreaElement>('hookText').value = cfg.hookText;
  $<HTMLInputElement>('beatSync').checked = cfg.beatSync;
}

function readForm() {
  for (const k of numberKeys) {
    const el = $<HTMLInputElement>(k);
    if (!el) continue;
    const v = Number(el.value);
    if (Number.isFinite(v)) (cfg as any)[k] = v;
  }
  cfg.rings = Math.max(10, Math.round(cfg.rings));
  cfg.seed = Math.max(0, Math.round(cfg.seed));
  cfg.escapeAt = Math.max(6, cfg.escapeAt);
  cfg.theme = $<HTMLSelectElement>('theme').value;
  cfg.hookText = $<HTMLTextAreaElement>('hookText').value;
  cfg.beatSync = $<HTMLInputElement>('beatSync').checked;
  const d = $<HTMLInputElement>('drop').value.trim();
  dropAt = d === '' || !Number.isFinite(Number(d)) ? null : Number(d);
  saveConfig();
  saveSongState();
  renderCands();
}

let rebuildTimer = 0;
function scheduleRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = window.setTimeout(rebuild, 280);
}

document.querySelectorAll('input, select, textarea').forEach((el) => {
  const id = (el as HTMLElement).id;
  if (['song', 'songSel', 'scrub', 'hd'].includes(id)) return;
  el.addEventListener('input', () => {
    readForm();
    scheduleRebuild();
  });
});

$('dice').addEventListener('click', () => {
  cfg.seed = Math.floor(Math.random() * 100000);
  $<HTMLInputElement>('seed').value = String(cfg.seed);
  saveConfig();
  rebuild(true);
});

$<HTMLInputElement>('hd').addEventListener('change', () => {
  setupCanvas();
  resetVisual(position());
});

// ------------------------------------------------------------------ songs

function saveSongState() {
  try {
    const st = JSON.parse(localStorage.getItem(SONG_STORE) ?? '{}');
    st.slug = songSlug === 'upload' ? '' : songSlug;
    st.drops = st.drops ?? {};
    if (songSlug && songSlug !== 'upload') st.drops[songSlug] = dropAt;
    localStorage.setItem(SONG_STORE, JSON.stringify(st));
  } catch {
    /* ignore */
  }
}
function loadSongState(): { slug?: string; drops?: Record<string, number | null> } {
  try {
    return JSON.parse(localStorage.getItem(SONG_STORE) ?? '{}');
  } catch {
    return {};
  }
}

function analyzeInWorker(buf: AudioBuffer): Promise<SongAnalysis> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./analyzeWorker.ts', import.meta.url), { type: 'module' });
    const L = buf.getChannelData(0).slice();
    const R = (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice();
    w.onmessage = (e) => {
      w.terminate();
      e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.analysis);
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message));
    };
    w.postMessage({ L, R, sr: buf.sampleRate }, [L.buffer, R.buffer]);
  });
}

async function useSong(entry: SongEntry | null, file?: File) {
  stopAudition();
  if (!entry && !file) {
    song = null;
    songBuffer = null;
    analysis = null;
    songSlug = '';
    songName = '';
    dropAt = null;
    $<HTMLInputElement>('drop').value = '';
    $('songInfo').hidden = true;
    saveSongState();
    rebuild();
    return;
  }
  const label = entry ? entry.title : file!.name;
  setStatus(`Memuat ${label}…`);
  try {
    const ac = ensureAudio();
    const bytes = entry ? await (await fetch(entry.url)).arrayBuffer() : await file!.arrayBuffer();
    const nBytes = bytes.byteLength;
    const buf = await ac.decodeAudioData(bytes);
    songBuffer = buf;
    // read-only views into the decoded buffer (no 100+ MB copies)
    song = {
      L: buf.getChannelData(0),
      R: buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0),
      sr: buf.sampleRate,
    };
    songName = label;
    songSlug = entry ? entry.slug : 'upload';
    analysis = null;
    if (entry?.analysis) {
      try {
        const c = await (await fetch(entry.analysis, { cache: 'no-store' })).json();
        if (c.version === ANALYSIS_VERSION && c.bytes === nBytes) analysis = c.analysis;
      } catch {
        /* recompute */
      }
    }
    if (!analysis) {
      setStatus(`Menganalisis ${label} (BPM, beat, reff)…`);
      analysis = await analyzeInWorker(buf);
    }
    const saved = entry ? loadSongState().drops?.[entry.slug] : undefined;
    dropAt = saved ?? entry?.drop ?? recommendDrop(analysis, cfg.escapeAt, cfg.outro)?.start ?? null;
    $<HTMLInputElement>('drop').value = dropAt !== null ? String(dropAt) : '';
    $('songName').textContent = file ? `${file.name} · ${fmt(buf.duration)}` : '…atau upload file lagu';
    $('songName').parentElement!.classList.toggle('has-song', !!file);
    $<HTMLSelectElement>('songSel').value = entry ? entry.slug : '';
    $('songInfo').hidden = false;
    saveSongState();
    renderCands();
    rebuild();
  } catch (e) {
    setStatus(`Gagal memuat lagu: ${(e as Error).message}`);
  }
}

function renderCands() {
  if (!analysis) return;
  $('songMeta').innerHTML = `${songName} <small>· ${analysis.bpm.toFixed(1)} BPM · ${fmt(analysis.duration)} · ${analysis.lufs.toFixed(1)} LUFS</small>`;
  const box = $('cands');
  box.innerHTML = '';
  analysis.chorus.forEach((c, i) => {
    const el = document.createElement('div');
    el.className = 'cand' + (dropAt !== null && Math.abs(dropAt - c.start) < 0.05 ? ' active' : '');
    const early = c.start < cfg.escapeAt - 0.5;
    if (early) el.classList.add('dim');
    el.title =
      `skor ${c.score.toFixed(2)} · hentakan +${c.hit.toFixed(1)} dB · repetisi ${(c.repeat * 100).toFixed(0)}%` +
      (early ? ` · terlalu awal untuk escape di ${cfg.escapeAt}s (awal video tanpa musik)` : '');
    const pick = document.createElement('button');
    pick.className = 'pick';
    pick.textContent = `${i === 0 ? '★ ' : ''}${fmt(c.start, true)}`;
    pick.onclick = () => {
      dropAt = c.start;
      $<HTMLInputElement>('drop').value = String(c.start);
      saveSongState();
      renderCands();
      rebuild();
    };
    const listen = document.createElement('button');
    listen.className = 'listen';
    listen.textContent = '▶';
    listen.title = 'Dengar 4 detik sebelum sampai 6 detik sesudah titik ini';
    listen.onclick = () => auditionAt(c.start, listen);
    el.append(pick, listen);
    box.append(el);
  });
}

function stopAudition() {
  if (audition) {
    audition.onended = null;
    try {
      audition.stop();
    } catch {
      /* stopped */
    }
    audition = null;
  }
  document.querySelectorAll('.listen.on').forEach((b) => b.classList.remove('on'));
}

async function auditionAt(t: number, btn: HTMLElement) {
  const wasOn = btn.classList.contains('on');
  stopAudition();
  if (wasOn || !songBuffer) return;
  if (playing) pause();
  const ac = ensureAudio();
  if (ac.state !== 'running') await ac.resume();
  audition = ac.createBufferSource();
  audition.buffer = songBuffer;
  audition.connect(ac.destination);
  audition.start(0, Math.max(0, t - 4), 10);
  audition.onended = () => stopAudition();
  btn.classList.add('on');
}

$<HTMLSelectElement>('songSel').addEventListener('change', (ev) => {
  const slug = (ev.target as HTMLSelectElement).value;
  useSong(songs.find((x) => x.slug === slug) ?? null);
});
$<HTMLInputElement>('song').addEventListener('change', (ev) => {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (file) useSong(null, file);
});

// ------------------------------------------------------------------ build

function ensureAudio(): AudioContext {
  if (!actx) actx = new AudioContext({ sampleRate: SAMPLE_RATE });
  return actx;
}

function rebuild(keepPlaying = playing) {
  if (building) return scheduleRebuild();
  building = true;
  setStatus('Menyiapkan simulasi & audio…');
  const pos = Math.min(position(), duration());
  stopSource();
  // let the status paint first
  requestAnimationFrame(() =>
    setTimeout(() => {
      try {
        const t0 = performance.now();
        let pcm: Pcm;
        if (song) {
          pcm = song;
          cfg.songOffset = dropAt !== null ? dropAt - cfg.escapeAt : 0;
        } else {
          pcm = demoSong(duration() + 1, cfg.escapeAt, SAMPLE_RATE);
          cfg.songOffset = 0;
        }
        beatsV = analysis && song && cfg.beatSync ? videoBeats(analysis, cfg.songOffset, duration()) : [];
        const tl = precompute(cfg, beatsV);
        mixed = mixAudio(cfg, pcm, tl);
        const ac = ensureAudio();
        audioBuf = ac.createBuffer(2, mixed.L.length, mixed.sr);
        audioBuf.copyToChannel(mixed.L as Float32Array<ArrayBuffer>, 0);
        audioBuf.copyToChannel(mixed.R as Float32Array<ArrayBuffer>, 1);
        $<HTMLInputElement>('scrub').max = String(duration());
        resetVisual(pos);
        const ms = performance.now() - t0;
        const cut = song
          ? ` · potongan lagu ${fmt(Math.max(0, cfg.songOffset), true)}–${fmt(cfg.songOffset + duration(), true)}${cfg.songOffset < 0 ? ` (⚠ ${(-cfg.songOffset).toFixed(1)}s awal tanpa musik)` : ''}`
          : '';
        setStatus(
          `Escape tepat di ${tl.escapeWall.toFixed(2)}s · durasi ${fmt(duration())} · ${song ? songName : 'lagu demo'}${cut}${beatsV.length ? ' · sinkron beat' : ''} · siap (${ms.toFixed(0)}ms)`,
        );
        if (keepPlaying) play(pos);
        else pausedAt = pos;
      } catch (e) {
        console.error(e);
        setStatus(`Error: ${(e as Error).message}`);
      } finally {
        building = false;
      }
    }, 0),
  );
}

// ------------------------------------------------------------------ playback

function position(): number {
  if (playing && actx) return startPos + (actx.currentTime - startCtx);
  return pausedAt;
}

function stopSource() {
  if (source) {
    source.onended = null;
    try {
      source.stop();
    } catch {
      /* already stopped */
    }
    source.disconnect();
    source = null;
  }
}

async function play(from = pausedAt) {
  if (!audioBuf) return;
  stopAudition();
  const ac = ensureAudio();
  if (ac.state !== 'running') await ac.resume();
  if (from >= duration() - 0.05) from = 0;
  stopSource();
  source = ac.createBufferSource();
  source.buffer = audioBuf;
  source.connect(ac.destination);
  source.start(0, from);
  startCtx = ac.currentTime;
  startPos = from;
  playing = true;
  if (from < sim.wall - 1e-6) resetVisual(from);
  updatePlayUi();
}

function pause() {
  pausedAt = position();
  playing = false;
  stopSource();
  updatePlayUi();
}

function updatePlayUi() {
  $('play').classList.toggle('playing', playing);
  $('bigPlay').hidden = playing;
}

$('play').addEventListener('click', () => (playing ? pause() : play()));
$('bigPlay').addEventListener('click', () => play());
canvas.addEventListener('click', () => (playing ? pause() : play()));
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
    e.preventDefault();
    playing ? pause() : play();
  }
});

const scrub = $<HTMLInputElement>('scrub');
let scrubbing = false;
scrub.addEventListener('input', () => {
  scrubbing = true;
  const t = Number(scrub.value);
  if (playing) play(t);
  else {
    pausedAt = t;
    resetVisual(t);
  }
});
scrub.addEventListener('change', () => (scrubbing = false));

// ------------------------------------------------------------------ visuals

function setupCanvas() {
  const c = previewCfg();
  canvas.width = c.width;
  canvas.height = c.height;
}

/** Rebuild sim + renderer at time t (fast-forwarding the sim, no drawing). */
function resetVisual(t: number) {
  const c = previewCfg();
  sim = new Sim(c, { beats: beatsV });
  renderer = new Renderer(ctx, c, sim);
  const target = Math.floor(t * c.fps);
  for (let f = 0; f <= target; f++) {
    sim.advanceTo(f / c.fps);
    renderer.onEvents(sim.drainEvents());
  }
  drawnFrame = -1;
  renderer.draw();
  drawnFrame = target;
}

function loop() {
  requestAnimationFrame(loop);
  if (!sim) return;
  let t = position();
  if (playing && t >= duration()) {
    pause();
    pausedAt = duration();
    t = duration();
  }
  const f = Math.floor(t * cfg.fps);
  if (f !== drawnFrame) {
    if (f < drawnFrame) resetVisual(t);
    else {
      sim.advanceTo(f / cfg.fps);
      renderer.onEvents(sim.drainEvents());
      renderer.draw();
      drawnFrame = f;
    }
  }
  if (!scrubbing) scrub.value = String(t);
  $('time').textContent = fmt(t, true);
}

// ------------------------------------------------------------------ export

$('exportBtn').addEventListener('click', async () => {
  if (exportAbort) {
    exportAbort.abort();
    return;
  }
  if (!canExport()) {
    setStatus('Browser ini belum mendukung WebCodecs. Pakai Chrome/Edge, atau "Salin perintah CLI".');
    return;
  }
  if (!mixed) return;
  pause();
  const bar = $('exportBar');
  const fill = bar.querySelector('div') as HTMLDivElement;
  const label = bar.querySelector('span') as HTMLSpanElement;
  bar.hidden = false;
  exportAbort = new AbortController();
  $('exportBtn').textContent = 'Batalkan export';
  const t0 = performance.now();
  try {
    const { blob, audio } = await exportMp4({ ...cfg, width: 1080, height: 1920, fps: 60 }, mixed, beatsV, (p) => {
      fill.style.width = `${(p * 100).toFixed(1)}%`;
      const el = (performance.now() - t0) / 1000;
      const eta = p > 0.02 ? (el / p) * (1 - p) : 0;
      label.textContent = `${(p * 100).toFixed(0)}%${eta ? ` · sisa ~${Math.ceil(eta)}s` : ''}`;
    }, exportAbort.signal);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `song-ball-seed${cfg.seed}-${cfg.rings}rings.mp4`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setStatus(`Selesai: ${(blob.size / 1e6).toFixed(1)} MB · audio ${audio} · ${((performance.now() - t0) / 1000).toFixed(0)}s`);
  } catch (e) {
    setStatus((e as Error).name === 'AbortError' ? 'Export dibatalkan.' : `Export gagal: ${(e as Error).message}`);
  } finally {
    exportAbort = null;
    bar.hidden = true;
    $('exportBtn').textContent = 'Export MP4 (1080×1920 · 60fps)';
    setupCanvas();
    resetVisual(pausedAt);
  }
});

$('copyCli').addEventListener('click', async () => {
  const d = DEFAULT_CONFIG as any;
  const parts = ['npm run render --'];
  const keys: (keyof Config)[] = [...numberKeys, 'theme'];
  for (const k of keys) if ((cfg as any)[k] !== d[k] || k === 'seed') parts.push(`--${k} ${(cfg as any)[k]}`);
  if (cfg.hookText !== DEFAULT_CONFIG.hookText) parts.push(`--hookText "${cfg.hookText.replace(/\n/g, '\\n').replace(/"/g, '\\"')}"`);
  if (song) parts.push(songSlug === 'upload' ? `--song "path/ke/${songName}"` : `--song ${songSlug}`);
  if (song && dropAt !== null) parts.push(`--drop ${dropAt}`);
  if (!cfg.beatSync) parts.push('--beatSync false');
  parts.push(`--out out/seed${cfg.seed}.mp4`);
  const cmd = parts.join(' ');
  try {
    await navigator.clipboard.writeText(cmd);
    setStatus('Perintah CLI disalin ke clipboard.');
  } catch {
    setStatus(cmd);
  }
});

// ------------------------------------------------------------------ utils

function setStatus(s: string) {
  $('status').textContent = s;
}
function fmt(t: number, tenths = false) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${tenths ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ boot

(async () => {
  fillForm();
  setupCanvas();
  try {
    await Promise.all([
      document.fonts.load('900 40px Montserrat'),
      document.fonts.load('800 40px Montserrat'),
      document.fonts.load('700 40px Montserrat'),
    ]);
  } catch {
    /* fall back to system font */
  }
  if (!canExport()) $('exportBtn').title = 'Butuh WebCodecs (Chrome/Edge). Alternatif: CLI.';
  try {
    songs = await (await fetch('/songs/index.json', { cache: 'no-store' })).json();
  } catch {
    songs = [];
  }
  const sel = $<HTMLSelectElement>('songSel');
  for (const x of songs) sel.add(new Option(x.title, x.slug));
  const last = loadSongState().slug;
  const entry = songs.find((x) => x.slug === last) ?? (last === undefined ? songs[0] : undefined);
  if (entry) await useSong(entry);
  else rebuild(false);
  requestAnimationFrame(loop);
})();
