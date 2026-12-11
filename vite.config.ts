import { defineConfig, type Plugin } from 'vite';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SONGS = join(__dirname, 'public/songs');
const AUDIO = /\.(mp3|wav|m4a|flac|ogg|aac)$/i;

/** Lists public/songs/<slug>/ folders as /songs/index.json (live in dev, emitted on build). */
function listSongs() {
  if (!existsSync(SONGS)) return [];
  return readdirSync(SONGS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = join(SONGS, d.name);
      const files = readdirSync(dir);
      const audio = files.find((f) => /^audio\./i.test(f) && AUDIO.test(f)) ?? files.find((f) => AUDIO.test(f));
      if (!audio) return null;
      let meta: { title?: string; drop?: number } = {};
      try {
        meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
      } catch {
        /* optional */
      }
      const title = meta.title ?? d.name.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      return {
        slug: d.name,
        title,
        url: `/songs/${d.name}/${audio}`,
        bytes: statSync(join(dir, audio)).size,
        drop: meta.drop ?? null,
        analysis: files.includes('analysis.json') ? `/songs/${d.name}/analysis.json` : null,
      };
    })
    .filter(Boolean);
}

function songsIndex(): Plugin {
  return {
    name: 'songs-index',
    configureServer(server) {
      server.middlewares.use('/songs/index.json', (_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.setHeader('cache-control', 'no-store');
        res.end(JSON.stringify(listSongs()));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'songs/index.json', source: JSON.stringify(listSongs()) });
    },
  };
}

export default defineConfig({
  plugins: [songsIndex()],
  server: { host: true, port: 5173 },
  build: { target: 'es2022' },
  worker: { format: 'es' },
});
