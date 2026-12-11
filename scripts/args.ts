import type { Config } from '../src/core/config';

export type Args = Record<string, string | boolean>;

export function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

/** Map CLI flags onto config fields (flag names = config keys, plus a few aliases). */
export function applyArgs(cfg: Config, args: Args): Config {
  const alias: Record<string, keyof Config> = { escape: 'escapeAt', hook: 'hookText', sfx: 'sfxVolume' };
  for (const [k, v] of Object.entries(args)) {
    const key = (alias[k] ?? k) as keyof Config;
    if (!(key in cfg)) continue;
    const cur = cfg[key];
    (cfg as any)[key] =
      typeof cur === 'number' ? Number(v)
      : typeof cur === 'boolean' ? v === true || !['false', '0', 'no', 'off'].includes(String(v))
      : typeof v === 'string' ? v.replace(/\\n/g, '\n') : v;
  }
  return cfg;
}
