'use client';

import { useEffect, useMemo, useRef } from 'react';
import { Navigation2 } from 'lucide-react';
import { Map, MapMarker, MapRoute, MarkerContent, type MapRef } from '@groundtruth/ui/components/map';
import { Icon3D } from '@/components/icon-3d';
import { Projection, type World } from '@groundtruth/osm';
import { useGame } from '../store';

const deg = (r: number) => (r * 180) / Math.PI;
/** Game yaw (0 = east, CCW) -> compass bearing (0 = north, clockwise). */
export const toBearing = (yaw: number) => 90 - deg(yaw);

/** Rotating street minimap (mapcn / maplibre) centred on the player. */
export function Minimap({ world }: { world: World }) {
  const map = useRef<MapRef>(null);
  const arrow = useRef<HTMLDivElement>(null);
  const proj = useMemo(() => new Projection(world.center), [world]);
  const mission = useGame((s) => s.mission);
  const target = mission ? proj.toLatLon(mission.target[0], mission.target[1]) : null;
  const waypoint = useGame((s) => s.waypoint);
  const wp = waypoint ? proj.toLatLon(waypoint[0], waypoint[1]) : null;
  const route = useGame((s) => s.route);
  const routeLngLat = useMemo(
    () =>
      route?.map((p) => {
        const ll = proj.toLatLon(p[0], p[1]);
        return [ll.lon, ll.lat] as [number, number];
      }) ?? null,
    [route, proj],
  );

  useEffect(
    () =>
      useGame.subscribe((s) => {
        const m = map.current;
        if (!m) return;
        const { lat, lon } = proj.toLatLon(s.hud.x, s.hud.z);
        const bearing = toBearing(s.hud.cameraHeading);
        m.jumpTo({ center: [lon, lat], bearing });
        if (arrow.current) arrow.current.style.transform = `rotate(${toBearing(s.hud.heading) - bearing}deg)`;
      }),
    [proj],
  );

  return (
    <div className="minimap relative size-44 overflow-hidden rounded-full border border-white/15 shadow-2xl ring-4 ring-zinc-950/60 sm:size-52 short:size-28 sm:short:size-32">
      <Map
        ref={map}
        theme="dark"
        center={[world.center.lon, world.center.lat]}
        zoom={16.3}
        interactive={false}
        attributionControl={false}
        className="pointer-events-none"
      >
        {routeLngLat && routeLngLat.length > 1 && (
          <MapRoute id="mini-route" coordinates={routeLngLat} color="#f4f4f5" width={6} opacity={0.85} interactive={false} />
        )}
        {wp && (
          <MapMarker longitude={wp.lon} latitude={wp.lat}>
            <MarkerContent>
              <div className="flex size-7 items-center justify-center rounded-full border border-white/25 bg-zinc-900/85 shadow">
                <Icon3D name="flag" className="size-5" />
              </div>
            </MarkerContent>
          </MapMarker>
        )}
        {target && (
          <MapMarker longitude={target.lon} latitude={target.lat}>
            <MarkerContent>
              <div className="size-4 rounded-full border-2 border-zinc-900 bg-zinc-100 shadow-[0_0_10px_3px_rgba(255,255,255,0.55)]" />
            </MarkerContent>
          </MapMarker>
        )}
      </Map>
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div ref={arrow}>
          <Navigation2 className="size-6 fill-zinc-100 text-zinc-900 drop-shadow" />
        </div>
      </div>
    </div>
  );
}
