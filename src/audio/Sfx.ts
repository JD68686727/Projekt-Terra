/**
 * Synthesised sound via WebAudio (no audio files). The context is created only on
 * the first user gesture (autoplay policy). Every method is a safe no-op before
 * unlock or when WebAudio is unavailable.
 *
 * Signal chain: voices -> bus -> compressor -> master -> destination, plus a
 * generated-impulse reverb send for glassy / metallic / boomy sounds.
 */

/** Sound class of a destroyed cell (mapped from the material by the game). */
export type BreakKind = 'rock' | 'crystal' | 'ore' | 'metal' | 'core' | 'gold' | 'fire' | 'frost' | 'root';

/** Ambient bed per biome (index = biome number 0..4). */
const BIOME_BEDS: readonly { root: number; fifth: number; cutoff: number; wind: number; sparkle: number }[] = [
  { root: 55, fifth: 1.5, cutoff: 380, wind: 0.5, sparkle: 0 }, // Erde: warm, low
  { root: 48.99, fifth: 1.335, cutoff: 520, wind: 1, sparkle: 0 }, // Rote Wüste: dry, windy, darker interval
  { root: 61.74, fifth: 1.5, cutoff: 450, wind: 0.4, sparkle: 0.5 }, // Dschungel: dense, bird-like blips
  { root: 73.42, fifth: 1.5, cutoff: 700, wind: 0.7, sparkle: 1 }, // Eiswelt: thin, glassy
  { root: 65.41, fifth: 1.5, cutoff: 600, wind: 0.2, sparkle: 0.7 }, // Goldene Kruste: bell-like
];

