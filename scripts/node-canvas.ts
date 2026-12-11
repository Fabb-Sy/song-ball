import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let fontsLoaded = false;

export function loadFonts() {
  if (fontsLoaded) return;
  for (const w of ['700Bold', '800ExtraBold', '900Black'])
    GlobalFonts.registerFromPath(join(root, 'public/fonts', `Montserrat_${w}.ttf`), 'Montserrat');
  fontsLoaded = true;
}

export function makeCanvas(w: number, h: number) {
  loadFonts();
  const canvas = createCanvas(w, h);
  return { canvas, ctx: canvas.getContext('2d') as unknown as CanvasRenderingContext2D };
}
