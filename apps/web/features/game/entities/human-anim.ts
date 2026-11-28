import {
  AnimationMixer,
  Box3,
  Matrix4,
  Quaternion,
  Vector3,
  type AnimationAction,
  type AnimationClip,
  type Bone,
  type Object3D,
} from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Motion-captured animation for the Mixamo people (clips merged into each GLB by tools/models from
 * assets/incoming/animations/*.fbx). One `HumanAnimator` per character blends:
 *  - locomotion: idle / walk / run / sprint, phase-synced and played at the rate that matches the
 *    actual ground speed (stride matching, so the feet don't slide);
 *  - jumps (standing and running) whose airborne part follows the physics, a falling loop and landings;
 *  - attacks: a punch combo (jab, cross, hook, elbow) and three kicks, with a hit event at the
 *    moment of contact;
 *  - knock-downs and a small procedural recoil when hit.
 *
 * Clips are prepared once per model (`prepareHumanClips`): the root drift is removed (movement comes
 * from the game), the jump clips lose their own lift (physics provides the height), and contact /
 * take-off / foot-phase times are measured by sampling the skeleton.
 */

export const HUMAN_HEIGHT = 1.76;

export const PUNCHES = ['punch-jab', 'punch-cross', 'punch-hook', 'punch-elbow'] as const;
export const KICKS = ['kick-1', 'kick-2', 'kick-3'] as const;
const AIR = new Set(['jump', 'run-jump', 'fall', 'land']);
const LOCO = new Set(['walk', 'run', 'sprint']);

export interface ClipMeta {
  clip: AnimationClip;
  duration: number;
  /** Root speed baked into the clip (m/s), before it was removed. */
  speed: number;
  /** Distance covered per cycle (m). */
  stride: number;
  /** Normalised time where the left foot is furthest forward (aligns the locomotion cycles). */
  phase0: number;
  /** Jumps: when the feet leave / touch the ground (s). */
  takeoff: number;
  touchdown: number;
  /** Attacks: time of contact (s) and how far ahead of the body the fist/foot gets (m). */
  hit: number;
  reach: number;
}

export interface HumanClips {
  meta: Map<string, ClipMeta>;
}

const prepared = new WeakMap<GLTF, HumanClips | null>();
const v = new Vector3();

/** Prepare a character's clips once (mutates the GLTF's clips; call before cloning). */
export function prepareHumanClips(gltf: GLTF): HumanClips | null {
  if (prepared.has(gltf)) return prepared.get(gltf)!;
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const rootInv = new Matrix4().copy(root.matrixWorld).invert();
  const box = new Box3().setFromObject(root);
  const scale = HUMAN_HEIGHT / (box.max.y - box.min.y || 1);
  const ground = box.min.y;
  const bones: Bone[] = [];
  root.traverse((o) => void ((o as Bone).isBone && bones.push(o as Bone)));
  const find = (suffix: string) => bones.find((b) => b.name.endsWith(suffix));
  const hips = find('Hips');
  const feet = ['LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase'].map(find).filter((b): b is Bone => !!b);
  const footL = find('LeftFoot');
  const footR = find('RightFoot');
  const limbs = ['LeftHand', 'RightHand', 'LeftFoot', 'RightFoot'].map(find).filter((b): b is Bone => !!b);
  const clips = gltf.animations.filter((c) => !c.name.includes('|'));
  if (!hips?.parent || !footL || !footR || !clips.some((c) => c.name === 'idle') || !clips.some((c) => c.name === 'walk')) {
    prepared.set(gltf, null);
    return null;
  }
  // Hips track values live in the hips' parent space; M maps them to the body (character) space.
  const M = new Matrix4().multiplyMatrices(rootInv, hips.parent.matrixWorld);
  const Mi = M.clone().invert();
  const hipsTrackName = `${hips.name}.position`;

  const saved = bones.map((b) => [b, b.position.clone(), b.quaternion.clone(), b.scale.clone()] as const);
  const mixer = new AnimationMixer(root);
  const body = (b: Object3D) => b.getWorldPosition(v).applyMatrix4(rootInv);
  /** Pose the skeleton at each keyframe time of `clip` and call `fn`. */
  const sample = (clip: AnimationClip, times: ArrayLike<number>, fn: (i: number) => void) => {
    const a = mixer.clipAction(clip);
    a.play();
    for (let i = 0; i < times.length; i++) {
      a.time = times[i]!;
      mixer.update(0);
      root.updateMatrixWorld(true);
      fn(i);
    }
    a.stop();
  };
  const minFoot = () => Math.min(...feet.map((b) => body(b).y)) - ground;

  const meta = new Map<string, ClipMeta>();
  let rest = 0;
  // Idle first: its standing foot height is the "on the ground" reference for the jumps.
  clips.sort((a, b) => (a.name === 'idle' ? -1 : b.name === 'idle' ? 1 : 0));
  for (const clip of clips) {
    // Only rotations drive the bones, plus the hips position (scale/position keys on every bone
    // are constant: dropping them makes each mixer ~3x cheaper).
    const hipsTrack = clip.tracks.find((t) => t.name === hipsTrackName);
    clip.tracks = clip.tracks.filter((t) => t.name.endsWith('.quaternion') || t === hipsTrack);
    const m: ClipMeta = { clip, duration: clip.duration, speed: 0, stride: 0, phase0: 0, takeoff: 0, touchdown: clip.duration, hit: 0, reach: 0 };
    meta.set(clip.name, m);
    if (!hipsTrack) continue;
    const times = hipsTrack.times;
    const vals = hipsTrack.values;
    const n = times.length;
    const T = times[n - 1]! - times[0]!;
    // Remove the horizontal drift (the clips weren't exported "in place"): the game moves the body.
    const first = new Vector3().fromArray(vals, 0).applyMatrix4(M);
    const drift = new Vector3().fromArray(vals, (n - 1) * 3).applyMatrix4(M).sub(first);
    drift.y = 0;
    if (T > 0) {
      m.speed = (drift.length() * scale) / T;
      for (let i = 0; i < n; i++) {
        v.fromArray(vals, i * 3).applyMatrix4(M).addScaledVector(drift, -(times[i]! - times[0]!) / T);
        v.applyMatrix4(Mi).toArray(vals, i * 3);
      }
    }
    m.stride = m.speed * clip.duration;

    if (clip.name === 'idle') {
      sample(clip, [0], () => void (rest = minFoot()));
    } else if (AIR.has(clip.name)) {
      // How far the feet are off the ground: the clip's own jump height, which physics replaces.
      const lift: number[] = [];
      sample(clip, times, () => lift.push(Math.max(0, minFoot() - rest)));
      const thr = 0.05 / scale;
      let peak = 0;
      for (let i = 1; i < n; i++) if (lift[i]! > lift[peak]!) peak = i;
      if (lift[peak]! > thr) {
        let a = peak;
        while (a > 0 && lift[a]! > thr) a--;
        let b = peak;
        while (b < n - 1 && lift[b]! > thr) b++;
        m.takeoff = times[a]!;
        m.touchdown = times[b]!;
      }
      for (let i = 0; i < n; i++) {
        v.fromArray(vals, i * 3).applyMatrix4(M);
        v.y -= lift[i]!;
        v.applyMatrix4(Mi).toArray(vals, i * 3);
      }
    } else if (LOCO.has(clip.name)) {
      let best = -Infinity;
      sample(clip, times, (i) => {
        const d = body(footL).z - body(footR).z;
        if (d > best) {
          best = d;
          m.phase0 = times[i]! / clip.duration;
        }
      });
    } else if (clip.name.startsWith('punch') || clip.name.startsWith('kick')) {
      // Contact = the fist / foot furthest forward (the body faces +z).
      let best = -Infinity;
      sample(clip, times, (i) => {
        for (const b of limbs) {
          const z = body(b).z;
          if (z > best) {
            best = z;
            m.hit = times[i]!;
          }
        }
      });
      m.reach = best * scale;
    }
  }
  mixer.uncacheRoot(root);
  for (const [b, p, q, s] of saved) {
    b.position.copy(p);
    b.quaternion.copy(q);
    b.scale.copy(s);
  }
  root.updateMatrixWorld(true);
  const out = { meta };
  prepared.set(gltf, out);
  return out;
}

/* ------------------------------------------------------------------ */

type LayerKind = 'jump' | 'fall' | 'land' | 'attack' | 'down';

interface Layer {
  kind: LayerKind;
  meta: ClipMeta;
  action: AnimationAction;
  time: number;
  /** Playback rate; 0 = time set by hand each frame. */
  rate: number;
  loop: boolean;
  w: number;
  /** Seconds to fade in / out. */
  fadeIn: number;
  fadeOut: number;
  ending: boolean;
  /** Jumps: clip time at take-off. */
  start?: number;
  /** Attack bookkeeping. */
  fired?: boolean;
  attack?: 'punch' | 'kick';
}

export interface AnimInput {
  /** Ground speed (m/s). */
  speed: number;
  grounded: boolean;
  /** Vertical velocity (m/s). */
  vy: number;
}

export interface HitEvent {
  kind: 'punch' | 'kick';
  clip: string;
  /** How far in front of the body the blow reaches (m). */
  reach: number;
}

const qa = new Quaternion();
const qb = new Quaternion();

export class HumanAnimator {
  readonly mixer: AnimationMixer;
  private meta: Map<string, ClipMeta>;
  private actions = new Map<string, AnimationAction>();
  private layers: Layer[] = [];
  private locoW = 1;
  private phase = Math.random();
  private idleTime = Math.random() * 8;
  private speed = 0;
  private airTime = 0;
  private fallTime = 0;
  private v0 = 5;
  private combo = { punch: 0, kick: 0, lastAt: -10 };
  private queued: 'punch' | 'kick' | null = null;
  private clock = 0;
  private hits: HitEvent[] = [];
  private heavyLand = 0;
  private recoilT = 0;
  private recoilAxis = new Vector3(1, 0, 0);
  private spine: { bone: Bone; p: Quaternion; pInv: Quaternion }[] = [];
  /** Scales the player's movement while attacking / after a heavy landing. */
  moveScale = 1;

  constructor(body: Object3D, clips: HumanClips) {
    this.meta = clips.meta;
    this.mixer = new AnimationMixer(body);
    for (const [name, m] of this.meta) {
      const a = this.mixer.clipAction(m.clip);
      a.play();
      a.weight = name === 'idle' ? 1 : 0;
      this.actions.set(name, a);
    }
    // Start in the idle pose (never the T-pose bind pose, even before the first update).
    this.mixer.update(0);
    // Spine / neck for the hit recoil, with their parents' rest orientation in body space.
    body.updateMatrixWorld(true);
    const inv = new Matrix4().copy(body.matrixWorld).invert();
    const t = new Vector3();
    const s = new Vector3();
    body.traverse((o) => {
      if (!(o as Bone).isBone || !/(Spine1|Neck)$/.test(o.name) || !o.parent) return;
      const p = new Quaternion();
      new Matrix4().multiplyMatrices(inv, o.parent.matrixWorld).decompose(t, p, s);
      this.spine.push({ bone: o as Bone, p, pInv: p.clone().invert() });
    });
  }

  private get current(): Layer | undefined {
    const l = this.layers[this.layers.length - 1];
    return l && !l.ending ? l : undefined;
  }

  private push(kind: LayerKind, name: string, o: { time?: number; rate?: number; loop?: boolean; fadeIn?: number; fadeOut?: number; attack?: 'punch' | 'kick' } = {}) {
    const meta = this.meta.get(name);
    const action = this.actions.get(name);
    if (!meta || !action) return undefined;
    for (const l of this.layers) l.ending = true;
    // The same clip can't fade out while it starts again: drop its old layer.
    this.layers = this.layers.filter((l) => l.action !== action);
    const layer: Layer = {
      kind,
      meta,
      action,
      time: o.time ?? 0,
      rate: o.rate ?? 1,
      loop: o.loop ?? false,
      w: 0,
      fadeIn: o.fadeIn ?? 0.15,
      fadeOut: o.fadeOut ?? 0.25,
      ending: false,
      attack: o.attack,
    };
    this.layers.push(layer);
    return layer;
  }

  private end(l: Layer | undefined, fadeOut?: number) {
    if (!l) return;
    l.ending = true;
    if (fadeOut !== undefined) l.fadeOut = fadeOut;
  }

  get kind(): LayerKind | 'loco' {
    return this.current?.kind ?? 'loco';
  }

  get attacking() {
    return this.current?.kind === 'attack';
  }

  /** Start a jump (call when physics launches with vertical speed `v0`). */
  jump(running: boolean, v0: number) {
    const name = running && this.meta.has('run-jump') ? 'run-jump' : 'jump';
    const m = this.meta.get(name);
    if (!m) return;
    this.v0 = v0;
    this.airTime = 0;
    // Standing jump: start in the push-off (skip most of the crouch: physics already left).
    const start = running ? m.takeoff : Math.max(0, m.takeoff - 0.16);
    const l = this.push('jump', name, { time: start, rate: 0, fadeIn: running ? 0.12 : 0.08, fadeOut: 0.2 });
    if (l) l.start = start;
  }

  /** Punch or kick. Presses during an attack are buffered into the combo. */
  attack(kind: 'punch' | 'kick'): boolean {
    const c = this.current;
    if (c && (c.kind === 'jump' || c.kind === 'fall' || c.kind === 'down')) return false;
    if (c?.kind === 'attack' && c.time < c.meta.hit + 0.25) {
      this.queued = kind;
      return true;
    }
    this.startAttack(kind);
    return true;
  }

  private startAttack(kind: 'punch' | 'kick') {
    const list = kind === 'punch' ? PUNCHES : KICKS;
    const names = list.filter((n) => this.meta.has(n));
    if (!names.length) return;
    // Combo: keep going through the list while presses come quickly, otherwise start over.
    if (this.clock - this.combo.lastAt > 1.4) {
      this.combo.punch = 0;
      this.combo.kick = 0;
    }
    const i = this.combo[kind] % names.length;
    this.combo[kind] = i + 1;
    this.combo.lastAt = this.clock;
    const m = this.meta.get(names[i]!)!;
    // Skip the slow wind-up of some clips: contact at most ~0.4 s after the press.
    const start = Math.max(0, m.hit - 0.45);
    this.push('attack', names[i]!, { time: start, rate: 1.15, fadeIn: 0.1, fadeOut: 0.3, attack: kind });
  }

  /** Knocked over (falls flailing); `settle` once lying on the ground, `getUp` to recover. */
  knockDown() {
    this.push('down', 'fall', { rate: 1.5, loop: true, fadeIn: 0.1, fadeOut: 0.8 });
  }
  settle() {
    const c = this.current;
    if (c?.kind === 'down') c.rate = 0;
  }
  getUp() {
    if (this.current?.kind === 'down') this.end(this.current, 0.8);
  }

  /** Back to plain locomotion at once (respawned somewhere else). */
  reset() {
    for (const l of this.layers) l.action.weight = 0;
    this.layers = [];
    this.locoW = 1;
    this.queued = null;
    this.recoilT = 0;
    this.heavyLand = 0;
    this.speed = 0;
  }

  /** Recoil from a blow coming along (dx, dz) in body space (body faces +z). */
  recoil(dx: number, dz: number) {
    // Bend away from the blow: rotate about the horizontal axis perpendicular to it.
    this.recoilAxis.set(dz, 0, -dx).normalize();
    this.recoilT = 0.45;
  }

  /** Hit events since the last call (moment of contact of each punch / kick). */
  consumeHits(): HitEvent[] {
    if (!this.hits.length) return this.hits;
    const h = this.hits;
    this.hits = [];
    return h;
  }

  update(dt: number, input: AnimInput) {
    this.clock += dt;
    this.speed += (input.speed - this.speed) * Math.min(1, dt * 8);
    let c = this.current;

    // Air: jumps follow the physics; walking off an edge becomes a fall.
    if (!input.grounded) {
      this.airTime += dt;
      if (c?.kind === 'fall') this.fallTime += dt;
    }
    if (c?.kind === 'jump') {
      const m = c.meta;
      const s = Math.min(1, Math.max(0, (this.v0 - input.vy) / (2 * this.v0)));
      const start = c.start ?? m.takeoff;
      c.time = Math.max(c.time, start + s * (m.touchdown - start));
      if (input.grounded && this.airTime > 0.1) this.land(c.meta.clip.name, false);
      else if (s >= 1 && !input.grounded) {
        this.fallTime = 0;
        this.push('fall', 'fall', { loop: true, fadeIn: 0.3 });
      }
    } else if (c?.kind === 'fall') {
      if (input.grounded) this.land('fall', this.fallTime > 0.7);
    } else if (!input.grounded && c?.kind !== 'down' && this.airTime > 0.3 && input.vy < -2.5) {
      this.fallTime = 0;
      this.push('fall', 'fall', { loop: true, fadeIn: 0.3 });
    }
    if (input.grounded) this.airTime = 0;

    c = this.current;
    if (c?.kind === 'land') {
      const moving = this.speed > 1;
      if (c.time >= c.meta.duration - 0.05 || (moving && c.time > c.meta.touchdown + (this.heavyLand > 0 ? 0.35 : 0.15))) this.end(c);
    } else if (c?.kind === 'attack') {
      const m = c.meta;
      if (!c.fired && c.time >= m.hit) {
        c.fired = true;
        this.hits.push({ kind: c.attack!, clip: m.clip.name, reach: m.reach });
      }
      if (this.queued && c.time >= m.hit + 0.12) {
        const k = this.queued;
        this.queued = null;
        this.startAttack(k);
      } else if (c.time >= m.duration - 0.05 || (this.speed > 1 && c.time > m.hit + 0.4)) {
        this.end(c);
        this.queued = null;
      }
    }
    this.heavyLand = Math.max(0, this.heavyLand - dt);
    c = this.current;
    this.moveScale = c?.kind === 'attack' ? (c.time < c.meta.hit + 0.2 ? 0.15 : 0.5) : this.heavyLand > 0 ? 0.3 : 1;

    // Advance layers and weights.
    for (const l of this.layers) {
      if (l.rate) {
        l.time += dt * l.rate;
        if (l.loop) l.time %= l.meta.duration;
        else l.time = Math.min(l.time, l.meta.duration);
      }
      l.w = l.ending ? Math.max(0, l.w - dt / l.fadeOut) : Math.min(1, l.w + dt / l.fadeIn);
    }
    this.layers = this.layers.filter((l) => {
      if (l.ending && l.w <= 0) {
        l.action.weight = 0;
        return false;
      }
      return true;
    });
    const special = this.current;
    this.locoW = special ? Math.max(0, this.locoW - dt / special.fadeIn) : Math.min(1, this.locoW + dt / 0.25);

    // Locomotion blend by speed, all cycles in phase.
    const loco = this.locoWeights(dt);
    let total = this.locoW;
    for (const l of this.layers) total += l.w;
    const k = total > 0 ? 1 / total : 0;
    for (const [name, a] of this.actions) {
      const lw = loco.get(name);
      a.weight = lw ? lw.w * this.locoW * k : 0;
      if (lw) a.time = lw.t;
    }
    for (const l of this.layers) {
      l.action.weight += l.w * k;
      l.action.time = l.time;
    }
    this.mixer.update(0);

    // Hit recoil on top of the clips.
    if (this.recoilT > 0) {
      this.recoilT = Math.max(0, this.recoilT - dt);
      const x = this.recoilT / 0.45;
      const ang = Math.sin(x * Math.PI) * 0.35 * x;
      qa.setFromAxisAngle(this.recoilAxis, ang);
      for (const j of this.spine) j.bone.quaternion.premultiply(qb.copy(j.pInv).multiply(qa).multiply(j.p));
    }
  }

  private land(from: string, heavy: boolean) {
    if (heavy && this.meta.has('land')) {
      const m = this.meta.get('land')!;
      this.heavyLand = 0.55;
      this.push('land', 'land', { time: Math.max(0, m.touchdown - 0.05), rate: 1.1, fadeIn: 0.08 });
    } else {
      const name = from === 'fall' ? 'jump' : from;
      const m = this.meta.get(name)!;
      // Running jumps land into the stride; standing jumps absorb with the knees.
      this.push('land', name, { time: m.touchdown, rate: name === 'run-jump' ? 1 : 1.35, fadeIn: 0.06, fadeOut: 0.25 });
    }
  }

  private locoOut = new Map<string, { w: number; t: number }>();
  private locoWeights(dt: number) {
    const out = this.locoOut;
    out.clear();
    const idle = this.meta.get('idle')!;
    const walk = this.meta.get('walk')!;
    const run = this.meta.get('run');
    const sprint = this.meta.get('sprint');
    const sp = Math.max(0, this.speed);
    // Nominal speed of each cycle (sprint is driven faster than its capture).
    const vW = walk.speed || 1.6;
    const vR = run ? run.speed || 5 : Infinity;
    const vS = sprint && run ? Math.max(sprint.speed, vR * 1.3) : Infinity;
    let a: ClipMeta = idle;
    let b: ClipMeta = walk;
    let f: number;
    if (sp <= vW) f = sp / vW;
    else if (run && sp <= vR) [a, b, f] = [walk, run, (sp - vW) / (vR - vW)];
    else if (run && sprint) [a, b, f] = [run, sprint, Math.min(1, (sp - vR) / (vS - vR))];
    else [a, b, f] = [walk, walk, 1];
    // Feet planted: advance the shared phase by distance / stride.
    const stride = a === idle ? b.stride : a.stride + (b.stride - a.stride) * f;
    if (stride > 0.01) this.phase = (this.phase + (sp * dt) / stride) % 1;
    this.idleTime = (this.idleTime + dt) % idle.duration;
    const put = (m: ClipMeta, weight: number) => {
      if (weight <= 0.001) return;
      const t = m === idle ? this.idleTime : ((this.phase + m.phase0) % 1) * m.duration;
      const prev = out.get(m.clip.name);
      out.set(m.clip.name, { w: (prev?.w ?? 0) + weight, t });
    };
    put(a, 1 - f);
    put(b, f);
    return out;
  }
}
