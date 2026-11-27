import { interactionGroups } from '@react-three/rapier';

/**
 * Rapier collision groups. Everything else keeps the default (member of and colliding with all).
 * - 1: drivable cars (player, police)
 * - 3: breakable street furniture (lamp posts, bins, signs...): blocks people on foot, but cars
 *   go through and knock it over (scene/props/knock.ts) instead of stopping dead.
 */
const ALL_BUT_PROPS = [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
export const CAR_GROUPS = interactionGroups([1], ALL_BUT_PROPS);
export const PROP_GROUPS = interactionGroups([3], [0]);