/** Pentatonic ratios for crystal / gold chimes so chains sound musical rather than random. */
const PENTA = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 2];

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private bus: GainNode | null = null;
  private reverb: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private noise: AudioBuffer | null = null;
  private laserNodes: { g: GainNode; lp: BiquadFilterNode; o: OscillatorNode[]; grit: GainNode; gritBp: BiquadFilterNode } | null = null;
  private ambient: { g: GainNode; nodes: AudioScheduledSourceNode[]; lp: BiquadFilterNode; windG: GainNode } | null = null;
  private biome = 0;
  private lastBreak = 0;
  private breaksThisWindow = 0;
  private sparkleAt = 0;
  volume = 0.5;
  muted = false;

  /** Call from a user gesture handler. */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 12;
    comp.ratio.value = 5;
    comp.attack.value = 0.003;
    comp.release.value = 0.2;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.bus = ctx.createGain();
    this.bus.connect(comp);
    comp.connect(this.master);
    this.master.connect(this.analyser);
    this.master.connect(ctx.destination);
    // Reverb: exponentially decaying, progressively darker noise impulse.
    const conv = ctx.createConvolver();
    conv.buffer = this.makeImpulse(1.8);
    this.reverb = ctx.createGain();
    this.reverb.gain.value = 0.7;
    this.reverb.connect(conv);
    const wet = ctx.createGain();
    wet.gain.value = 0.35;
    conv.connect(wet).connect(comp);
    this.applyVolume();
    // 1 s of white noise reused for all noise-based voices.
    const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.noise = buf;
    this.setupLaser();
    this.startAmbient();
  }

  setVolume(v: number): void {
    this.volume = Math.min(1, Math.max(0, v));
    this.applyVolume();
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    this.applyVolume();
    return this.muted;
  }

  /** Pause/resume the audio context with the game (hidden tab, pause menu). */
  suspend(s: boolean): void {
    if (!this.ctx) return;
    if (s) void this.ctx.suspend();
    else void this.ctx.resume();
  }

  /** Releases the audio context (each new world creates a new Game, browsers cap open contexts). */
  dispose(): void {
    const ctx = this.ctx;
    this.ctx = null;
    this.laserNodes = null;
    this.ambient = null;
    if (ctx) void ctx.close().catch(() => undefined);
  }

  /** Peak amplitude (0..1) of the last audio block; for tests and clipping checks. */
  peak(): number {
    if (!this.analyser) return 0;
    const d = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(d);
    let m = 0;
    for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i]));
    return m;
  }

  private applyVolume(): void {
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume * 0.7, this.ctx.currentTime, 0.02);
  }

  private makeImpulse(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        lp += (Math.random() * 2 - 1 - lp) * (0.9 - 0.7 * t); // gets darker towards the tail
        d[i] = lp * Math.pow(1 - t, 2.6);
      }
    }
    return buf;
  }

  /** Routes a voice to the dry bus and (optionally) to the reverb. */
  private out(node: AudioNode, reverbAmount = 0): void {
    node.connect(this.bus!);
    if (reverbAmount > 0 && this.reverb) {
      const s = this.ctx!.createGain();
      s.gain.value = reverbAmount;
      node.connect(s).connect(this.reverb);
    }
  }

  /** One enveloped oscillator note. */
  private tone(type: OscillatorType, f0: number, t: number, dur: number, gain: number, opts: { f1?: number; attack?: number; rev?: number; detune?: number } = {}): void {
    const o = this.ctx!.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (opts.f1) o.frequency.exponentialRampToValueAtTime(opts.f1, t + dur);
    if (opts.detune) o.detune.value = opts.detune;
    const g = this.ctx!.createGain();
    const a = opts.attack ?? 0.004;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    this.out(g, opts.rev ?? 0);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  /** One enveloped, filtered noise burst. */
  private hit(t: number, dur: number, type: BiquadFilterType, f0: number, f1: number, q: number, gain: number, rev = 0): void {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    const f = this.ctx!.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g);
    this.out(g, rev);
    s.start(t, Math.random() * 0.7, dur + 0.02);
  }

  // ---------------------------------------------------------------- laser

  private setupLaser(): void {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 5;
    lp.frequency.value = 900;
    // Detuned saw pair + sub + shimmering fifth: thick, slightly unstable beam.
    const mk = (type: OscillatorType, mult: number, level: number): OscillatorNode => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = 110 * mult;
      const lg = ctx.createGain();
      lg.gain.value = level;
      o.connect(lg).connect(lp);
      o.start();
      return o;
    };
    const o = [mk('sawtooth', 1, 0.5), mk('sawtooth', 1.006, 0.5), mk('sine', 0.5, 0.7), mk('triangle', 3.01, 0.18)];
    // Slow wobble on the filter makes the beam "breathe".
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 6.5;
    const lfoG = ctx.createGain();
    lfoG.gain.value = 220;
    lfo.connect(lfoG).connect(lp.frequency);
    lfo.start();
    // Crackle only while the beam is biting into material.
    const gritSrc = ctx.createBufferSource();
    gritSrc.buffer = this.noise;
    gritSrc.loop = true;
    const gritBp = ctx.createBiquadFilter();
    gritBp.type = 'bandpass';
    gritBp.frequency.value = 3200;
    gritBp.Q.value = 1.4;
    const grit = ctx.createGain();
    grit.gain.value = 0;
    gritSrc.connect(gritBp).connect(grit);
    gritSrc.start();
    lp.connect(g);
    grit.connect(g);
    this.out(g, 0.08);
    this.laserNodes = { g, lp, o, grit, gritBp };
  }

  /** Continuous laser; intensity 0 = off. Pitch and brightness rise with power. */
  laser(on: boolean, power: number, hitting: boolean): void {
    const L = this.laserNodes;
    if (!this.ctx || !L) return;
    const t = this.ctx.currentTime;
    L.g.gain.setTargetAtTime(on ? (hitting ? 0.2 : 0.1) : 0, t, on ? 0.015 : 0.05);
    const p = Math.min(power, 10);
    const f = 82 + p * 9 + (hitting ? 6 : 0);
    L.o[0].frequency.setTargetAtTime(f, t, 0.05);
    L.o[1].frequency.setTargetAtTime(f * 1.006, t, 0.05);
    L.o[2].frequency.setTargetAtTime(f * 0.5, t, 0.05);
    L.o[3].frequency.setTargetAtTime(f * 3.01, t, 0.05);
    L.lp.frequency.setTargetAtTime(700 + p * 140 + (hitting ? 500 : 0), t, 0.06);
    L.grit.gain.setTargetAtTime(on && hitting ? 0.35 : 0, t, 0.03);
    L.gritBp.frequency.setTargetAtTime(2400 + p * 150 + Math.random() * 900, t, 0.03);
  }

  // ---------------------------------------------------------------- terrain

  /** Material-specific destruction sound; rate-limited and prioritised so mass destruction does not turn into mush. */
  cellBreak(kind: BreakKind = 'rock'): void {
    if (!this.ctx || !this.noise) return;
    const t = this.ctx.currentTime;
    if (t - this.lastBreak > 0.06) {
      this.lastBreak = t;
      this.breaksThisWindow = 0;
    }
    const rare = kind !== 'rock';
    // Plain rock is capped hard; rare materials get extra slots so ore chains are audible.
    if (++this.breaksThisWindow > (rare ? 4 : 2)) return;
    switch (kind) {
      case 'rock': {
        const f = 160 + Math.random() * 120;
        this.tone('sine', f, t, 0.09, 0.22, { f1: f * 0.55 });
        this.hit(t, 0.07, 'bandpass', 600 + Math.random() * 700, 300, 1.1, 0.2);
        break;
      }
      case 'crystal':
      case 'frost': {
        const base = kind === 'frost' ? 1500 : 880;
        const f = base * PENTA[Math.floor(Math.random() * PENTA.length)];
        this.tone('sine', f, t, 0.45, 0.18, { rev: 0.7 });
        this.tone('sine', f * 2.76, t, 0.25, 0.07, { rev: 0.7 });
        this.hit(t, 0.05, 'highpass', 4500, 4500, 0.7, 0.12);
        break;
      }
      case 'gold': {
        const f = 523.25 * PENTA[Math.floor(Math.random() * PENTA.length)];
        this.tone('triangle', f, t, 0.5, 0.2, { rev: 0.6 });
        this.tone('sine', f * 2.01, t + 0.02, 0.35, 0.1, { rev: 0.6 });
        this.hit(t, 0.04, 'bandpass', 5000, 5000, 4, 0.1);
        break;
      }
      case 'ore': {
        // Unstable ore: dry crackle + little pop.
        this.hit(t, 0.16, 'bandpass', 2600 + Math.random() * 1500, 1200, 6, 0.3);
        this.tone('square', 220 + Math.random() * 120, t, 0.06, 0.08, { f1: 90 });
        break;
      }
      case 'fire': {
        this.hit(t, 0.28, 'bandpass', 1800, 500, 2.5, 0.3, 0.2);
        this.tone('sawtooth', 130, t, 0.22, 0.1, { f1: 60 });
        break;
      }
      case 'root': {
        this.tone('sine', 360 + Math.random() * 120, t, 0.14, 0.2, { f1: 140 });
        this.hit(t, 0.1, 'bandpass', 900, 500, 3, 0.16);
        break;
      }
      case 'metal': {
        // FM-ish clank: inharmonic partials.
        const f = 320 + Math.random() * 60;
        for (const m of [1, 2.76, 5.4]) this.tone('square', f * m, t, 0.35 / m, 0.06, { rev: 0.4 });
        this.hit(t, 0.03, 'highpass', 3000, 3000, 0.7, 0.16);
        break;
      }
      case 'core': {
        const f = 62 + Math.random() * 6;
        this.tone('sine', f * 2, t, 0.7, 0.3, { f1: f, rev: 0.8 });
        this.tone('sawtooth', f * 3, t, 0.4, 0.08, { f1: f * 1.5, rev: 0.6 });
        this.hit(t, 0.3, 'lowpass', 1500, 120, 0.8, 0.28, 0.5);
        break;
      }
    }
  }

  /** Pulse cannon: tight sub thump + tearing noise + metallic ring. */
  pulse(): void {
    if (!this.ctx || !this.noise) return;
    const t = this.ctx.currentTime;
    this.tone('sine', 150, t, 0.5, 0.7, { f1: 36 });
    this.tone('triangle', 300, t, 0.18, 0.2, { f1: 70 });
    this.hit(t, 0.4, 'lowpass', 3500, 180, 0.9, 0.45, 0.4);
    this.tone('sine', 1180, t + 0.03, 0.5, 0.05, { rev: 0.9 });
  }

  private lastChime = 0;

  /** Glassy chime for resonance chains; heavily rate-limited. */
  resonance(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (t - this.lastChime < 0.07) return;
    this.lastChime = t;
    const f = 1046.5 * PENTA[Math.floor(Math.random() * PENTA.length)];
    this.tone('sine', f, t, 0.5, 0.11, { rev: 0.9 });
    this.tone('sine', f * 1.5, t + 0.03, 0.4, 0.05, { rev: 0.9 });
  }

  private lastBlast = 0;

  /** Small explosion (emitter / fracture front / unstable ore). */
  blast(): void {
    if (!this.ctx || !this.noise) return;
    const t = this.ctx.currentTime;
    if (t - this.lastBlast < 0.07) return;
    this.lastBlast = t;
    this.hit(t, 0.3, 'lowpass', 2200, 140, 0.9, 0.4, 0.25);
    this.tone('sine', 110, t, 0.25, 0.4, { f1: 40 });
  }

  // ---------------------------------------------------------------- core fights

  /** Heat core vents: long steam hiss. */
  vent(): void {
    if (!this.ctx || !this.noise) return;
    const t = this.ctx.currentTime;
    this.hit(t, 1.6, 'bandpass', 4200, 1200, 0.9, 0.35, 0.3);
    this.tone('sawtooth', 90, t, 1.2, 0.1, { f1: 45, rev: 0.4 });
  }

  /** Ice core nova: low shock + glass shatter. */
  nova(): void {
    if (!this.ctx || !this.noise) return;
    const t = this.ctx.currentTime;
    this.pulse();
    for (let i = 0; i < 5; i++) this.tone('sine', 1400 * PENTA[(i * 2) % PENTA.length], t + i * 0.05, 0.9, 0.1, { rev: 1 });
    this.hit(t, 0.5, 'highpass', 5000, 3000, 0.7, 0.2, 0.6);
  }

  // ---------------------------------------------------------------- UI / events

  /** Rising whoosh for the world warp. */
  warp(): void {
    if (!this.ctx || !this.noise) return;
    const t = this.ctx.currentTime;
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 3;
    bp.frequency.setValueAtTime(180, t);
    bp.frequency.exponentialRampToValueAtTime(6000, t + 1.6);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5, t + 1.4);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.8);
    s.connect(bp).connect(g);
    this.out(g, 0.3);
    s.start(t);
    s.stop(t + 1.85);
    this.tone('sawtooth', 55, t, 1.7, 0.2, { f1: 330, attack: 1.2 });
  }

  /** Arriving in a new world: open fifth + suspended colour, biome-tinted. */
  arrive(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const bed = BIOME_BEDS[this.biome % BIOME_BEDS.length];
    const r = bed.root * 4;
    [1, bed.fifth, 2, 2.25, 3].forEach((m, i) => {
      this.tone(i === 4 ? 'triangle' : 'sine', r * m, t + i * 0.09, 3, 0.13, { attack: 0.3, rev: 0.9 });
    });
  }

  /** Deep boom + rising glass arpeggio when the last core breaks. */
  finale(): void {
    this.pulse();
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone('sine', 55, t, 2.2, 0.5, { f1: 30, rev: 0.8 });
    for (let i = 0; i < 7; i++) {
      this.tone('sine', 660 * PENTA[i % PENTA.length] * (i > 5 ? 2 : 1), t + 0.25 + i * 0.16, 1.4, 0.12, { rev: 1 });
    }
  }

  purchase(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((f, i) => this.tone('triangle', f, t + i * 0.055, 0.28, 0.2, { rev: 0.4 }));
    this.tone('sine', 1567.98, t + 0.17, 0.35, 0.07, { rev: 0.8 });
  }

  denied(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone('square', 150, t, 0.1, 0.1, { f1: 95 });
    this.tone('square', 112, t + 0.07, 0.12, 0.1, { f1: 70 });
  }

  // ---------------------------------------------------------------- ambient

  /** Switches the ambient bed to a biome (0..4); safe to call before unlock. */
  setBiome(biome: number): void {
    this.biome = biome;
    if (this.ctx) this.startAmbient();
  }

  private startAmbient(): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const old = this.ambient;
    if (old) {
      old.g.gain.setTargetAtTime(0, t, 1.2);
      old.nodes.forEach((n) => n.stop(t + 6));
    }
    const bed = BIOME_BEDS[this.biome % BIOME_BEDS.length];
    const g = ctx.createGain();
    g.gain.value = 0;
    g.gain.setTargetAtTime(1, t, 1.5);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = bed.cutoff;
    lp.Q.value = 0.7;
    const nodes: AudioScheduledSourceNode[] = [];
    // Drone: root + fifth, slightly detuned pairs that beat slowly.
    const voices: [number, number, number][] = [
      [bed.root, 0, 0.5],
      [bed.root, 7, 0.4],
      [bed.root * bed.fifth, -5, 0.3],
      [bed.root * 2, 4, 0.18],
    ];
    for (const [f, det, lvl] of voices) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.detune.value = det;
      const og = ctx.createGain();
      og.gain.value = lvl * 0.18;
      o.connect(og).connect(lp);
      o.start();
      nodes.push(o);
    }
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07 + this.biome * 0.013;
    const lfoG = ctx.createGain();
    lfoG.gain.value = bed.cutoff * 0.45;
    lfo.connect(lfoG).connect(lp.frequency);
    lfo.start();
    nodes.push(lfo);
    // Wind: band-passed noise, slowly moving.
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    const wbp = ctx.createBiquadFilter();
    wbp.type = 'bandpass';
    wbp.frequency.value = 500 + this.biome * 150;
    wbp.Q.value = 0.9;
    const windG = ctx.createGain();
    windG.gain.value = 0.05 * bed.wind;
    const wl = ctx.createOscillator();
    wl.frequency.value = 0.11;
    const wlg = ctx.createGain();
    wlg.gain.value = 250;
    wl.connect(wlg).connect(wbp.frequency);
    wl.start();
    wind.connect(wbp).connect(windG);
    wind.start();
    nodes.push(wind, wl);
    lp.connect(g);
    windG.connect(g);
    // Ambient sits well below the effects and gets a lot of reverb.
    const amb = ctx.createGain();
    amb.gain.value = 2.5;
    g.connect(amb);
    this.out(amb, 0.5);
    this.ambient = { g, nodes, lp, windG };
  }

  /** Call every frame: occasional sparkles in the ambient bed (biomes that have them). */
  tickAmbient(): void {
    if (!this.ctx || !this.ambient) return;
    const bed = BIOME_BEDS[this.biome % BIOME_BEDS.length];
    if (bed.sparkle <= 0) return;
    const t = this.ctx.currentTime;
    if (t < this.sparkleAt) return;
    this.sparkleAt = t + 2.5 + Math.random() * (7 / bed.sparkle);
    const f = bed.root * 16 * PENTA[Math.floor(Math.random() * PENTA.length)];
    const type: OscillatorType = this.biome === 2 ? 'triangle' : 'sine';
    // Jungle: quick chirp; others: soft bell.
    if (this.biome === 2) this.tone(type, f * 1.5, t, 0.12, 0.05, { f1: f * 2.2, rev: 0.5 });
    else this.tone(type, f, t, 1.6, 0.045, { rev: 1, attack: 0.01 });
  }
}
