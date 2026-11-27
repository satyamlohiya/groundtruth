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
  rain: number;
  night: boolean;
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
  private noise!: AudioBuffer;
  private nextDistantHorn = 0;

  get started() {
    return this.ctx !== null;
  }

  /** Must be called from a user gesture (browser autoplay rules). */
  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
    this.ambienceGain = this.loopNoise('lowpass', 420, 0.7, 0);
    this.rainGain = this.loopNoise('highpass', 2800, 0.5, 0);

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

  private loopNoise(type: BiquadFilterType, freq: number, q: number, gain: number): GainNode {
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
    src.connect(f).connect(g).connect(this.master);
    src.start();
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
    ramp(this.engineFilter.frequency, 300 + rpm * 900 + f.throttle * 900, 0.05);
    ramp(this.engineGain.gain, f.driving ? 0.05 + f.throttle * 0.07 + rpm * 0.04 : 0, 0.1);

    ramp(this.screechGain.gain, f.driving && f.slip > 3 ? Math.min(0.25, (f.slip - 3) * 0.04) : 0, 0.05);
    ramp(this.sirenGain.gain, f.siren ? 0.05 : 0, 0.3);
    ramp(this.ambienceGain.gain, (f.night ? 0.05 : 0.12) * (1 - f.rain * 0.5), 0.5);
    ramp(this.rainGain.gain, f.rain * 0.12, 0.5);

    // An occasional far-off car horn (daytime).
    if (!f.night && t > this.nextDistantHorn) {
      this.nextDistantHorn = t + 8 + Math.random() * 18;
      if (this.nextDistantHorn > 10) this.distantHorn();
    }
  }

  setHorn(on: boolean) {
    if (!this.ctx) return;
    this.hornGain.gain.setTargetAtTime(on ? 0.12 : 0, this.ctx.currentTime, 0.02);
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
    g.gain.setValueAtTime(Math.min(1, 0.25 + strength * 0.05), t);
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
    o.connect(f).connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.8);
  }

  suspend() {
    void this.ctx?.suspend();
  }
}

export const gameAudio = new GameAudio();
