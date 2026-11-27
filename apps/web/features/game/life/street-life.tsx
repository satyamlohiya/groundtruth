'use client';

import type { World } from '@groundtruth/osm';
import { Bikes } from './bikes';
import { Boats } from './boats';
import { Monuments } from './monuments';
import { Trains } from './trains';

/** Street life: trains/trams on the rail lines, boats on water, monuments/statues/fountains, bikes. */
export function StreetLife({ world }: { world: World }) {
  return (
    <>
      <Trains world={world} />
      <Boats world={world} />
      <Monuments world={world} />
      <Bikes world={world} />
    </>
  );
}
