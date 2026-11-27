'use client';

import { addAfterEffect } from '@react-three/fiber';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { photo } from '../photo-mode';

/** A photo taken with the in-game phone. The image itself lives in IndexedDB. */
export interface PhonePhoto {
  id: string;
  takenAt: number;
  street: string;
  place: string;
  /** Object URL of the image blob (valid for this page load). */
  url: string;
}

/** A photo shared on the in-game Feed app. */
export interface FeedPost {
  photoId: string;
  caption: string;
  postedAt: number;
  /** Likes it will settle at (they trickle in over a few minutes). */
  reach: number;
}

// --- IndexedDB (photos survive reloads; private windows just keep them for the session) ---

const DB = 'groundtruth-phone';
const STORE = 'photos';

interface StoredPhoto extends Omit<PhonePhoto, 'url'> {
  blob: Blob;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const req = fn(d.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

// --- State ---

interface PhoneState {
  photos: PhonePhoto[];
  loaded: boolean;
  posts: FeedPost[];
  /** Nearby posts you liked (by id). */
  liked: string[];
  load: () => Promise<void>;
  add: (blob: Blob, meta: Omit<PhonePhoto, 'url' | 'id' | 'takenAt'>) => Promise<PhonePhoto>;
  remove: (id: string) => Promise<void>;
  post: (photoId: string, caption: string) => void;
  toggleLike: (id: string) => void;
}

export const usePhone = create<PhoneState>()(
  persist(
    (set, get) => ({
      photos: [],
      loaded: false,
      posts: [],
      liked: [],
      load: async () => {
        if (get().loaded) return;
        set({ loaded: true });
        const rows = (await tx<StoredPhoto[]>('readonly', (s) => s.getAll())) ?? [];
        const photos = rows
          .map(({ blob, ...m }) => ({ ...m, url: URL.createObjectURL(blob) }))
          .sort((a, b) => b.takenAt - a.takenAt);
        // Keep anything snapped while the database was opening.
        set((s) => ({ photos: [...s.photos.filter((p) => !photos.some((q) => q.id === p.id)), ...photos] }));
      },
      add: async (blob, meta) => {
        const p: PhonePhoto = {
          ...meta,
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          takenAt: Date.now(),
          url: URL.createObjectURL(blob),
        };
        set((s) => ({ photos: [p, ...s.photos] }));
        const stored: StoredPhoto = { id: p.id, takenAt: p.takenAt, street: p.street, place: p.place, blob };
        await tx('readwrite', (s) => s.put(stored));
        return p;
      },
      remove: async (id) => {
        const p = get().photos.find((x) => x.id === id);
        if (p) URL.revokeObjectURL(p.url);
        set((s) => ({
          photos: s.photos.filter((x) => x.id !== id),
          posts: s.posts.filter((x) => x.photoId !== id),
        }));
        await tx('readwrite', (s) => s.delete(id));
      },
      post: (photoId, caption) =>
        set((s) => ({
          posts: [
            // Famous spots and good captions don't matter: everyone gets a modest, random reach.
            { photoId, caption, postedAt: Date.now(), reach: 20 + Math.floor(Math.random() * 400) },
            ...s.posts.filter((x) => x.photoId !== photoId),
          ],
        })),
      toggleLike: (id) =>
        set((s) => ({ liked: s.liked.includes(id) ? s.liked.filter((x) => x !== id) : [...s.liked, id] })),
    }),
    {
      name: 'groundtruth-phone',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ posts: s.posts, liked: s.liked }),
    },
  ),
);

/** Likes a post has right now: they arrive quickly at first, then level off (about 10 minutes). */
export function likesNow(p: FeedPost, now: number): number {
  const minutes = (now - p.postedAt) / 60000;
  return Math.floor(p.reach * (1 - Math.exp(-minutes / 3)));
}

// --- Grabbing frames from the game canvas ---

/**
 * Runs `fn` with the game canvas right after the next frame is drawn (post effects included),
 * while its drawing buffer is still readable.
 */
export function afterNextFrame(fn: (canvas: HTMLCanvasElement) => void) {
  const off = addAfterEffect(() => {
    off();
    if (photo.canvas) fn(photo.canvas);
  });
}

/** Every frame after it's drawn, until the returned function is called. */
export function everyFrame(fn: (canvas: HTMLCanvasElement) => void): () => void {
  return addAfterEffect(() => {
    if (photo.canvas) fn(photo.canvas);
  });
}

/** Take a photo of the game view (at most 1600 px wide, JPEG). */
export function snapPhoto(): Promise<Blob | null> {
  return new Promise((resolve) => {
    afterNextFrame((src) => {
      const scale = Math.min(1, 1600 / src.width);
      const c = document.createElement('canvas');
      c.width = Math.round(src.width * scale);
      c.height = Math.round(src.height * scale);
      const ctx = c.getContext('2d');
      if (!ctx) return resolve(null);
      ctx.drawImage(src, 0, 0, c.width, c.height);
      c.toBlob((b) => resolve(b), 'image/jpeg', 0.88);
    });
  });
}
