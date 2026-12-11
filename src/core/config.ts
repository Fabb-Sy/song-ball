export interface Config {
  /** Same seed + same config => identical video. */
  seed: number;
  /** Number of rings the ball has to break through. */
  rings: number;
  /** Video time (s) at which the ball escapes the last ring. */
  escapeAt: number;
  /** Seconds the video keeps going after the escape (celebration). */
  outro: number;
  /** Seconds of the final mega-streak (the last run through every remaining ring). */
  finaleDuration: number;
  /** Fraction of rings broken by normal play before the finale (reference video ~0.1). */
  playShare: number;

  /** Radius ratio between neighbouring rings (measured from the reference: ~1.027). */
  ringRatio: number;
  /** Ball radius relative to the inner ring. */
  ballRadius: number;
  /** Base ball speed, in inner-ring radii per second. */
  ballSpeed: number;
  /** Gap width range (degrees). */
  gapMinDeg: number;
  gapMaxDeg: number;
  /** Ring rotation speed (rad/s) and how much it varies between rings (twist). */
  rotationSpeed: number;
  twist: number;
  /** Chance per ring that the escape channel bends sharply (ends a streak). */
  kinkChance: number;

  /** Top-of-screen hook text. `{rings}` is replaced with the ring count. Empty = none. */
  hookText: string;
  /** Colour theme id (see palette.ts). */
  theme: string;

  /** Audio: song start offset (s into the song). */
  songOffset: number;
  /** Low-pass cutoff (Hz) while the ball is inside the main area. */
  muffleHz: number;
  /** Volume (0..1) while muffled. */
  muffleGain: number;
  /** Bounce on the song's beats (needs a song analysis). */
  beatSync: boolean;
  /** Loudness target for the song (LUFS; TikTok plays around -14). */
  targetLufs: number;
  /** Sound effects volume (0 = off). */
  sfxVolume: number;
  /** Song volume. */
  musicVolume: number;

  width: number;
  height: number;
  fps: number;
}

export const DEFAULT_CONFIG: Config = {
  seed: 7,
  rings: 3000,
  escapeAt: 38,
  outro: 4,
  finaleDuration: 4.5,
  playShare: 0.1,

  ringRatio: 1.027,
  ballRadius: 0.05,
  ballSpeed: 4.2,
  gapMinDeg: 42,
  gapMaxDeg: 110,
  rotationSpeed: 1.1,
  twist: 0.22,
  kinkChance: 0.06,

  hookText: 'Can the ball escape\n{rings} rings?',
  theme: 'pastel',

  songOffset: 0,
  muffleHz: 520,
  muffleGain: 0.62,
  beatSync: true,
  targetLufs: -14,
  sfxVolume: 0.55,
  musicVolume: 0.9,

  width: 1080,
  height: 1920,
  fps: 60,
};

export function totalDuration(cfg: Config): number {
  return cfg.escapeAt + cfg.outro;
}

export function totalFrames(cfg: Config): number {
  return Math.round(totalDuration(cfg) * cfg.fps);
}

export function hookText(cfg: Config): string {
  return cfg.hookText.replace('{rings}', cfg.rings.toLocaleString('en-US'));
}
