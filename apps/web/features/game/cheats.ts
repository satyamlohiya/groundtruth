import { useGame, type Cheats } from './store';
import { useStatus } from './wanted';

/** Settle everything a cheat switches on: clear stars, heal, repair the car. */
function settle(c: Cheats) {
  const s = useGame.getState();
  if (c.noPolice && s.wanted > 0) {
    s.set({ wanted: 0 });
    useStatus.setState({ searching: false });
  }
  if (c.godMode) s.set({ health: 100 });
  if (c.ironCar) repairCar();
}

/** Repair the car you're in (a wrecked car stays wrecked). */
export function repairCar(): boolean {
  const s = useGame.getState();
  if (s.mode !== 'car' || s.vehicleId === null) return false;
  const st = useStatus.getState();
  if (st.wrecked[s.vehicleId]) return false;
  useStatus.setState({ carHealth: { ...st.carHealth, [s.vehicleId]: 100 } });
  return true;
}

export function setCheat(key: keyof Cheats, on: boolean) {
  const s = useGame.getState();
  const cheats = { ...s.cheats, [key]: on };
  s.set({ cheats });
  settle(cheats);
}

export const CHEAT_INFO: { key: keyof Cheats; code: string; label: string; hint: string }[] = [
  { key: 'noPolice', code: 'NOCOPS', label: 'No police', hint: 'Never get wanted stars' },
  { key: 'godMode', code: 'GODMODE', label: 'Invincible', hint: 'You take no damage' },
  { key: 'ironCar', code: 'IRONCAR', label: 'Iron car', hint: 'Your car takes no damage' },
];

/** Codes that do something once (not a switch). */
export const ONE_SHOT_CODES: { code: string; hint: string }[] = [
  { code: 'EXPLORE', hint: 'All three cheats on: just explore' },
  { code: 'FIXCAR', hint: 'Repair the car you are in' },
  { code: 'HEAL', hint: 'Full health, no stars' },
];

/** Enter a cheat code. Returns a message for the player, or null if the code is unknown. */
export function enterCheat(raw: string): string | null {
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const s = useGame.getState();
  const toggle = CHEAT_INFO.find((c) => c.code === code);
  if (toggle) {
    const on = !s.cheats[toggle.key];
    setCheat(toggle.key, on);
    return `${toggle.label} ${on ? 'on' : 'off'}`;
  }
  switch (code) {
    case 'EXPLORE': {
      const cheats = { noPolice: true, godMode: true, ironCar: true };
      s.set({ cheats });
      settle(cheats);
      return 'Explore mode: no police, invincible, iron car';
    }
    case 'FIXCAR':
      return repairCar() ? 'Car repaired' : 'Get in a car first';
    case 'HEAL':
      s.set({ health: 100, wanted: 0 });
      useStatus.setState({ searching: false });
      return 'Healed, stars cleared';
    default:
      return null;
  }
}
