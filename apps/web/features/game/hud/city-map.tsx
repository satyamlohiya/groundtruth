'use client';

import { useEffect, useEffectEvent, useMemo } from 'react';
import { X } from 'lucide-react';
import { Button } from '@groundtruth/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@groundtruth/ui/components/dialog';
import { Map, MapControls, MapMarker, MapRoute, MarkerContent, useMap } from '@groundtruth/ui/components/map';
import { Projection, routeLength, type World } from '@groundtruth/osm';
import { Icon3D } from '@/components/icon-3d';
import { useGame } from '../store';
import { km } from './hud';
import { toBearing } from './minimap';

/** Map clicks set the waypoint. */
function ClickToWaypoint({ proj }: { proj: Projection }) {
  const { map } = useMap();
  const onPick = useEffectEvent((lat: number, lon: number) => {
    useGame.getState().set({ waypoint: proj.toLocal(lat, lon) });
  });
  useEffect(() => {
    if (!map) return;
    const handler = (e: { lngLat: { lat: number; lng: number } }) => onPick(e.lngLat.lat, e.lngLat.lng);
    map.on('click', handler);
    map.getCanvas().style.cursor = 'crosshair';
    return () => {
      map.off('click', handler);
    };
  }, [map]);
  return null;
}

/** Big city map (M): where you are, the job, and a click-to-set GPS waypoint with its route. */
export function CityMap({ world }: { world: World }) {
  const open = useGame((s) => s.showMap);
  const set = useGame((s) => s.set);
  const proj = useMemo(() => new Projection(world.center), [world]);
  // Snapshot of the player when opened (no need to follow live).
  const hud = useGame((s) => (s.showMap ? s.hud : null));
  const mission = useGame((s) => s.mission);
  const waypoint = useGame((s) => s.waypoint);
  const route = useGame((s) => s.route);
  const routeLngLat = useMemo(
    () =>
      route?.map((p) => {
        const ll = proj.toLatLon(p[0], p[1]);
        return [ll.lon, ll.lat] as [number, number];
      }) ?? null,
    [route, proj],
  );
  if (!open || !hud) return <Dialog open={false} />;
  const me = proj.toLatLon(hud.x, hud.z);
  const target = mission ? proj.toLatLon(mission.target[0], mission.target[1]) : null;
  const wp = waypoint ? proj.toLatLon(waypoint[0], waypoint[1]) : null;
  const description = waypoint
    ? route
      ? `Waypoint: ${km(routeLength(route))} by road`
      : 'Waypoint set (no road route found)'
    : mission
      ? `Deliver ${mission.label}: ${km(Math.hypot(mission.target[0] - hud.x, mission.target[1] - hud.z))} away`
      : 'Explore';
  return (
    <Dialog open={open} onOpenChange={(o) => set({ showMap: o })}>
      <DialogContent className="game-theme pointer-events-auto flex h-[80vh] max-w-[min(1100px,95vw)] flex-col gap-3 p-3 sm:max-w-[min(1100px,95vw)]">
        <DialogHeader className="flex-row items-center gap-2 px-2 pt-1 pr-10">
          <Icon3D name="world-map" className="size-8" />
          <div className="min-w-0 flex-1">
            <DialogTitle>{world.place.names.slice(-2).reverse().join(', ') || 'City map'}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </div>
          <span className="hidden text-xs text-muted-foreground sm:inline">Click the map to set a waypoint</span>
          {waypoint && (
            <Button size="sm" variant="outline" onClick={() => set({ waypoint: null })}>
              <X /> Clear waypoint
            </Button>
          )}
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-hidden rounded-md">
          <Map center={[me.lon, me.lat]} zoom={15.2}>
            <ClickToWaypoint proj={proj} />
            {routeLngLat && routeLngLat.length > 1 && (
              <MapRoute id="gps-route" coordinates={routeLngLat} color="#fbbf24" width={5} opacity={0.95} />
            )}
            <MapMarker longitude={me.lon} latitude={me.lat}>
              <MarkerContent>
                <div
                  className="size-0 border-x-[9px] border-b-[20px] border-x-transparent border-b-zinc-100 drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]"
                  style={{ transform: `rotate(${toBearing(hud.heading)}deg)` }}
                />
              </MarkerContent>
            </MapMarker>
            {target && (
              <MapMarker longitude={target.lon} latitude={target.lat}>
                <MarkerContent>
                  <div className="flex size-10 items-center justify-center rounded-full border border-white/20 bg-zinc-900/80 shadow-lg backdrop-blur">
                    <Icon3D name="package" className="size-7" />
                  </div>
                </MarkerContent>
              </MapMarker>
            )}
            {wp && (
              <MapMarker longitude={wp.lon} latitude={wp.lat}>
                <MarkerContent>
                  <div className="flex size-10 -translate-y-3 items-center justify-center rounded-full border border-white/25 bg-zinc-900/85 shadow-lg backdrop-blur">
                    <Icon3D name="flag" className="size-7" />
                  </div>
                </MarkerContent>
              </MapMarker>
            )}
            <MapControls position="bottom-right" showZoom showCompass />
          </Map>
        </div>
      </DialogContent>
    </Dialog>
  );
}
