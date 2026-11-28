import type { HumanVariant } from './entities/people';

/** Playable characters (the Mixamo bodies in public/models/people), picked in the lobby or the pause menu. */
export const CHARACTERS: { id: HumanVariant; name: string }[] = [
  { id: 'remy', name: 'Remy' },
  { id: 'ch42', name: 'Leo' },
  { id: 'ch21', name: 'Jade' },
];

export const characterInfo = (id: string) => CHARACTERS.find((c) => c.id === id) ?? CHARACTERS[0]!;
