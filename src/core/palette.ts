/**
 * Colour themes. Ring colour is a function of ring *index*, so as the ball breaks
 * through rings the whole tunnel slowly drifts through the palette (like the reference:
 * sage -> teal -> periwinkle -> lavender -> orchid -> peach -> ...).
 */
export interface Theme {
  id: string;
  name: string;
  bgTop: string;
  bgBottom: string;
  /** Ring colour stops, cycled along the ring index. */
  rings: string[];
  /** Rings per full palette cycle. */
  period: number;
  ball: string;
  ballHalo: string;
  counter: string;
  counterShadow: string;
  hook: string;
  hookShadow: string;
  escapedFill: string;
  escapedStroke: string;
  confetti: string[];
}

export const THEMES: Record<string, Theme> = {
  pastel: {
    id: 'pastel',
    name: 'Pastel (reference)',
    bgTop: '#fbf4f2',
    bgBottom: '#ede7f7',
    rings: ['#6f9d7b', '#5a9ea0', '#6b8fd0', '#8b7bd0', '#c27bc0', '#d88a96', '#dca06e'],
    period: 760,
    ball: '#463f4f',
    ballHalo: '#d9cdb8',
    counter: 'rgba(190, 178, 210, 0.78)',
    counterShadow: 'rgba(255,255,255,0.65)',
    hook: '#3e3550',
    hookShadow: 'rgba(255,255,255,0.9)',
    escapedFill: '#ffffff',
    escapedStroke: '#b9a9d6',
    confetti: ['#8fc79a', '#7fc4c0', '#8fb0ec', '#b19ff0', '#e7a2da', '#f6b5a6', '#ecd189'],
  },
  sunset: {
    id: 'sunset',
    name: 'Sunset',
    bgTop: '#fff4ea',
    bgBottom: '#fde4e4',
    rings: ['#e08a5f', '#d96b7c', '#b25d97', '#7d63b0', '#d96b7c', '#e8a35a'],
    period: 640,
    ball: '#3a2a3f',
    ballHalo: '#f2cfa8',
    counter: 'rgba(214, 160, 160, 0.75)',
    counterShadow: 'rgba(255,255,255,0.7)',
    hook: '#4a2a3a',
    hookShadow: 'rgba(255,255,255,0.9)',
    escapedFill: '#ffffff',
    escapedStroke: '#e59a8a',
    confetti: ['#ffb38a', '#ff8fa3', '#d68fd6', '#a58ff0', '#ffd27a'],
  },
  mono: {
    id: 'mono',
    name: 'Ink',
    bgTop: '#f6f5f2',
    bgBottom: '#ebe9e4',
    rings: ['#2d2b33', '#4a4752', '#2d2b33', '#6b6774'],
    period: 500,
    ball: '#e2533d',
    ballHalo: '#f3c9bd',
    counter: 'rgba(160, 156, 166, 0.7)',
    counterShadow: 'rgba(255,255,255,0.7)',
    hook: '#25232b',
    hookShadow: 'rgba(255,255,255,0.9)',
    escapedFill: '#ffffff',
    escapedStroke: '#2d2b33',
    confetti: ['#2d2b33', '#e2533d', '#8f8b96', '#f0b44c'],
  },
};

type RGB = [number, number, number];

function hexToRgb(hex: string): RGB {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

// sRGB <-> OKLab so palette blends stay vivid instead of going muddy.
const toLin = (c: number) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
const fromLin = (c: number) => {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, v)) * 255);
};
function rgbToOklab([r, g, b]: RGB): RGB {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function oklabToRgb([L, a, b]: RGB): RGB {
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  return [
    fromLin(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLin(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLin(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** Precomputed colour ramp for fast per-ring lookup. */
export class RingRamp {
  private table: string[] = [];
  private rgb: RGB[] = [];
  constructor(public theme: Theme, private steps = 512) {
    const labs = theme.rings.map((c) => rgbToOklab(hexToRgb(c)));
    const n = labs.length;
    for (let i = 0; i < steps; i++) {
      const x = (i / steps) * n;
      const a = Math.floor(x) % n;
      const b = (a + 1) % n;
      const f = x - Math.floor(x);
      const u = f * f * (3 - 2 * f);
      const lab: RGB = [
        labs[a][0] + (labs[b][0] - labs[a][0]) * u,
        labs[a][1] + (labs[b][1] - labs[a][1]) * u,
        labs[a][2] + (labs[b][2] - labs[a][2]) * u,
      ];
      const rgb = oklabToRgb(lab);
      this.rgb.push(rgb);
      this.table.push(`rgb(${rgb[0]},${rgb[1]},${rgb[2]})`);
    }
  }
  private idx(ring: number): number {
    const p = ((ring / this.theme.period) % 1 + 1) % 1;
    return Math.floor(p * this.steps) % this.steps;
  }
  css(ring: number): string {
    return this.table[this.idx(ring)];
  }
  rgba(ring: number, alpha: number): string {
    const [r, g, b] = this.rgb[this.idx(ring)];
    return `rgba(${r},${g},${b},${alpha})`;
  }
}

export function getTheme(id: string): Theme {
  return THEMES[id] ?? THEMES.pastel;
}
