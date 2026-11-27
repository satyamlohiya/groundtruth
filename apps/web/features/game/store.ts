import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { Chunk, Vec2, World } from '@groundtruth/osm';

export type Mode = 'foot' | 'car';
export type TimeOfDay = 'day' | 'dusk' | 'night';

export interface VehicleSpawn {
  id: number;
  p: Vec2;
  /** Yaw in radians: 0 = facing +x (east), positive = turning left (towards north / -z). */
  heading: number;
  color: string;
  model: CarModel;
}

export type CarModel = 'sedan' | 'hatch' | 'van' | 'taxi' | 'sport';

export interface Mission {
  target: Vec2;
  reward: number;
  label: string;
  startedAt: number;
  /** Straight-line distance at the start, for the time bonus. */
  distance: number;
}

export interface Hud {
  /** Player position in local metres. */
  x: number;
  z: number;
  /** Yaw of what the player controls (radians, see VehicleSpawn.heading). */
  heading: number;
  /** Camera yaw, for the minimap rotation. */
  cameraHeading: number;
  /** km/h when driving. */
  speed: number;
  street: string;
}

interface GameState {
  status: 'loading' | 'ready' | 'error';
  progress: { stage: string; loaded: number };
  error?: string;
  world?: World;
  /** Loaded map chunks (one per tile), rendered individually. */
  chunks: Chunk[];
  /** Landmark detail (real roof shapes, colours) per 500 m cell, when Overpass delivers it. */
  detailCells: import('./landmarks-stream').DetailCell[];
  /** Areas where landmark models replace generated buildings and trees. */
  landmarkZones: import('./scene/landmarks').HideZone[];
  /** Tiles currently downloading while you move. */
  streaming: number;
  mode: Mode;
  vehicleId: number | null;
  vehicles: VehicleSpawn[];
  nextVehicleId: number;
  paused: boolean;
  showMap: boolean;
  showHelp: boolean;
  time: TimeOfDay;
  shadows: boolean;
  /** Ambient occlusion, bloom and anti-aliasing (turn off on slow GPUs). */
  effects: boolean;
  cash: number;
  mission: Mission | null;
  deliveries: number;
  hud: Hud;
  /** Player health 0–100 (on foot and in cars). 0 = wasted. */
  health: number;
  /** Wanted level 0–5 stars. */
  wanted: number;
  /** GPS: waypoint set on the big map, and the route to it along the roads (local metres). */
  waypoint: Vec2 | null;
  route: Vec2[] | null;
  weather: 'clear' | 'rain' | 'fog';
  photoMode: boolean;
  muted: boolean;
  showPhotos: boolean;
  set: (patch: Partial<GameState>) => void;
  addVehicle: (v: Omit<VehicleSpawn, 'id'>) => number;
  removeVehicle: (id: number) => void;
}

export const useGame = create<GameState>()(
  persist(
    (set, get) => ({
      status: 'loading',
      progress: { stage: 'Starting', loaded: 0 },
      chunks: [],
      detailCells: [],
  landmarkZones: [],
      streaming: 0,
      mode: 'foot',
      vehicleId: null,
      vehicles: [],
      nextVehicleId: 1,
      paused: false,
      showMap: false,
      showHelp: true,
      time: 'day',
      shadows: true,
      effects: true,
      cash: 0,
      mission: null,
      deliveries: 0,
      hud: { x: 0, z: 0, heading: 0, cameraHeading: 0, speed: 0, street: '' },
      health: 100,
      wanted: 0,
      waypoint: null,
      route: null,
      weather: 'clear',
      photoMode: false,
      muted: false,
      showPhotos: false,
      set: (patch) => set(patch),
      addVehicle: (v) => {
        const id = get().nextVehicleId;
        set((s) => ({ vehicles: [...s.vehicles, { ...v, id }], nextVehicleId: id + 1 }));
        return id;
      },
      removeVehicle: (id) => set((s) => ({ vehicles: s.vehicles.filter((v) => v.id !== id) })),
    }),
    {
      // Progress and settings survive reloads (browser storage; private windows just start fresh).
      // Old name kept on purpose: renaming the key would wipe everyone's saved progress.
      name: 'openstreets-save',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        cash: s.cash,
        deliveries: s.deliveries,
        time: s.time,
        weather: s.weather,
        shadows: s.shadows,
        effects: s.effects,
        showHelp: s.showHelp,
        muted: s.muted,
      }),
    },
  ),
);

if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
  (window as unknown as { __store?: unknown }).__store = useGame;
}
