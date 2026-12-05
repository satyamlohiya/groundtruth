import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { Chunk, Vec2, World } from '@groundtruth/osm';

export type Mode = 'foot' | 'car' | 'heli' | 'bike';
export type TimeOfDay = 'day' | 'dusk' | 'night';

export interface VehicleSpawn {
  id: number;
  p: Vec2;
  /** Yaw in radians: 0 = facing +x (east), positive = turning left (towards north / -z). */
  heading: number;
  color: string;
  model: CarModel;
  /** Exact car model file (a parked car you got into keeps its look). */
  file?: string;
}

export type CarModel = 'sedan' | 'hatch' | 'van' | 'taxi' | 'sport';

/** A rideable two-wheeler (parked, or the one you're on). */
export interface BikeSpawn {
  id: number;
  p: Vec2;
  /** Yaw, as VehicleSpawn.heading. */
  heading: number;
  model: BikeModel;
  /** Which 3D model (scene/prop-models.ts BIKE_VARIANTS); the kind's first one if unset. */
  variant?: string;
}

export type BikeModel = 'motorbike' | 'scooter' | 'bicycle';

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
  /** km/h when driving or flying. */
  speed: number;
  /** Metres above the ground when flying. */
  altitude: number;
  street: string;
}

interface GameState {
  status: 'loading' | 'ready' | 'error';
  /** Loading screen: current step, bytes (Overpass), map share done 0..1, extra detail line. */
  progress: { stage: string; loaded: number; map?: number; detail?: string };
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
  /** Parked cars (scene/parked-cars.tsx) that became drivable vehicles: keys of their spots. */
  parkedTaken: string[];
  /** Rideable motorbikes / scooters, and the one you're riding (mode 'bike'). */
  bikes: BikeSpawn[];
  bikeId: number | null;
  /** Where the helicopter starts (an open spot near the player), if there's room for one. */
  heliPad: Vec2 | null;
  nextVehicleId: number;
  paused: boolean;
  showMap: boolean;
  showHelp: boolean;
  time: TimeOfDay;
  shadows: boolean;
  /** Ambient occlusion, bloom and anti-aliasing (turn off on slow GPUs). */
  effects: boolean;
  /** 'fast': no ambient occlusion, bloom only at night, small shadow area, lower resolution. */
  quality: 'fast' | 'high';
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
  cameraView: CameraView;
  /** Who you play as (characters.ts). */
  character: string;
  /** Delivery jobs on/off (off by default: free roam). */
  missions: boolean;
  /** Cheats (see cheats.ts). */
  cheats: Cheats;
  showCheats: boolean;
  /** The in-game phone (T). */
  showPhone: boolean;
  set: (patch: Partial<GameState>) => void;
  addVehicle: (v: Omit<VehicleSpawn, 'id'>) => number;
  addBike: (b: Omit<BikeSpawn, 'id'>) => number;
  removeVehicle: (id: number) => void;
}

/** Camera views, cycled with V (and the camera button). */
export const CAMERA_VIEWS = ['normal', 'close', 'far', 'top', 'first'] as const;
export type CameraView = (typeof CAMERA_VIEWS)[number];
export const CAMERA_VIEW_LABELS: Record<CameraView, string> = {
  normal: 'Normal',
  close: 'Close',
  far: 'Far',
  top: 'Overhead',
  first: 'First person',
};

export interface Cheats {
  /** No wanted stars, so no police. */
  noPolice: boolean;
  /** The player takes no damage. */
  godMode: boolean;
  /** The car you drive takes no damage. */
  ironCar: boolean;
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
      parkedTaken: [],
      bikes: [],
      bikeId: null,
      nextVehicleId: 1,
      paused: false,
      showMap: false,
      showHelp: true,
      time: 'day',
      shadows: true,
      effects: true,
      quality: 'fast',
      cash: 0,
      mission: null,
      deliveries: 0,
      hud: { x: 0, z: 0, heading: 0, cameraHeading: 0, speed: 0, altitude: 0, street: '' },
      health: 100,
      wanted: 0,
      waypoint: null,
      heliPad: null,
      route: null,
      weather: 'clear',
      photoMode: false,
      muted: false,
      showPhotos: false,
      cameraView: 'normal',
      character: 'remy',
      missions: false,
      cheats: { noPolice: false, godMode: false, ironCar: false },
      showCheats: false,
      showPhone: false,
      set: (patch) => set(patch),
      addVehicle: (v) => {
        const id = get().nextVehicleId;
        set((s) => ({ vehicles: [...s.vehicles, { ...v, id }], nextVehicleId: id + 1 }));
        return id;
      },
      addBike: (b) => {
        const id = get().nextVehicleId;
        set((s) => ({ bikes: [...s.bikes, { ...b, id }], nextVehicleId: id + 1 }));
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
        quality: s.quality,
        showHelp: s.showHelp,
        muted: s.muted,
        cameraView: s.cameraView,
        character: s.character,
        missions: s.missions,
        cheats: s.cheats,
      }),
    },
  ),
);

if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
  (window as unknown as { __store?: unknown }).__store = useGame;
}
