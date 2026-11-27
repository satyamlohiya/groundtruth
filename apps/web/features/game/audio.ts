import type { Soundscape } from './soundscape';

/**
 * Synthesised game audio (Web Audio API, no files): engine, tyre screech, horn, crash thumps,
 * police siren, city ambience and rain. One graph built on the first user gesture; `update()`
 * moves parameters ~20x a second.
 */

export interface AudioFrame {
  /** Player is driving. */
  driving: boolean;
  /** |forward speed| m/s of the player's car. */
  speed: number;
  /** 0..1 throttle (W/S held). */
  throttle: number;
  /** Sideways slide speed m/s (tyre screech). */
  slip: number;
  siren: boolean;
  /** Helicopter rotor 0..1 (spin × closeness to the listener). */
  rotor: number;
  rain: number;
  night: boolean;
  /** What's around the listener (ambience mix). */
  scape: Soundscape;
  /** Inside a building: the street is muffled. */
  indoor: boolean;
  /** Silence everything (muted or paused). */
  silent: boolean;
}

class GameAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineA!: OscillatorNode;
  private engineB!: OscillatorNode;
  private engineFilter!: BiquadFilterNode;
  private engineGain!: GainNode;
  private screechGain!: GainNode;
  private ambienceGain!: GainNode;
  private rainGain!: GainNode;
  private sirenOsc!: OscillatorNode;
  private sirenGain!: GainNode;
  private hornGain!: GainNode;
  private rotorGain!: GainNode;
  private rotorLfo!: OscillatorNode;
  private noise!: AudioBuffer;
  private nextDistantHorn = 0;
  // City ambience layers.
  /** Everything ambient goes through here: muffled inside cars and buildings. */
  private ambBus!: GainNode;
  private ambMuffle!: BiquadFilterNode;
  private trafficGain!: GainNode;
  private trafficFilter!: BiquadFilterNode;
  private crowdGain!: GainNode;
  private crowdFilter!: BiquadFilterNode;
  private crowdLevel = 0;
  private waterGain!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private cricketGain!: GainNode;
  private nextBird = 0;
  private nextSiren = 30;
  private birdLevel = 0;
  private builtLevel = 0;

  get started() {
    return this.ctx !== null;
  }

  /** Must be called from a user gesture (browser autoplay rules). */
  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    // 2 s of white noise, reused by every noisy sound.
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // Engine: two detuned oscillators through a lowpass that opens with revs.
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 400;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter.connect(this.engineGain).connect(this.master);
    this.engineA = ctx.createOscillator();
    this.engineA.type = 'sawtooth';
    this.engineB = ctx.createOscillator();
    this.engineB.type = 'square';
    this.engineB.detune.value = -1200 + 7;
    const bGain = ctx.createGain();
    bGain.gain.value = 0.6;
    this.engineA.connect(this.engineFilter);
    this.engineB.connect(bGain).connect(this.engineFilter);
    this.engineA.start();
    this.engineB.start();

    this.screechGain = this.loopNoise('bandpass', 2600, 6, 0);
    this.rainGain = this.loopNoise('highpass', 2800, 0.5, 0);

    // --- City ambience: layers mixed from what's around you (soundscape.ts). ---
    this.ambMuffle = ctx.createBiquadFilter();
    this.ambMuffle.type = 'lowpass';
    this.ambMuffle.frequency.value = 18000;
    this.ambBus = ctx.createGain();
    this.ambBus.connect(this.ambMuffle).connect(this.master);
    // Distant city hum: deep rumble of the whole city.
    this.ambienceGain = this.loopNoise('lowpass', 220, 0.7, 0, this.ambBus);
    // Nearby traffic: road roar whose brightness follows how close the cars are.
    this.trafficGain = this.loopNoise('lowpass', 600, 0.5, 0, this.ambBus);
    this.trafficFilter = this.lastFilter;
    // Crowd murmur: band-passed noise whose band and level wander at syllable rate (see update).
    this.crowdGain = this.loopNoise('bandpass', 900, 1.4, 0, this.ambBus);
    this.crowdFilter = this.lastFilter;
    // Water lapping: low noise swelling with a slow LFO.
    {
      const g = this.loopNoise('lowpass', 480, 1.5, 1, this.ambBus);
      const swell = ctx.createOscillator();
      swell.frequency.value = 0.23;
      const depth = ctx.createGain();
      depth.gain.value = 0.5;
      swell.connect(depth).connect(g.gain);
      swell.start();
      this.waterGain = ctx.createGain();
      this.waterGain.gain.value = 0;
      g.disconnect();
      g.connect(this.waterGain).connect(this.ambBus);
    }
    // Wind: soft low noise; its filter drifts so it gusts (open areas, rooftops, the helicopter).
    this.windGain = this.loopNoise('bandpass', 300, 0.6, 0, this.ambBus);
    this.windFilter = this.lastFilter;
    // Crickets (parks at night): a high tone chopped fast, pulsing slowly.
    {
      const o = ctx.createOscillator();
      o.frequency.value = 4300;
      const chop = ctx.createGain();
      chop.gain.value = 0;
      const fast = ctx.createOscillator();
      fast.type = 'square';
      fast.frequency.value = 28;
      const fastDepth = ctx.createGain();
      fastDepth.gain.value = 0.5;
      fast.connect(fastDepth).connect(chop.gain);
      const pulse = ctx.createGain();
      pulse.gain.value = 0.5;
      const slow = ctx.createOscillator();
      slow.type = 'square';
      slow.frequency.value = 0.8;
      const slowDepth = ctx.createGain();
      slowDepth.gain.value = 0.5;
      slow.connect(slowDepth).connect(pulse.gain);
      this.cricketGain = ctx.createGain();
      this.cricketGain.gain.value = 0;
      o.connect(chop).connect(pulse).connect(this.cricketGain).connect(this.ambBus);
      o.start();
      fast.start();
      slow.start();
    }

    // Siren: an oscillator whose pitch is switched by a slow square LFO (two-tone).
    this.sirenOsc = ctx.createOscillator();
    this.sirenOsc.type = 'triangle';
    this.sirenOsc.frequency.value = 720;
    const lfo = ctx.createOscillator();
    lfo.type = 'square';
    lfo.frequency.value = 0.9;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 160;
    lfo.connect(lfoGain).connect(this.sirenOsc.frequency);
    this.sirenGain = ctx.createGain();
    this.sirenGain.gain.value = 0;
    this.sirenOsc.connect(this.sirenGain).connect(this.master);
    this.sirenOsc.start();
    lfo.start();

    // Rotor: low noise "whup-whup", pulsed by an LFO at the blade rate.
    {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 320;
      lp.Q.value = 1.2;
      const chop = ctx.createGain();
      chop.gain.value = 0.5;
      this.rotorLfo = ctx.createOscillator();
      this.rotorLfo.frequency.value = 6;
      const depth = ctx.createGain();
      depth.gain.value = 0.5;
      this.rotorLfo.connect(depth).connect(chop.gain);
      this.rotorGain = ctx.createGain();
      this.rotorGain.gain.value = 0;
      src.connect(lp).connect(chop).connect(this.rotorGain).connect(this.master);
      src.start();
      this.rotorLfo.start();
    }

    // Horn: two square tones gated by a gain.
    this.hornGain = ctx.createGain();
    this.hornGain.gain.value = 0;
    const hornFilter = ctx.createBiquadFilter();
    hornFilter.type = 'lowpass';
    hornFilter.frequency.value = 1800;
    hornFilter.connect(this.hornGain).connect(this.master);
    for (const f of [392, 494]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      o.connect(hornFilter);
      o.start();
    }
  }

  /** Filter of the last loopNoise() (for layers that move their filter). */
  private lastFilter!: BiquadFilterNode;

  private loopNoise(
    type: BiquadFilterType,
    freq: number,
    q: number,
    gain: number,
    out?: AudioNode,
  ): GainNode {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = gain;
    src
      .connect(f)
      .connect(g)
      .connect(out ?? this.master);
    // Random start so layers sharing the noise buffer don't play in lockstep.
    src.start(0, Math.random() * 2);
    this.lastFilter = f;
    return g;
  }

  update(f: AudioFrame) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const ramp = (p: AudioParam, v: number, tc = 0.08) => p.setTargetAtTime(v, t, tc);
    ramp(this.master.gain, f.silent ? 0 : 0.8, 0.15);

    // Engine: idle ~45 Hz, up to ~190 Hz; fake gear changes so it doesn't whine forever.
    const gear = Math.min(4, Math.floor(f.speed / 9));
    const inGear = (f.speed - gear * 9) / 9;
    const rpm = f.speed < 0.5 ? 0 : 0.25 + inGear * 0.75;
    const freq = 42 + rpm * (110 + gear * 10) + f.throttle * 12;
    ramp(this.engineA.frequency, freq, 0.05);
    ramp(this.engineB.frequency, freq, 0.05);
    // Darker filter: the raw saw/square buzz was harsh at high revs.
    ramp(this.engineFilter.frequency, 250 + rpm * 600 + f.throttle * 500, 0.05);
    ramp(this.engineGain.gain, f.driving ? 0.02 + f.throttle * 0.03 + rpm * 0.02 : 0, 0.1);

    ramp(
      this.screechGain.gain,
      f.driving && f.slip > 3 ? Math.min(0.13, (f.slip - 3) * 0.025) : 0,
      0.05,
    );
    ramp(this.sirenGain.gain, f.siren ? 0.05 : 0, 0.3);
    ramp(this.rotorLfo.frequency, 4 + f.rotor * 13, 0.2);
    ramp(this.rotorGain.gain, f.rotor * 0.9, 0.2);
    ramp(this.rainGain.gain, f.rain * (f.indoor ? 0.03 : 0.12), 0.5);
    this.ambience(f, t, ramp);
  }

  /** City ambience mix from the soundscape. */
  private ambience(
    f: AudioFrame,
    t: number,
    ramp: (p: AudioParam, v: number, tc?: number) => void,
  ) {
    const sc = f.scape;
    const day = f.night ? 0 : 1;
    const dry = 1 - f.rain * 0.6;
    // Inside a car or building the outside world is quieter and duller.
    ramp(this.ambBus.gain, f.indoor ? 0.35 : f.driving ? 0.55 : 1, 0.4);
    ramp(this.ambMuffle.frequency, f.indoor ? 600 : f.driving ? 2200 : 18000, 0.4);

    const street = 1 - sc.altitude * 0.8;
    this.builtLevel = sc.built;
    ramp(this.ambienceGain.gain, (0.03 + sc.built * 0.1) * (f.night ? 0.55 : 1) * street, 1);
    ramp(this.trafficGain.gain, sc.traffic * 0.1 * street, 0.3);
    ramp(this.trafficFilter.frequency, 380 + sc.traffic * 1400, 0.3);

    // Crowd: busy streets by day; wander the band and level so it babbles instead of hissing.
    this.crowdLevel = sc.built * (0.25 + day * 0.75) * dry * street * (1 - sc.green * 0.5);
    ramp(this.crowdFilter.frequency, 550 + Math.random() * 1100, 0.04);
    ramp(this.crowdGain.gain, this.crowdLevel * 0.05 * (0.5 + Math.random()), 0.05);

    ramp(this.waterGain.gain, sc.water * 0.07 * street, 0.8);

    // Wind: open ground, height and bad weather; gusts by wandering the filter.
    const wind = Math.min(1, (1 - sc.built) * 0.35 + sc.altitude * 0.9 + f.rain * 0.3);
    ramp(this.windGain.gain, wind * 0.09, 0.8);
    ramp(this.windFilter.frequency, 220 + Math.random() * 260 + sc.altitude * 200, 0.6);

    ramp(this.cricketGain.gain, f.night ? sc.green * 0.006 * dry : 0, 1);

    // Birds in green places by day.
    this.birdLevel = day * sc.green * dry * street;
    if (this.birdLevel > 0.08 && t > this.nextBird) {
      this.nextBird = t + 0.4 + Math.random() * (5 / this.birdLevel);
      this.bird(this.birdLevel);
    }
    // An occasional far-off car horn (daytime, among traffic).
    if (!f.night && t > this.nextDistantHorn) {
      this.nextDistantHorn = t + 8 + Math.random() * 18;
      if (this.nextDistantHorn > 10 && sc.built + sc.traffic > 0.25) this.distantHorn();
    }
    // A siren somewhere in the city now and then (not when it's you they're after).
    if (t > this.nextSiren) {
      this.nextSiren = t + 50 + Math.random() * 90;
      if (!f.siren && this.builtLevel > 0.3) this.distantSiren();
    }
  }

  /** One bird: a few quick whistled notes. */
  private bird(level: number) {
    const ctx = this.ctx!;
    const t0 = ctx.currentTime;
    const base = 2400 + Math.random() * 2600;
    const notes = 1 + Math.floor(Math.random() * 4);
    const gain = 0.012 + level * 0.018;
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.random() * 1.6 - 0.8;
    pan.connect(this.ambBus);
    for (let i = 0; i < notes; i++) {
      const t = t0 + i * (0.09 + Math.random() * 0.08);
      const len = 0.05 + Math.random() * 0.08;
      const o = ctx.createOscillator();
      o.frequency.setValueAtTime(base * (0.9 + Math.random() * 0.2), t);
      o.frequency.exponentialRampToValueAtTime(base * (Math.random() < 0.5 ? 1.35 : 0.75), t + len);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0005, t + len);
      o.connect(g).connect(pan);
      o.start(t);
      o.stop(t + len + 0.02);
    }
  }

  /** A police/ambulance siren far away: faint, muffled, fading in and out. */
  private distantSiren() {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const dur = 7 + Math.random() * 5;
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = 700;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.35;
    const depth = ctx.createGain();
    depth.gain.value = 180;
    lfo.connect(depth).connect(o.frequency);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 1100;
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(Math.random() * 2 - 1, t);
    pan.pan.linearRampToValueAtTime(Math.random() * 2 - 1, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.01, t + dur * 0.4);
    g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(f).connect(g).connect(pan).connect(this.ambBus);
    o.start(t);
    lfo.start(t);
    o.stop(t + dur);
    lfo.stop(t + dur);
  }

  setHorn(on: boolean) {
    if (!this.ctx) return;
    this.hornGain.gain.setTargetAtTime(on ? 0.08 : 0, this.ctx.currentTime, 0.02);
  }

  /** A crash: low thump, louder for harder hits. */
  thump(strength: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 180;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(Math.min(0.6, 0.15 + strength * 0.035), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + 0.5);
  }

  private distantHorn() {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = 380 + Math.random() * 120;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 900;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.012, t + 0.03);
    g.gain.setValueAtTime(0.012, t + 0.25 + Math.random() * 0.3);
    g.gain.linearRampToValueAtTime(0, t + 0.7);
    o.connect(f).connect(g).connect(this.ambBus);
    o.start(t);
    o.stop(t + 0.8);
  }

  suspend() {
    void this.ctx?.suspend();
  }
}

export const gameAudio = new GameAudio();
