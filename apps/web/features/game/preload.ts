import { loadCars } from './entities/car-models';
import { loadHumans } from './entities/people';
import { loadPropModels } from './scene/prop-models';
import { loadSurfaceTextures } from './scene/textures';
import { preloadTreeModels } from './scene/trees';

/**
 * Everything the first frame should already show for real: the player and car models, street
 * props, trees and surface textures. The loading screen waits for this (progress in
 * load-progress.ts), so nothing pops from a stand-in to the real model after the game appears.
 * Missing files are skipped by each loader, so this never rejects.
 */
export function preloadAssets(): Promise<void> {
  return Promise.all([
    loadHumans(),
    loadCars(),
    loadPropModels(),
    preloadTreeModels(),
    loadSurfaceTextures(),
  ]).then(
    () => {},
    () => {},
  );
}
