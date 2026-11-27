import type { GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Byte-level progress for the startup assets (models, textures), for the loading screen.
 * Each file counts with its real size once the response headers arrive, and with a guess before.
 */
interface Entry {
  loaded: number;
  total: number;
  done: boolean;
}

const GUESS = 600_000;
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function entry(url: string): Entry {
  let e = entries.get(url);
  if (!e) entries.set(url, (e = { loaded: 0, total: GUESS, done: false }));
  return e;
}

function onBytes(url: string, ev: ProgressEvent) {
  const e = entry(url);
  if (ev.lengthComputable && ev.total > 0) e.total = ev.total;
  e.loaded = Math.min(ev.loaded, e.total);
  emit();
}

function finish(url: string) {
  const e = entry(url);
  e.done = true;
  e.loaded = e.total;
  emit();
}

/** `loader.loadAsync` that reports to the loading screen. */
export function trackedGltf(loader: GLTFLoader, url: string): Promise<GLTF> {
  entry(url);
  emit();
  return loader.loadAsync(url, (ev) => onBytes(url, ev)).finally(() => finish(url));
}

/** Any other startup download (images): counted as done/not done. */
export function trackedPromise<T>(url: string, p: Promise<T>): Promise<T> {
  entry(url);
  emit();
  return p.finally(() => finish(url));
}

export function assetProgress() {
  let loaded = 0;
  let total = 0;
  let files = 0;
  let done = 0;
  for (const e of entries.values()) {
    loaded += e.loaded;
    total += e.total;
    files++;
    if (e.done) done++;
  }
  return { fraction: total ? loaded / total : 0, bytes: loaded, files, done };
}

export function onAssetProgress(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
