# Song Ball Studio

Generator video vertikal (TikTok/Reels/Shorts) bertema "bisakah bola kabur dari 3.000 cincin?".
Bola memantul di dalam ribuan cincin berputar yang bercelah. Setiap kali bola menyelinap lewat
celah, cincin itu pecah. Lagu terdengar **muffled** (low-pass + lebih pelan) selama bola masih di
dalam area utama, lalu **terbuka jernih** begitu bola keluar. Di akhir, semua celah sejajar, bola
menembus ribuan cincin dalam satu mega-streak, dan **ESCAPED!** jatuh tepat di detik yang kamu pilih
(misalnya pas drop lagu).

## Mulai

```bash
npm install
npm run dev          # studio di http://localhost:5173 (preview + export MP4 di browser)
npm run render -- --seed 7 --out out/video.mp4     # render via CLI (paling andal)
```

Render CLI butuh `ffmpeg` di PATH. Hasilnya MP4 H.264 1080×1920 60fps dengan audio AAC 256k,
plus file `.json` berisi config yang dipakai (supaya bisa dirender ulang persis sama).

## Pakai lagu sendiri

Taruh lagu lengkap di `public/songs/<slug>/audio.mp3` (mp3/wav/m4a/flac/ogg). Lagu langsung muncul
di pilihan "Lagu" di studio, dan bisa dipakai di CLI dengan slug-nya:

```bash
npm run analyze -- never-mine                      # lihat BPM + kandidat reff
npm run render  -- --song never-mine --out out/never-mine.mp4
npm run render  -- --song never-mine --drop 161.3  # pilih sendiri titik escape (detik di lagu)
```

Yang terjadi otomatis:

- **Analisis lagu** mendeteksi BPM, beat, bar, loudness, dan kandidat **reff**: bagian yang keras,
  diawali lonjakan energi, dan harmoninya berulang. Titik reff di-snap tepat ke hentakan (10 ms).
  Hasilnya di-cache di `analysis.json` (dibuat ulang otomatis kalau lagunya berubah).
- **Potongan lagu**: escape jatuh tepat di awal reff terbaik, jadi verse/pre-chorus sebelumnya
  jadi build-up yang muffled, dan reff meledak jernih saat ESCAPED!.
- **Pantulan sinkron beat**: kecepatan bola disetel tiap pantulan supaya tumbukan jatuh di ketukan
  (matikan dengan `--beatSync false`). Cincin dan teks ikut berdenyut di setiap beat.
- **Loudness** potongan dinormalisasi ke -14 LUFS (`--targetLufs`), dengan fade-in pendek.

Override per lagu (opsional) lewat `public/songs/<slug>/meta.json`:

```json
{ "title": "Never Mine", "drop": 107.11 }
```

Di studio, klik chip kandidat reff untuk memilih titik escape, atau ▶ untuk mendengarnya dulu.
Pilihanmu diingat per lagu. File audio di `public/songs/` tidak ikut di-commit (ada di `.gitignore`).

## Opsi penting

Semua field di `src/core/config.ts` bisa dipakai sebagai flag CLI (`--namaField nilai`):

| Flag | Default | Arti |
|---|---|---|
| `--seed` | 7 | Seed sama + config sama = video identik |
| `--rings` | 3000 | Jumlah cincin (sudah diuji 100–20.000) |
| `--escapeAt` / `--escape` | 38 | Detik video saat bola kabur |
| `--outro` | 4 | Detik setelah escape (perayaan) |
| `--finaleDuration` | 4.5 | Lama mega-streak terakhir |
| `--playShare` | 0.1 | Porsi cincin yang pecah sebelum finale |
| `--hookText` / `--hook` | `Can the ball escape\n{rings} rings?` | Teks atas, `{rings}` diganti otomatis, kosongkan untuk tanpa teks |
| `--theme` | pastel | `pastel`, `sunset`, `mono` |
| `--muffleHz` | 520 | Cutoff low-pass saat bola di dalam |
| `--muffleGain` | 0.62 | Volume saat muffled |
| `--sfxVolume` / `--sfx` | 0.55 | SFX pantulan/pecah/escape (0 = mati) |
| `--beatSync` | true | Pantulan bola jatuh di beat lagu |
| `--targetLufs` | -14 | Loudness lagu |
| `--crf` / `--preset` | 16 / medium | Kualitas encode x264 (CLI saja) |

Tool lain:

```bash
npm run check -- --seeds 1-20                  # cek pacing banyak seed tanpa render
npm run stills -- --seed 7 --at 5,33,36        # simpan beberapa frame PNG
```

## Cara kerjanya

- **Geometri** diukur dari video referensi: jarak antar cincin sebanding dengan radius
  (rasio ≈ 1.027), jadi terowongannya *self-similar*. Simulasi berjalan di "unit lokal"
  (cincin terdalam selalu berjari-jari 1) dan dinormalisasi ulang setiap cincin pecah, sehingga
  angka tetap kecil walau cincinnya 20.000. Kamera mengejar cincin terdalam dengan sedikit lag;
  lag inilah yang membuat bola tampak keluar dari lubang saat streak.
- **Director** menjaga tempo: *aim assist* halus mencegah bola macet di orbit periodik, belokan
  channel diatur supaya normal-play memecahkan ±10% cincin, lalu di akhir: slow-mo, semua celah
  "terkunci" sejajar (gelombang dari dalam ke luar), dan mega-streak dengan akselerasi eksponensial
  yang di-solve ulang terus supaya escape jatuh tepat di `escapeAt`.
- **Audio** dimix offline (`src/core/audio/mix.ts`): low-pass Butterworth orde-4 yang cutoff-nya
  mengikuti posisi bola, ditambah SFX sintetis. Preview web, export web, dan CLI memakai mix yang
  sama persis.
- **Deterministik**: simulasi memakai tick tetap 1/240 s dan PRNG ber-seed, jadi preview = export.

## Struktur

```
src/core/      simulasi, renderer (Canvas 2D), palet, audio (dipakai web + CLI)
src/web/       studio (Vite) + exporter WebCodecs
scripts/       render.ts (MP4 via ffmpeg), analyze.ts, stills.ts, check.ts
public/songs/  library lagu: <slug>/audio.mp3 (+ meta.json opsional)
public/fonts/  Montserrat (SIL Open Font License)
```

Export di browser memakai WebCodecs (Chrome/Edge). Kalau browser tidak bisa meng-encode AAC,
audio otomatis memakai Opus. Untuk upload ke TikTok, CLI (AAC) adalah pilihan paling aman.
