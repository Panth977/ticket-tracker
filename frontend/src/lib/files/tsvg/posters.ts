/**
 * TSVG card stills (FilePreview): each card's poster frame draws one still and hands
 * it back as an image; the card keeps the image and drops the frame, so a thread full
 * of videos runs no players. Stills are kept for the page's life and in sessionStorage
 * (best effort, a few dozen), keyed by the file's identity and size: a new version of
 * the file is a new key.
 */
import type { ViewerFile } from '../types';

export interface Poster {
  src: string;
  duration: number;
}

const memory = new Map<string, Poster>();
const STORE = 'tm.tsvg.posters';
const KEEP = 40;

const keyOf = (f: ViewerFile) => `${f.id}|${f.path}|${f.size}`;

function stored(): Record<string, Poster & { at: number }> {
  try {
    return JSON.parse(sessionStorage.getItem(STORE) ?? '{}') as Record<
      string,
      Poster & { at: number }
    >;
  } catch {
    return {};
  }
}

export function posterOf(f: ViewerFile): Poster | null {
  const k = keyOf(f);
  const m = memory.get(k);
  if (m) return m;
  const s = stored()[k];
  if (!s) return null;
  const p = { src: s.src, duration: s.duration };
  memory.set(k, p);
  return p;
}

export function keepPoster(f: ViewerFile, src: string, duration: number): void {
  const k = keyOf(f);
  memory.set(k, { src, duration });
  try {
    const all = stored();
    all[k] = { src, duration, at: Date.now() };
    const keys = Object.keys(all).sort((a, b) => all[b]!.at - all[a]!.at);
    for (const old of keys.slice(KEEP)) delete all[old];
    sessionStorage.setItem(STORE, JSON.stringify(all));
  } catch {
    /* storage full or blocked: the page-life cache still works */
  }
}
