import { Application, Container, Graphics, Sprite } from 'pixi.js';
import { SPRITE_SCALE, sprites } from '../rendering/sprites';
import { World } from '../world/World';
import { CoreBehavior, CORE_HINTS, coreModeFor, GAP_WIDTH, type CoreMode } from '../world/CoreBehavior';
import { CoreSite, generatorVersion, VaultSite, coreShieldLookup, coreSites, countCoreCells, generateWorld, surfaceY, vaultSites } from '../world/generator';
import { SAVE_VERSION, SaveData, applySavedChunks, serializeChunks } from '../storage/saveFormat';
import { ECHO_IDS, type UpgradeId } from '../progression/upgrades';
import { MATERIALS, Mat, isResonant } from '../world/materials';
import { hash01 } from '../world/rng';
import { TerrainRenderer } from '../rendering/TerrainRenderer';
import { Camera } from '../rendering/Camera';
import { Lighting } from '../rendering/Lighting';
import { Backdrop } from '../rendering/Backdrop';
import { FogMap } from '../world/FogMap';
import { FogRenderer } from '../rendering/FogRenderer';
import { AdvancedBloomFilter } from 'pixi-filters';
import { Particles } from '../effects/Particles';
import { CuttingLaser, BeamResult } from '../weapons/CuttingLaser';
import { PulseCannon } from '../weapons/PulseCannon';
import { DrillLauncher } from '../weapons/DrillMissile';
import { NanoSwarm } from '../weapons/NanoSwarm';
import { FractureCharge } from '../weapons/FractureCharge';
import { Progression, RF_PER_RESONANCE } from '../progression/Progression';
import { Sfx, type BreakKind } from '../audio/Sfx';
import { Reactions } from '../world/Reactions';
import { OfflineResult, clearOffline, offlineBudget } from '../world/offline';
import { Emitter } from '../automation/Emitter';
import { findTarget, TargetResult } from '../automation/targeting';
import { FixedLoop } from './FixedLoop';
import { BackgroundTicker } from './BackgroundTicker';
import { Input } from './Input';
import { Drone } from './Drone';
import { biomeFor } from '../rendering/biome';
import { applyBiome } from '../rendering/materialArt';

export interface GameOptions {
  worldWidth: number;
  worldHeight: number;
  seed: number;
  /** Number of hidden resonance cores. */
  cores: number;
  /** Pre-generated materials (from the worker). Generated synchronously if absent. */
  mats?: Uint8Array;
  /** Particle pool size (quality setting). */
  particles?: number;
  /** Glow post-processing (off on low quality). */
  bloom?: boolean;
  /** Art pixels per cell edge (4 = HD, 2 = low). */
  detail?: number;
  /** Completed runs (permanent bonus). */
  prestige?: number;
  /** Echo level used for terrain generation, biome ores and core shields (0 = original). */
  echo?: number;
  /** Echo carry-over into a new world (Echo upgrade levels + fragments). */
  carry?: { levels: Partial<Record<UpgradeId, number>>; echo: number };
}

export interface VaultState {
  site: VaultSite;
  found: boolean;
}

export interface CoreState {
  site: CoreSite;
  total: number;
  remaining: number;
}

export interface PerfStats {
  fps: number;
  frameMs: number;
  simMs: number;
  renderMs: number;
  terrainMs: number;
  uploads: number;
  texels: number;
  particles: number;
  visibleChunks: number;
  steps: number;
}

export interface GameStats {
  destroyed: number;
  destroyedByMat: number[];
}

/** Sound class per material (index = Mat id). */
const BREAK_KIND: readonly BreakKind[] = ['rock', 'rock', 'rock', 'crystal', 'ore', 'metal', 'core', 'fire', 'gold', 'root', 'frost'];

export type WeaponId = 'laser' | 'pulse' | 'drill' | 'nano' | 'fracture';


export class Game {
  readonly app: Application;
  readonly world: World;
  readonly camera = new Camera();
  readonly input: Input;
  readonly progression = new Progression();
  readonly laser: CuttingLaser;
  readonly pulse: PulseCannon;
  readonly drill: DrillLauncher;
  readonly nano: NanoSwarm;
  readonly fracture: FractureCharge;
  readonly vaults: VaultState[] = [];
  /** Fired when a vault is discovered (reward already granted). */
  onVault: ((rf: number, mp: number) => void) | null = null;
  private prevFire = false;
  readonly sfx = new Sfx();
  readonly drone: Drone;
  weapon: WeaponId = 'laser';
  readonly reactions: Reactions;
  readonly emitters: Emitter[] = [];
  /** Laser fires on its own at auto-selected targets. */
  /** Autopilot (toggle T, needs the Autopilot upgrade): flies to the nearest core and digs the way free. */
  autoMode = false;
  /** True while the laser fires this tick (manual or automatic). */
  laserOn = false;
  private apActive = false;
  private apBlocked = false;
  private apAx = 0;
  private apAy = 0;
  private apGx = 0;
  private apGy = 0;
  private readonly pathTarget: TargetResult = { x: 0, y: 0, found: false };
  private readonly autoTarget: TargetResult = { x: 0, y: 0, found: false };
  private autoScan = 0;
  readonly perf: PerfStats = { fps: 0, frameMs: 0, simMs: 0, renderMs: 0, terrainMs: 0, uploads: 0, texels: 0, particles: 0, visibleChunks: 0, steps: 0 };
  readonly stats: GameStats = { destroyed: 0, destroyedByMat: new Array(MATERIALS.length).fill(0) };
  readonly cores: CoreState[] = [];
  /** Seconds of unpaused play. */
  playTime = 0;
  /** Smoothed MP/s earned while playing; drives offline progress. */
  income = 0;
  private incomeT = 0;
  private incomeMp = 0;
  victorySeen = false;
  /** Version stamp of the terrain generator used for this world. */
  get generatorVersion(): number {
    return generatorVersion(this.genEcho);
  }
  /** Echo level the terrain was generated with (0 for saves from before the biome ores). */
  private genEcho = 0;
  /** Biome-specific core behaviour (pulse shield, overheat, regrowth, frost phases, rotating gap). */
  behavior!: CoreBehavior;
  /** Fired once per core when the player first comes close (text explains its behaviour). */
  onCoreHint: ((mode: CoreMode, text: string) => void) | null = null;
  private hintTimer = 0;
  /** Echo fragments awarded by the victory (for the victory screen). */
  echoGained = 0;
  /** Fired once when every core is destroyed. */
  onVictory: (() => void) | null = null;
  /** Fired the moment the last core breaks (the final screen follows after the finale). */
  onFinale: (() => void) | null = null;
  private finale = 0; // real seconds since the last core broke (0 = inactive)
  private finaleRing = 0;
  private finaleAt = { x: 0, y: 0 };
  /** Fired when a core cell is destroyed (for UI feedback). */
  onCoreHit: ((core: CoreState) => void) | null = null;
  /** Fired when one core is fully destroyed (index, cores destroyed so far). */
  onCoreDestroyed: ((index: number, done: number) => void) | null = null;
  paused = false;

  private readonly loop = new FixedLoop(60, 5);
  private readonly scene = new Container();
  private readonly terrain: TerrainRenderer;
  private readonly particles: Particles;
  private readonly beamGfx = new Graphics();
  private readonly droneSprite = new Sprite();
  private readonly emitterSprites = new Container();
  private readonly waveGfx = new Graphics();
  private readonly emitterGfx = new Graphics();
  private readonly lighting = new Lighting();
  private readonly backdrop: Backdrop;
  readonly fog: FogMap;
  private readonly fogRenderer: FogRenderer;
  private fogTimer = 0;
  private dustTimer = 0;
  private shake = 0;
  private destroyedThisTick = 0;
  private readonly aim = { x: 0, y: 0 };
  private readonly beam: BeamResult = { endX: 0, endY: 0, hit: false };
  private firing = false;
  private lastT = 0;
  private raf = 0;
  private frameAvg = 16.7;
  private time = 0;

  constructor(app: Application, opts: GameOptions) {
    this.app = app;
    this.progression.prestige = opts.prestige ?? 0;
    this.genEcho = opts.echo ?? 0;
    if (opts.carry) {
      for (const id of ECHO_IDS) this.progression.levels[id] = opts.carry.levels[id] ?? 0;
      this.progression.echo = opts.carry.echo;
      if (this.progression.levels.echoMemory > 0) this.progression.levels.autoTarget = 1;
      this.progression.mp += this.progression.echoStartMp();
    }
    this.laser = new CuttingLaser(this.progression.laserStats());
    this.pulse = new PulseCannon(this.progression.pulseStats());
    this.drill = new DrillLauncher(this.progression.drillStats());
    this.nano = new NanoSwarm(this.progression.swarmStats());
    this.world = new World(opts.worldWidth, opts.worldHeight, opts.seed);
    if (opts.mats) this.world.loadMaterials(opts.mats);
    else generateWorld(this.world, { cores: opts.cores, echo: opts.echo });
    this.fracture = new FractureCharge(this.world, this.progression.fractureStats());
    for (const site of vaultSites({ width: opts.worldWidth, height: opts.worldHeight, seed: opts.seed, cores: opts.cores, echo: opts.echo })) {
      this.vaults.push({ site, found: false });
    }
    for (const site of coreSites({ width: opts.worldWidth, height: opts.worldHeight, seed: opts.seed, cores: opts.cores, echo: opts.echo })) {
      const total = countCoreCells(this.world, site);
      this.cores.push({ site, total, remaining: total });
    }
    const sites = this.cores.map((c) => c.site);
    this.world.coreShield = coreShieldLookup(sites);
    this.behavior = new CoreBehavior(sites, coreModeFor(this.genEcho), this.world);
    this.sfx.setBiome(this.genEcho % 5);
    this.world.coreShield = (x, y) => {
      const i = this.behavior.coreAt(x, y);
      return i < 0 ? 1 : sites[i].shield / this.behavior.multAt(i, x, y);
    };
    this.world.onCoreDamage = (x, y) => this.behavior.damaged(this.behavior.coreAt(x, y));

    const cx = Math.floor(opts.worldWidth / 2);
    const startY = surfaceY(cx, this.world) - 12;
    this.drone = new Drone(cx + 0.5, startY);
    this.progression.onChange = () => this.applyUpgrades();
    this.camera.x = this.camera.targetX = this.drone.x;
    this.camera.y = this.camera.targetY = this.drone.y + 20;

    this.reactions = new Reactions(this.world, this.progression.reactionStats());
    this.drill.onEnd = (x, y) => {
      for (let i = 0; i < 6; i++) this.particles.emit(x, y, (Math.random() - 0.5) * 40, (Math.random() - 0.5) * 40, 0xffb040, 0.3, 0.7, 0, true);
    };
    this.fracture.onDetonate = (x, y) => {
      this.shake = Math.min(3, this.shake + 1.5);
      this.sfx.pulse();
      for (let i = 0; i < 30; i++) {
        const a = (i / 30) * Math.PI * 2;
        this.particles.emit(x, y, Math.cos(a) * 70, Math.sin(a) * 70, i % 2 ? 0xff7a1a : 0x29d8f0, 0.4, 0.8, 0, true);
      }
    };
    this.fracture.onFront = (x, y, e) => {
      if (((x * 7 + y * 13) & 3) === 0) this.particles.emit(x + 0.5, y + 0.5, 0, -5, e > 0.5 ? 0xffffff : 0x29d8f0, 0.25, 0.6, 0, true);
    };
    this.reactions.events = {
      onResonance: (x, y) => {
        this.progression.earnRf(RF_PER_RESONANCE);
        this.particles.emit(x + 0.5, y + 0.5, (Math.random() - 0.5) * 20, (Math.random() - 0.5) * 20, Math.random() < 0.5 ? 0xffffff : 0x7ff0ff, 0.45, 0.8, 0, true);
        this.sfx.resonance();
      },
      onBlast: (x, y, r) => {
        this.shake = Math.min(3, this.shake + 0.35);
        this.sfx.blast();
        for (let i = 0; i < 10; i++) {
          const a = Math.random() * Math.PI * 2;
          const v = 20 + Math.random() * 30 * r * 0.3;
          this.particles.emit(x, y, Math.cos(a) * v, Math.sin(a) * v, i % 3 ? 0xff8a2a : 0xffe0a0, 0.35 + Math.random() * 0.2, 0.8, 20, true);
        }
      },
    };
    this.world.onHit = (x, y, m) => this.reactions.onHit(x, y, m);
    const biome = biomeFor(this.progression.prestige);
    applyBiome(biome);
    this.terrain = new TerrainRenderer(this.world, opts.detail ?? 4);
    this.particles = new Particles(opts.particles ?? 900);

    this.backdrop = new Backdrop(this.world.width, this.world.height, this.world.seed, biome.sky);
    this.scene.addChild(this.backdrop.container);
    this.scene.addChild(this.terrain.container);
    this.fog = new FogMap(this.world.width, this.world.height);
    this.fog.revealSky((x) => surfaceY(x, this.world), 10);
    this.fog.reveal(this.drone.x, this.drone.y, 30);
    this.fogRenderer = new FogRenderer(this.fog, this.world.seed);
    this.scene.addChild(this.fogRenderer.sprite);
    // Everything after the lighting layer reads as emitting light.
    this.scene.addChild(this.lighting.container);
    this.scene.addChild(this.particles.container);
    this.scene.addChild(this.waveGfx);
    this.scene.addChild(this.emitterGfx);
    this.scene.addChild(this.beamGfx);
    this.scene.addChild(this.emitterSprites);
    this.droneSprite.anchor.set(0.5, 0.45);
    this.droneSprite.scale.set(SPRITE_SCALE);
    this.scene.addChild(this.droneSprite);
    app.stage.addChild(this.scene);
    if (opts.bloom) {
      const bloom = new AdvancedBloomFilter({ threshold: 0.55, bloomScale: 0.9, brightness: 1, blur: 4, quality: 4 });
      this.scene.filters = [bloom];
    }

    this.world.onDestroy = (x, y, m) => this.onCellDestroyed(x, y, m);
    this.input = new Input(app.canvas);
    this.camera.resize(app.screen.width, app.screen.height);
    // Phones: start a bit further out so more terrain is visible.
    if (app.screen.width < 600) this.camera.zoom = this.camera.targetZoom = 3;
    app.renderer.on('resize', (w: number, h: number) => this.camera.resize(w, h));
  }

  start(): void {
    this.lastT = performance.now();
    const frame = (t: number) => {
      this.raf = requestAnimationFrame(frame);
      this.frame(t);
    };
    this.raf = requestAnimationFrame(frame);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.bgTicker.stop();
  }

  private background = false;
  private lastBgT = 0;
  private readonly bgLoop = new FixedLoop(60, 60);
  private readonly bgTicker = new BackgroundTicker(() => this.backgroundTick());

  /**
   * Hidden tab: rendering stops, but the simulation (auto-aim laser, autopilot,
   * emitters) keeps running in real time via a worker-driven ticker.
   */
  setBackground(b: boolean): void {
    if (b === this.background) return;
    this.background = b;
    if (b) {
      this.input.keys.clear();
      this.input.fire = false;
      this.lastBgT = performance.now();
      this.bgLoop.reset();
      this.bgTicker.start();
    } else {
      this.bgTicker.stop();
      this.lastT = performance.now();
      this.loop.reset();
    }
  }

  private backgroundTick(): void {
    const now = performance.now();
    const dt = (now - this.lastBgT) / 1000;
    this.lastBgT = now;
    if (this.paused) return;
    this.bgLoop.advance(dt, (h) => this.tick(h), 1);
  }

  setPaused(p: boolean): void {
    this.paused = p;
    this.loop.reset();
    this.input.fire = false;
    this.input.consumeClick(); // drop clicks made while paused/in menus
    this.firing = false;
    this.laserOn = false;
    this.sfx.laser(false, 0, false);
  }

  /** Re-derives weapon/drone stats from upgrade levels. */
  applyUpgrades(): void {
    this.laser.stats = this.progression.laserStats();
    this.pulse.stats = this.progression.pulseStats();
    this.drone.speed = this.progression.droneSpeed();
    this.reactions.stats = this.progression.reactionStats();
    this.drill.stats = this.progression.drillStats();
    this.nano.stats = this.progression.swarmStats();
    this.fracture.stats = this.progression.fractureStats();
    const es = this.progression.emitterStats();
    for (const e of this.emitters) e.setStats(es);
    if (!this.progression.autoTargetUnlocked()) this.autoMode = false;
    if (!this.weaponUnlocked(this.weapon)) this.weapon = 'laser';
  }

  cycleWeapon(): void {
    const order: WeaponId[] = ['laser', 'pulse', 'drill', 'nano', 'fracture'];
    let i = order.indexOf(this.weapon);
    for (let k = 0; k < order.length; k++) {
      i = (i + 1) % order.length;
      if (this.weaponUnlocked(order[i])) {
        this.weapon = order[i];
        return;
      }
    }
  }

  toggleAuto(): boolean {
    if (!this.progression.autoTargetUnlocked()) return false;
    this.autoMode = !this.autoMode;
    this.apReady = false;
    return true;
  }

  private updateCores(h: number): void {
    this.behavior.update(h, this.world, this.cores, {
      event: (i, kind) => {
        const c = this.cores[i].site;
        const ice = kind === 'nova';
        this.shake = Math.max(this.shake, ice ? 2.2 : 1.8);
        for (let k = 0; k < 90; k++) {
          const a = (k / 90) * Math.PI * 2;
          const v = 30 + (k % 3) * 18;
          this.particles.emit(c.x, c.y, Math.cos(a) * v, Math.sin(a) * v, ice ? (k % 2 ? 0xbff6ff : 0xffffff) : k % 2 ? 0xff7a1a : 0xffd24a, 0.9, 1, 4, true);
        }
        if (ice) this.sfx.nova();
        else this.sfx.vent();
      },
      regrown: (i) => {
        this.cores[i].remaining++;
      },
    });
    this.hintTimer -= h;
    if (this.hintTimer <= 0) {
      this.hintTimer = 0.5;
      for (let i = 0; i < this.cores.length; i++) {
        const d = this.behavior.dyn[i];
        const c = this.cores[i];
        if (d.hinted || c.remaining === 0) continue;
        if (Math.hypot(c.site.x - this.drone.x, c.site.y - this.drone.y) < c.site.shell + 45) {
          d.hinted = true;
          this.onCoreHint?.(d.mode, CORE_HINTS[d.mode]);
        }
      }
    }
  }

  private autoTimer = 0;
  private nanoIdle = 0;

  /** Solid (non-air) cells in a square around (cx, cy); optionally also counts resonant ones. */
  private solidAround(cx: number, cy: number, r: number): { solid: number; resonant: number } {
    let solid = 0;
    let resonant = 0;
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        const m = this.world.getMat(x, y);
        if (m === Mat.Air || m === Mat.CoreMaterial) continue;
        solid++;
        if (isResonant(m)) resonant++;
      }
    }
    return { solid, resonant };
  }

  /** Autopilot extras (Auto-Schwarm / -Fracture / -Emitter); evaluated twice a second, all work bounded. */
  private autoSystems(h: number): void {
    this.autoTimer -= h;
    if (this.autoTimer > 0) return;
    this.autoTimer = 0.5;
    const p = this.progression;
    const dx = Math.floor(this.drone.x);
    const dy = Math.floor(this.drone.y);

    const all = p.level('multiWeapon') > 0;
    if ((p.level('autoNano') > 0 || all) && p.nanoUnlocked()) {
      let busy = 0;
      if (this.nano.active) for (let i = 0; i < Math.floor(this.nano.stats.count); i++) busy += this.nano.cutting[i];
      this.nanoIdle = this.nano.active && busy === 0 ? this.nanoIdle + 0.5 : 0;
      const far = this.nano.active && Math.hypot(this.nano.anchorX - this.drone.x, this.nano.anchorY - this.drone.y) > 100;
      const fightCore = this.apFight ? this.nearestCore() : null;
      if (fightCore && !this.apLaserHold) {
        // At a core: park the swarm on it (nanos prefer Core Material in reach).
        const s = fightCore.core.site;
        if (!this.nano.active || Math.hypot(this.nano.anchorX - s.x, this.nano.anchorY - s.y) > 6) {
          this.nano.deploy(s.x + 0.5, s.y + 0.5);
          this.nanoIdle = 0;
        }
      } else if (this.apFight) {
        // Core is shielded right now: do not feed it.
      } else if (!this.nano.active || this.nanoIdle >= 1.5 || far) {
        // Candidate spots one layer below / beside the rig (the drone itself works the layer above).
        let best = 0;
        let bx = 0;
        let by = 0;
        for (let i = 0; i < 20; i++) {
          const cx = dx + Math.round((hash01(i, Math.floor(this.time), 41) - 0.5) * 100);
          const cy = dy + 6 + Math.round(hash01(i, Math.floor(this.time), 43) * 40);
          if (this.world.getMat(cx, cy) === Mat.Air) continue;
          const sc = this.solidAround(cx, cy, 4).solid;
          if (sc > best) {
            best = sc;
            bx = cx;
            by = cy;
          }
        }
        if (best >= 30) {
          this.nano.deploy(bx + 0.5, by + 0.5);
          this.nanoIdle = 0;
        }
      }
    }

    if ((p.level('autoFracture') > 0 || all) && p.fractureUnlocked() && this.fracture.ready && this.laserOn && !this.apHold && this.beam.hit) {
      const bx = Math.floor(this.beam.endX);
      const by = Math.floor(this.beam.endY);
      const a = this.solidAround(bx, by, 5);
      if (a.resonant >= 4 && a.solid >= 50) {
        // The beam end can sit on the edge of the first solid cell: aim a little past it so the charge finds it.
        const ex = this.beam.endX - this.drone.x;
        const ey = this.beam.endY - this.drone.y;
        const el = Math.hypot(ex, ey) || 1;
        if (this.fracture.place(this.drone.x, this.drone.y, this.beam.endX + (ex / el) * 2, this.beam.endY + (ey / el) * 2)) this.sfx.purchase();
      }
    }

    // Emitters go where there is material below/around the rig (the rig itself sits in a cleared layer).
    if ((p.level('autoEmitter') > 0 || all) && p.maxEmitters() > 0 && this.emitters.length < p.maxEmitters() &&
        !this.emitters.some((e) => Math.hypot(e.x - this.drone.x, e.y - this.drone.y) < 20) &&
        this.solidAround(dx, dy + 6, 7).solid >= 80) {
      this.placeEmitter();
    }
  }

  /** Places an emitter at the rig. At capacity, the oldest one is relocated. */
  placeEmitter(): boolean {
    const max = this.progression.maxEmitters();
    if (max === 0) return false;
    if (this.emitters.length >= max) this.emitters.shift();
    this.emitters.push(new Emitter(this.drone.x, this.drone.y, this.progression.emitterStats()));
    return true;
  }

  weaponUnlocked(w: WeaponId): boolean {
    const p = this.progression;
    switch (w) {
      case 'laser': return true;
      case 'pulse': return p.pulseUnlocked();
      case 'drill': return p.drillUnlocked();
      case 'nano': return p.nanoUnlocked();
      case 'fracture': return p.fractureUnlocked();
    }
  }

  selectWeapon(w: WeaponId): boolean {
    if (!this.weaponUnlocked(w)) return false;
    this.weapon = w;
    return true;
  }

  private frame(t: number): void {
    const dt = Math.min((t - this.lastT) / 1000, 0.25);
    this.lastT = t;
    this.frameAvg += ((dt * 1000) - this.frameAvg) * 0.05;

    const s0 = performance.now();
    let steps = 0;
    if (!this.paused) {
      this.handleFrameInput();
      if (this.finale > 0) this.updateFinale(dt);
      steps = this.loop.advance(this.finale > 0 ? dt * 0.3 : dt, (h) => this.tick(h));
    }
    const s1 = performance.now();

    this.camera.targetX = this.drone.x;
    // Look slightly below the rig: the action (digging) happens downward.
    this.camera.targetY = this.drone.y + (this.camera.viewH / this.camera.zoom) * 0.12;
    this.camera.update(dt, this.world.width, this.world.height);
    this.camera.apply(this.scene);
    if (this.shake > 0.01) {
      const a = this.shake * this.camera.zoom * 0.6;
      this.scene.x += Math.round((Math.random() - 0.5) * a);
      this.scene.y += Math.round((Math.random() - 0.5) * a);
      this.shake *= Math.exp(-dt * 9);
    }
    const [x0, y0, x1, y1] = this.camera.bounds();
    this.terrain.cull(x0, y0, x1, y1);
    this.backdrop.update(dt, this.camera.x, this.camera.y, this.camera.fracX / this.camera.zoom, this.camera.fracY / this.camera.zoom);
    this.lighting.update(this.drone.x, this.drone.y, this.drone.y - surfaceY(Math.floor(this.drone.x), this.world), [x0, y0, x1, y1]);
    this.terrain.update();
    this.fogRenderer.update();
    this.drawDrone();
    this.drawBeam();
    this.drawWaves();
    this.drawEmitters();
    this.sfx.laser(this.laserOn && !this.paused, this.progression.level('laserDamage'), this.beam.hit);
    this.sfx.tickAmbient();

    const r0 = performance.now();
    this.app.render();
    const r1 = performance.now();

    const p = this.perf;
    p.frameMs = this.frameAvg;
    p.fps = 1000 / this.frameAvg;
    p.simMs = s1 - s0;
    p.renderMs = r1 - r0;
    p.terrainMs = this.terrain.stats.ms;
    p.uploads = this.terrain.stats.uploads;
    p.texels = this.terrain.stats.texels;
    p.visibleChunks = this.terrain.stats.visible;
    p.particles = this.particles.active;
    p.steps = steps;
    this.input.endFrame();
  }

  private handleFrameInput(): void {
    const w = this.input.consumeWheel();
    if (w) this.camera.zoomBy(Math.pow(1.0015, -w));
    if (this.input.wasPressed('Equal') || this.input.wasPressed('NumpadAdd')) this.camera.zoomBy(1.25);
    if (this.input.wasPressed('Minus') || this.input.wasPressed('NumpadSubtract')) this.camera.zoomBy(0.8);
    if (this.input.wasPressed('Digit1')) this.selectWeapon('laser');
    const keys: [string, WeaponId][] = [['Digit2', 'pulse'], ['Digit3', 'drill'], ['Digit4', 'nano'], ['Digit5', 'fracture']];
    for (const [k, w] of keys) if (this.input.wasPressed(k) && !this.selectWeapon(w)) this.sfx.denied();
    if (this.input.wasPressed('KeyQ')) this.cycleWeapon();
    if (this.input.wasPressed('KeyT') && !this.toggleAuto()) this.sfx.denied();
    if (this.input.wasPressed('KeyE')) {
      if (this.placeEmitter()) this.sfx.purchase();
      else this.sfx.denied();
    }
    this.camera.screenToWorld(this.input.pointerX, this.input.pointerY, this.aim);
  }

  private tick(h: number): void {
    this.updateCores(h);
    this.time += h;
    this.playTime += h;
    this.trackIncome(h);
    let ax = this.input.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']);
    let ay = this.input.axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']);
    ax = Math.max(-1, Math.min(1, ax + this.input.stick.x));
    ay = Math.max(-1, Math.min(1, ay + this.input.stick.y));
    const stickUsed = this.input.stick.x !== 0 || this.input.stick.y !== 0;
    // Touch without the stick: drone drifts toward the touch point while firing.
    if (this.input.touch && this.input.fire && !stickUsed) {
      const dx = this.aim.x - this.drone.x;
      const dy = this.aim.y - this.drone.y;
      const d = Math.hypot(dx, dy);
      if (d > this.laser.stats.range * 0.6) {
        ax = dx / d;
        ay = dy / d;
      }
    }
    // Autopilot only steers while the player is not touching the movement controls.
    this.apActive = false;
    this.apBlocked = false;
    this.apFight = false;
    this.apHold = false;
    this.apLaserHold = false;
    this.pathTarget.found = false;
    if (this.autoMode && Math.abs(ax) < 0.01 && Math.abs(ay) < 0.01) {
      this.autopilotStep();
      ax = this.apAx;
      ay = this.apAy;
    }
    this.drone.update(this.world, ax, ay, h);

    this.destroyedThisTick = 0;
    this.firing = this.input.fire || this.input.keys.has('Space');
    const p = this.progression;
    // Waffenverbund: every unlocked weapon works at the same time, whichever is selected.
    const multi = p.level('multiWeapon') > 0;
    if (this.firing && (this.weapon === 'pulse' || (multi && p.pulseUnlocked()))) this.firePulse(this.aim.x, this.aim.y);
    this.pulse.update(this.world, h);
    // Latched clicks: taps shorter than one frame still count; Space acts as a click on its rising edge.
    const space = this.input.keys.has('Space');
    const click = this.input.consumeClick() || (space && !this.prevFire);
    this.prevFire = space;
    if (this.firing && (this.weapon === 'drill' || (multi && p.drillUnlocked())) && this.drill.fire(this.drone.x, this.drone.y, this.aim.x, this.aim.y)) {
      this.sfx.blast();
    }
    if (click && (this.weapon === 'nano' || (multi && p.nanoUnlocked()))) {
      if (Math.hypot(this.aim.x - this.drone.x, this.aim.y - this.drone.y) <= 130) {
        this.nano.deploy(this.aim.x, this.aim.y);
        this.sfx.purchase();
      } else if (this.weapon === 'nano') this.sfx.denied();
    }
    if (click && (this.weapon === 'fracture' || (multi && p.fractureUnlocked())) && !this.fracture.place(this.drone.x, this.drone.y, this.aim.x, this.aim.y) && this.weapon === 'fracture') {
      this.sfx.denied();
    }
    this.drill.update(this.world, h);
    if (this.nano.active) this.nano.update(this.world, h);
    this.fracture.update(h);
    if ((Math.floor(this.time * 60) & 15) === 0) this.checkVaults();
    for (const e of this.emitters) e.update(this.world, h, this.progression.materialAware());
    // The laser aims itself: ahead of the rig first, then the best target around it.
    // Holding the mouse button / Space takes over manual aiming.
    let tx = this.aim.x;
    let ty = this.aim.y;
    const manualLaser = this.firing && (this.weapon === 'laser' || multi);
    this.laserOn = manualLaser;
    if (!manualLaser && (this.weapon === 'laser' || multi || this.autoMode)) {
      const t = this.autoTarget;
      if (this.pathTarget.found) {
        tx = this.pathTarget.x;
        ty = this.pathTarget.y;
        this.laserOn = true;
      } else if (this.autoMode && this.apFight && this.apAim.found) {
        tx = this.apAim.x;
        ty = this.apAim.y;
        this.laserOn = !this.apLaserHold;
      } else {
        const lost = t.found && this.world.getMat(Math.floor(t.x), Math.floor(t.y)) === Mat.Air;
        if (lost || ++this.autoScan >= (this.apSweep && this.autoMode ? 3 : 8)) {
          this.autoScan = 0;
          let bx = this.apActive ? this.apGx : ax;
          let by = this.apActive ? this.apGy : ay;
          const bl = Math.hypot(bx, by);
          if (bl > 0.01) {
            bx /= bl;
            by /= bl;
          } else {
            bx = 0;
            by = 0;
          }
          if (this.autoMode && this.apActive && this.apSweep) this.bandTarget(t);
          else findTarget(this.world, this.drone.x, this.drone.y, this.laser.stats.range, 48, this.progression.materialAware(), t, bx, by);
        }
        if (t.found) {
          tx = t.x;
          ty = t.y;
          this.laserOn = true;
        }
      }
    }
    if (this.autoMode) {
      if (this.laserOn && (this.progression.level('autoPulse') > 0 || multi) && this.pulse.ready) this.firePulse(tx, ty);
      if (this.apBlocked && (this.progression.level('autoDrill') > 0 || multi) &&
          this.drill.fire(this.drone.x, this.drone.y, this.drone.x + this.apGx * 40, this.drone.y + this.apGy * 40)) {
        this.sfx.blast();
      }
    }
    if (this.autoMode) this.autoSystems(h);
    if (this.laserOn) {
      this.laser.fire(this.world, this.drone.x, this.drone.y, tx, ty, h, this.beam);
      if (this.beam.hit && hash01(Math.floor(this.time * 60), 7, 1) < 0.6) {
        const c = Math.random() < 0.5 ? 0xffc060 : 0xff7a1a;
        this.particles.emit(this.beam.endX, this.beam.endY, (Math.random() - 0.5) * 40, -Math.random() * 30, c, 0.25 + Math.random() * 0.2, 0.5, 30, true);
      }
    }
    this.reactions.update();
    this.emitDust(h);
    this.fogTimer -= h;
    if (this.fogTimer <= 0) {
      this.fogTimer = 0.1;
      this.fog.reveal(this.drone.x, this.drone.y, 46);
      for (const e of this.emitters) this.fog.reveal(e.x, e.y, 14);
      if (this.nano.active) this.fog.reveal(this.nano.anchorX, this.nano.anchorY, this.nano.stats.leash + 4);
    }
    this.particles.update(h);
    if (this.destroyedThisTick > 12) this.shake = Math.min(3, this.shake + this.destroyedThisTick * 0.004);
  }

  private firePulse(tx: number, ty: number): void {
    const wave = this.pulse.fire(this.world, this.drone.x, this.drone.y, tx, ty);
    if (!wave) return;
    this.sfx.pulse();
    this.shake = Math.min(3, this.shake + 0.8 + wave.maxR * 0.05);
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      this.particles.emit(wave.x, wave.y, Math.cos(a) * 55, Math.sin(a) * 55, i % 2 ? 0x29d8f0 : 0xffffff, 0.3, 0.6, 0, true);
    }
  }

  /** Current sweep band of the autopilot (0 = surface layer); for UI/tests. */
  get autopilotBand(): number {
    return this.apK;
  }

  private apReady = false;
  private apK = 0;
  private apDir = 1;
  /** Top of the flat layer grid (highest terrain point); layers are absolute rows below it. */
  private apBase = 0;
  /** Deepest band reached by the sweep; bands left unfinished are revisited later (`apRedo`). */
  private apFront = -1;
  private readonly apRedo: number[] = [];
  private readonly apTries = new Map<number, number>();
  /** True while the autopilot sweeps a layer (laser then cuts the band systematically). */
  private apSweep = false;
  private apBandY = 0;

  /**
   * Autopilot: strip-mines layer by layer. It sweeps horizontally along the terrain
   * contour, one band (BAND_H rows) at a time, and goes one band deeper after each pass.
   * The sweep window drifts toward the nearest core as it descends; close to a core
   * it dives straight in. Where terrain blocks the rig it holds position and the laser
   * cuts the blocking cell. Bounded work: one 3x3 probe per tick.
   */
  private apTick = 0;
  /** Core fight state of the autopilot (set each tick by autopilotStep). */
  private apFight = false;
  /** Core is in a closed (low-damage) window: burst weapons (pulse, fracture) wait for the next open one. */
  private apHold = false;
  /** Heat core only: stop continuous fire entirely so it cannot vent. */
  private apLaserHold = false;
  private apCool = false;
  private readonly apAim: TargetResult = { x: 0, y: 0, found: false };
  private apAimTick = -999;
  private readonly ray = { x: 0, y: 0, mat: Mat.Air as Mat };

  /** Picks the core cell to attack (rescanned a few times per second; bounded by the core size). */
  private pickCoreCell(core: CoreState, idx: number): void {
    const out = this.apAim;
    const w = this.world;
    const dyn = this.behavior.dyn[idx];
    const gap = dyn.mode === 'gap';
    if (out.found && this.apTick - this.apAimTick < (gap ? 6 : 15) && w.getMat(Math.floor(out.x), Math.floor(out.y)) === Mat.CoreMaterial) return;
    this.apAimTick = this.apTick;
    out.found = false;
    const s = core.site;
    const d = this.drone;
    const R = s.radius + 1;
    // Gap core: aim slightly ahead of the rotating weak arc, angle dominates the choice.
    const want = dyn.gapAngle + 0.25;
    let best = Infinity;
    for (let y = s.y - R; y <= s.y + R; y++) {
      for (let x = s.x - R; x <= s.x + R; x++) {
        if (w.getMat(x, y) !== Mat.CoreMaterial) continue;
        let score = (x + 0.5 - d.x) ** 2 + (y + 0.5 - d.y) ** 2;
        if (gap) {
          const diff = x === s.x && y === s.y ? Math.PI : Math.atan2(Math.sin(Math.atan2(y - s.y, x - s.x) - want), Math.cos(Math.atan2(y - s.y, x - s.x) - want));
          score = Math.abs(diff) * 400 + score * 0.02;
        }
        if (score < best) {
          best = score;
          out.x = x + 0.5;
          out.y = y + 0.5;
          out.found = true;
        }
      }
    }
  }

  /** First non-air cell on the segment from (x0,y0) towards (x1,y1); result in `this.ray`. */
  private rayFirstSolid(x0: number, y0: number, x1: number, y1: number): boolean {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    const n = Math.min(160, Math.ceil(len * 2));
    for (let i = 1; i <= n; i++) {
      const x = Math.floor(x0 + (dx * i) / n);
      const y = Math.floor(y0 + (dy * i) / n);
      const m = this.world.getMat(x, y);
      if (m !== Mat.Air) {
        this.ray.x = x;
        this.ray.y = y;
        this.ray.mat = m;
        return true;
      }
    }
    return false;
  }

  /** Should the autopilot stop firing at this core cell right now (mechanic-aware)? */
  private coreHold(idx: number, hx: number, hy: number): boolean {
    const dyn = this.behavior.dyn[idx];
    switch (dyn.mode) {
      case 'pulse':
        return dyn.mult < 1;
      case 'heat':
        if (dyn.heat > 0.85) this.apCool = true;
        else if (dyn.heat < 0.4) this.apCool = false;
        return dyn.lock > 0 || this.apCool;
      case 'phases':
        return dyn.lock > 0;
      case 'gap':
        return this.behavior.multAt(idx, hx, hy) < 1;
      default:
        return false;
    }
  }

  /**
   * Autopilot core fight: keep a stand-off distance (never fly into the core), chase the
   * weak side of a gap core, and only fire while the core is actually vulnerable.
   * Returns false when no core cell is available (caller falls back to flying at the core).
   */
  private coreFight(c: { core: CoreState }): boolean {
    const idx = this.cores.indexOf(c.core);
    const dyn = this.behavior.dyn[idx];
    this.pickCoreCell(c.core, idx);
    const aim = this.apAim;
    if (!aim.found) return false;
    const d = this.drone;
    this.apFight = true;
    const stand = Math.min(30, Math.max(14, this.laser.stats.range * 0.5));
    const cs = c.core.site;
    const ring = cs.shell + 6;
    const fromCenter = Math.hypot(d.x - cs.x, d.y - cs.y);
    let ux: number;
    let uy: number;
    let ox = aim.x;
    let oy = aim.y;
    let dist0 = stand;
    if (dyn.mode === 'gap' && fromCenter < ring + 3) {
      // Inside the ring: ride around the core to the side where the weak arc currently is.
      // Orbit: advance along the ring (at most ~30 degrees ahead) instead of cutting across the core.
      const cur = Math.atan2(d.y - cs.y, d.x - cs.x);
      const diff = Math.atan2(Math.sin(dyn.gapAngle + 0.25 - cur), Math.cos(dyn.gapAngle + 0.25 - cur));
      const stepA = Math.max(-0.5, Math.min(0.5, diff));
      ux = Math.cos(cur + stepA);
      uy = Math.sin(cur + stepA);
      ox = cs.x + 0.5;
      oy = cs.y + 0.5;
      dist0 = ring;
    } else {
      ux = d.x - aim.x;
      uy = d.y - aim.y;
      const l = Math.hypot(ux, uy) || 1;
      ux /= l;
      uy /= l;
      if (dyn.mode === 'gap') {
        ox = cs.x + 0.5;
        oy = cs.y + 0.5;
        ux = d.x - ox;
        uy = d.y - oy;
        const l2 = Math.hypot(ux, uy) || 1;
        ux /= l2;
        uy /= l2;
        dist0 = ring;
      }
    }
    const w = this.world;
    const px = Math.min(w.width - 3, Math.max(3, ox + ux * dist0));
    const py = Math.min(w.height - 3, Math.max(3, oy + uy * dist0));
    const dx = px - d.x;
    const dy = py - d.y;
    const dist = Math.hypot(dx, dy);
    // Chasing the weak arc is only worth it where the way is open (digging a ring tunnel through the
    // armour would cost more than the 2.6x gains): otherwise hold position and keep cutting the core.
    const ringMove = dyn.mode === 'gap' && fromCenter < ring + 3;
    const wayOpen = !ringMove || !this.rayFirstSolid(d.x, d.y, px, py);
    // Closed window (burst weapons wait) only when the beam's first solid cell is core material;
    // otherwise the beam is just cutting rock in the way.
    if (this.rayFirstSolid(d.x, d.y, aim.x, aim.y) && this.ray.mat === Mat.CoreMaterial) {
      this.apHold = this.coreHold(idx, this.ray.x, this.ray.y);
      this.apLaserHold = this.apHold && dyn.mode === 'heat';
    }
    if (this.apLaserHold && this.nano.active) this.nano.recall();
    if (dist < 1.5 || !wayOpen) {
      this.apActive = true;
      this.apGx = 0;
      this.apGy = 0;
      return true;
    }
    this.steerAp(dx / dist, dy / dist, 1);
    return true;
  }

  private apWasFight = false;
  private apBandK = -1;
  private apBandTime = 0;
  private apNextTick = -999;

  private bandSolid(lo: number, hi: number, y0: number, h: number): number {
    let n = 0;
    for (let y = Math.floor(y0); y < y0 + h; y++) for (let x = lo; x <= hi; x++) if (this.world.getMat(x, y) !== Mat.Air) n++;
    return n;
  }

  /** Column of the solid cell nearest (horizontally) to x within rows [y0, y0+h), or -1 if the band is clean. */
  private bandNearestX(lo: number, hi: number, y0: number, h: number, x: number): number {
    const w = this.world;
    const cx = Math.min(hi, Math.max(lo, Math.floor(x)));
    const ya = Math.floor(y0);
    for (let r = 0; cx - r >= lo || cx + r <= hi; r++) {
      for (let y = ya; y < ya + h; y++) {
        if (cx + r <= hi && w.getMat(cx + r, y) !== Mat.Air) return cx + r;
        if (r > 0 && cx - r >= lo && w.getMat(cx - r, y) !== Mat.Air) return cx - r;
      }
    }
    return -1;
  }

  /** Nearest solid cell inside the current layer band (forward-biased): cuts the layer evenly, front to back. */
  private bandTarget(out: TargetResult): void {
    const w = this.world;
    const d = this.drone;
    const R = Math.floor(this.laser.stats.range);
    const y0 = Math.floor(this.apBandY) - 4; // one row of overlap above and below the 7-row band
    let best = Infinity;
    out.found = false;
    for (let y = y0; y <= y0 + 8; y++) {
      for (let x = Math.floor(d.x) - R; x <= Math.floor(d.x) + R; x++) {
        if (w.getMat(x, y) === Mat.Air) continue;
        const dx = x + 0.5 - d.x;
        const dy = y + 0.5 - d.y;
        const dist = Math.hypot(dx, dy);
        if (dist > R) continue;
        const score = dist * (dx * this.apDir > 0 ? 1 : 1.6);
        if (score < best) {
          best = score;
          out.x = x + 0.5;
          out.y = y + 0.5;
          out.found = true;
        }
      }
    }
  }

  private autopilotStep(): void {
    this.apTick++;
    this.apAx = 0;
    this.apAy = 0;
    const c = this.nearestCore();
    if (!c) return;
    const d = this.drone;
    const w = this.world;
    this.apFight = false;
    this.apHold = false;
    this.apLaserHold = false;
    // Close to a core: fight it with its mechanic in mind (stand-off, weak side, fire windows).
    if (c.dist < c.core.site.shell + 40 && this.coreFight(c)) {
      this.apWasFight = true;
      return;
    }
    if (this.apWasFight) {
      // Fight over (core down): the layers around it were left unfinished, so rescan from the top.
      this.apWasFight = false;
      this.apK = 0;
      this.apBandK = -1;
      this.apFront = -1;
      this.apRedo.length = 0;
      this.apTries.clear();
    }
    const tx = c.dx;
    const ty = c.dy;
    const tdist = c.dist;
    if (tdist < 2) return;
    const BAND_H = 7;
    const BAND_CRUMBS = 0.02 * BAND_H * (w.width - 8); // a band with < 5 % left counts as clean
    if (!this.apReady) {
      this.apReady = true;
      this.apDir = d.x < w.width / 2 ? 1 : -1;
      let top = Infinity;
      for (let x = 0; x < w.width; x += 8) top = Math.min(top, surfaceY(x, w));
      this.apBase = Math.floor(top);
      this.apBandK = -1;
      this.apK = Math.max(0, Math.floor((d.y - this.apBase) / BAND_H));
      this.apFront = this.apK - 1;
      this.apRedo.length = 0;
      this.apTries.clear();
    }
    this.apSweep = false;
    let gx: number;
    let gy: number;
    let speed = 1;
    if (c.dist < 45 || tdist < 45) {
      gx = tx / tdist;
      gy = ty / tdist;
    } else {
      // Whole width, layer by layer: a band only counts as done when nothing solid is left in it.
      const lo = 4;
      const hi = w.width - 4;
      if (this.apBandK !== this.apK) {
        this.apBandK = this.apK;
        this.apBandTime = 0;
        this.apNextTick = -999;
      }
      this.apBandTime += 1 / 60;
      // Head for the nearest leftover in this band (checked a few times per second); advance when clean.
      if (this.apTick - this.apNextTick >= 12) {
        this.apNextTick = this.apTick;
        for (let guard = 0; guard < 60; guard++) {
          const nx = this.bandNearestX(lo, hi, this.apBase + this.apK * BAND_H, BAND_H, d.x);
          // Unreachable leftovers must not stall the sweep forever: each band has a time budget.
          if (nx >= 0 && this.apBandTime <= 45 && this.bandSolid(lo, hi, this.apBase + this.apK * BAND_H, BAND_H) > BAND_CRUMBS) {
            if (Math.abs(nx - d.x) > 2) this.apDir = nx > d.x ? 1 : -1;
            break;
          }
          this.apAdvance(lo, hi, BAND_H, BAND_CRUMBS);
          this.apBandK = this.apK;
          this.apBandTime = 0;
        }
      }
      const yd = this.apBase + this.apK * BAND_H + BAND_H / 2;
      const xa = Math.min(w.width - 2, Math.max(2, d.x + this.apDir * 6));
      this.apSweep = true;
      this.apBandY = yd;
      const dx = xa - d.x;
      const dy = yd - d.y;
      const len = Math.hypot(dx, dy) || 1;
      gx = dx / len;
      gy = dy / len;
      // Slow down while the laser is chewing (less so with a stronger laser), so the band is really cleared.
      if (this.laserOn) speed = Math.min(1, 0.35 + 0.05 * this.progression.level('laserDamage'));
    }
    this.steerAp(gx, gy, speed);
  }

  /** Leaves the current band; one that still has leftovers is queued for up to two later revisits. */
  private apAdvance(lo: number, hi: number, bandH: number, crumbs: number): void {
    const k = this.apK;
    if (k > this.apFront) this.apFront = k;
    const tries = this.apTries.get(k) ?? 0;
    if (tries < 2 && this.bandSolid(lo, hi, this.apBase + k * bandH, bandH) > crumbs) {
      this.apTries.set(k, tries + 1);
      this.apRedo.push(k);
    }
    // Revisit the shallowest unfinished band once the sweep is a few bands deeper.
    if (this.apRedo.length > 0 && this.apFront - this.apRedo[0] >= 3) this.apK = this.apRedo.shift()!;
    else this.apK = this.apFront + 1;
  }

  /** Steers the rig along (gx,gy); if terrain blocks, marks the blocking cell for the laser. */
  private steerAp(gx: number, gy: number, speed: number): void {
    const d = this.drone;
    const w = this.world;
    this.apActive = true;
    this.apGx = gx;
    this.apGy = gy;
    const px = d.x + gx * 1.4;
    const py = d.y + gy * 1.4;
    if (!d.collides(w, px, py)) {
      this.apAx = gx * speed;
      this.apAy = gy * speed;
      return;
    }
    this.apBlocked = true;
    const h = d.half - 0.01;
    let best = Infinity;
    for (let y = Math.floor(py - h); y <= Math.floor(py + h); y++) {
      for (let x = Math.floor(px - h); x <= Math.floor(px + h); x++) {
        if (w.getMat(x, y) === Mat.Air) continue;
        const dist = Math.hypot(x + 0.5 - d.x, y + 0.5 - d.y);
        if (dist < best) {
          best = dist;
          this.pathTarget.x = x + 0.5;
          this.pathTarget.y = y + 0.5;
          this.pathTarget.found = true;
        }
      }
    }
  }

  private onCellDestroyed(x: number, y: number, m: Mat): void {
    const def = MATERIALS[m];
    this.stats.destroyed++;
    this.stats.destroyedByMat[m]++;
    this.progression.earn(def.value);
    this.reactions.onDestroyed(x, y, m);
    if (m === Mat.CoreMaterial) this.onCoreCellDestroyed(x, y);
    this.destroyedThisTick++;
    this.sfx.cellBreak(BREAK_KIND[m] ?? 'rock');
    // Fewer particles per cell during mass destruction keeps the pool readable.
    const n = this.destroyedThisTick > 40 ? (Math.random() < 0.3 ? 1 : 0) : def.emissive ? 3 : 2;
    for (let i = 0; i < n; i++) {
      this.particles.emit(
        x + Math.random(),
        y + Math.random(),
        (Math.random() - 0.5) * 30,
        -10 - Math.random() * 25,
        def.color,
        0.5 + Math.random() * 0.6,
        Math.random() < 0.3 ? 1 : 0.6,
        70,
        def.emissive,
      );
    }
  }

  private static readonly FINALE_RINGS = [0, 0.3, 0.6, 1.0, 1.5];
  private static readonly FINALE_LENGTH = 2.6;

  /** Slow-motion shockwave finale after the last core broke; hands over to the final screen when done. */
  private updateFinale(dt: number): void {
    this.finale += dt;
    this.shake = Math.max(this.shake, 2.4);
    while (this.finaleRing < Game.FINALE_RINGS.length && this.finale >= Game.FINALE_RINGS[this.finaleRing]) {
      const k = this.finaleRing++;
      const n = 110;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + k * 0.4;
        const v = 45 + k * 32;
        const col = i % 4 === 0 ? 0xffffff : i % 4 === 1 ? 0xd040ff : i % 4 === 2 ? 0x29d8f0 : 0xffd24a;
        this.particles.emit(this.finaleAt.x, this.finaleAt.y, Math.cos(a) * v, Math.sin(a) * v, col, 1.0 + k * 0.15, 1, 4, true);
      }
      if (k > 0) this.sfx.resonance();
    }
    if (this.finale >= Game.FINALE_LENGTH) {
      this.finale = 0;
      this.onVictory?.();
    }
  }

  private onCoreCellDestroyed(x: number, y: number): void {
    for (const c of this.cores) {
      const r = c.site.radius + 1;
      if (Math.abs(x - c.site.x) > r || Math.abs(y - c.site.y) > r || c.remaining === 0) continue;
      c.remaining--;
      this.onCoreHit?.(c);
      if (c.remaining === 0) {
        this.onCoreDestroyed?.(this.cores.indexOf(c), this.cores.filter((k) => k.remaining === 0).length);
        this.shake = 3;
        for (let i = 0; i < 80; i++) {
          const a = Math.random() * Math.PI * 2;
          const v = 20 + Math.random() * 80;
          this.particles.emit(c.site.x, c.site.y, Math.cos(a) * v, Math.sin(a) * v, i % 2 ? 0xd040ff : 0xffffff, 0.8 + Math.random() * 0.8, 1, 10, true);
        }
        this.sfx.pulse();
      }
      if (!this.victorySeen && this.cores.every((k) => k.remaining === 0)) {
        this.victorySeen = true;
        this.echoGained = this.progression.echoAward(this.cores.length);
        this.progression.echo += this.echoGained;
        this.finale = 0.0001;
        this.finaleRing = 0;
        this.finaleAt = { x: c.site.x, y: c.site.y };
        this.sfx.finale();
        this.onFinale?.();
      }
      return;
    }
  }

  /** Slow, faint dust drifting through the light around the rig. */
  private emitDust(h: number): void {
    this.dustTimer -= h;
    if (this.dustTimer > 0) return;
    this.dustTimer = 0.12;
    const a = Math.random() * Math.PI * 2;
    const r = 4 + Math.random() * 26;
    const x = this.drone.x + Math.cos(a) * r;
    const y = this.drone.y + Math.sin(a) * r;
    if (this.world.getMat(Math.floor(x), Math.floor(y)) !== Mat.Air) return;
    this.particles.emit(x, y, (Math.random() - 0.5) * 1.5, 0.6 + Math.random() * 1.2, Math.random() < 0.8 ? 0x384058 : 0x2c5a66, 3 + Math.random() * 3, 0.35, 0, true);
  }

  private checkVaults(): void {
    for (const v of this.vaults) {
      if (v.found) continue;
      const s = v.site;
      if (this.drone.x >= s.x0 && this.drone.x <= s.x1 + 1 && this.drone.y >= s.y0 && this.drone.y <= s.y1 + 1) {
        v.found = true;
        const rf = 30;
        const mp = Math.round(this.progression.totalMp * 0.1 + 1000);
        this.progression.earnRf(rf);
        this.progression.earn(mp);
        this.sfx.purchase();
        this.onVault?.(rf, mp);
      }
    }
  }

  private totalCells = 0;

  /**
   * Share of the world's solid cells destroyed so far (0..1). `solid + destroyed` is
   * invariant while playing, so the baseline is measured once, lazily, after load.
   */
  clearedFraction(): number {
    if (this.totalCells === 0) this.totalCells = this.world.countSolid() + this.stats.destroyed;
    return this.totalCells > 0 ? Math.min(1, this.stats.destroyed / this.totalCells) : 0;
  }

  /** Nearest core that still has material, for the scanner UI. */
  nearestCore(): { core: CoreState; dist: number; dx: number; dy: number } | null {
    let best: { core: CoreState; dist: number; dx: number; dy: number } | null = null;
    for (const c of this.cores) {
      if (c.remaining === 0) continue;
      const dx = c.site.x - this.drone.x;
      const dy = c.site.y - this.drone.y;
      const dist = Math.hypot(dx, dy);
      if (!best || dist < best.dist) best = { core: c, dist, dx, dy };
    }
    return best;
  }

  /** Samples the MP income over 5 s windows (idle windows are ignored). */
  private trackIncome(h: number): void {
    this.incomeT += h;
    if (this.incomeT < 5) return;
    const gained = this.progression.totalMp - this.incomeMp;
    if (gained > 0) {
      const r = gained / this.incomeT;
      this.income = this.income > 0 ? this.income * 0.8 + r * 0.2 : r;
    }
    this.incomeT = 0;
    this.incomeMp = this.progression.totalMp;
  }

  /**
   * Credits progress for time spent away: clears terrain top-down at a reduced rate.
   * Cores and their surroundings are never touched. Returns null when nothing was earned.
   */
  applyOffline(now: number, savedAt: number): OfflineResult | null {
    if (this.cores.every((c) => c.remaining === 0)) return null;
    const { seconds, budget } = offlineBudget(now - savedAt, this.income);
    if (budget <= 0) return null;
    const mult = this.progression.mpMultiplier();
    const r = clearOffline(this.world, this.cores.map((c) => c.site), budget, mult);
    r.seconds = seconds;
    if (r.cells === 0) return null;
    this.progression.earn(r.mp);
    this.stats.destroyed += r.cells;
    for (let i = 0; i < r.byMat.length; i++) this.stats.destroyedByMat[i] += r.byMat[i];
    r.mp *= mult;
    return r;
  }

  /** Snapshot of all persistent state. */
  toSave(): SaveData {
    const p = this.progression;
    return {
      version: SAVE_VERSION,
      savedAt: Date.now(),
      seed: this.world.seed,
      width: this.world.width,
      height: this.world.height,
      progression: { mp: p.mp, totalMp: p.totalMp, rf: p.rf, totalRf: p.totalRf, levels: { ...p.levels }, echo: p.echo },
      stats: { destroyed: this.stats.destroyed, playTime: this.playTime },
      income: this.income,
      drone: { x: this.drone.x, y: this.drone.y },
      emitters: this.emitters.map((e) => ({ x: e.x, y: e.y })),
      victorySeen: this.victorySeen,
      prestige: this.progression.prestige,
      vaults: this.vaults.map((v) => v.found),
      nano: this.nano.active ? { x: this.nano.anchorX, y: this.nano.anchorY } : null,
      fog: this.fog.encode(),
      generator: this.generatorVersion,
      cores: this.cores.length,
      chunks: serializeChunks(this.world),
    };
  }

  /** Restores a validated save onto a world generated from the same seed/size. */
  applySave(d: SaveData): void {
    const p = this.progression;
    p.mp = d.progression.mp;
    p.totalMp = d.progression.totalMp;
    p.rf = d.progression.rf;
    p.totalRf = d.progression.totalRf;
    p.echo = d.progression.echo ?? 0;
    for (const id of Object.keys(p.levels) as UpgradeId[]) {
      const v = d.progression.levels[id];
      if (typeof v === 'number') p.levels[id] = v;
    }
    this.stats.destroyed = d.stats.destroyed;
    this.playTime = d.stats.playTime;
    this.income = d.income ?? (d.stats.playTime > 60 ? (d.progression.totalMp / d.stats.playTime) * 0.5 : 0);
    this.incomeMp = p.totalMp;
    this.victorySeen = d.victorySeen;
    p.prestige = d.prestige;
    d.vaults.forEach((f, i) => {
      if (this.vaults[i]) this.vaults[i].found = f;
    });
    applySavedChunks(this.world, d.chunks);
    for (const c of this.cores) c.remaining = countCoreCells(this.world, c.site);
    this.drone.x = d.drone.x;
    this.drone.y = d.drone.y;
    this.camera.x = this.camera.targetX = this.drone.x;
    this.camera.y = this.camera.targetY = this.drone.y;
    this.applyUpgrades();
    this.emitters.length = 0;
    const es = p.emitterStats();
    for (const e of d.emitters.slice(0, p.maxEmitters())) this.emitters.push(new Emitter(e.x, e.y, es));
    if (d.nano && p.nanoUnlocked()) this.nano.deploy(d.nano.x, d.nano.y);
    // v2 saves have no fog: reveal around the restored rig (sky stays revealed).
    if (!d.fog || !this.fog.decode(d.fog)) this.fog.reveal(this.drone.x, this.drone.y, 30);
  }

  private drawEmitters(): void {
    const g = this.emitterGfx;
    g.clear();
    // Drill missiles
    for (const m of this.drill.missiles) {
      g.rect(m.x - 0.6, m.y - 0.6, 1.2, 1.2).fill(0xffd27a);
      g.moveTo(m.x, m.y).lineTo(m.x - m.dx * 3, m.y - m.dy * 3).stroke({ width: 0.6, color: 0xff7a1a, alpha: 0.7 });
    }
    // Nano swarm
    if (this.nano.active) {
      const n = this.nano.stats.count;
      g.circle(this.nano.anchorX, this.nano.anchorY, this.nano.stats.leash).stroke({ width: 0.3, color: 0x29d8f0, alpha: 0.15 });
      for (let i = 0; i < n; i++) {
        g.rect(this.nano.x[i] - 0.35, this.nano.y[i] - 0.35, 0.7, 0.7).fill(this.nano.cutting[i] ? 0xffffff : 0x29d8f0);
      }
    }
    // Resonance cores: pulsing shield rings (only when on screen).
    const [bx0, by0, bx1, by1] = this.camera.bounds();
    for (const c of this.cores) {
      if (c.remaining === 0) continue;
      const s = c.site;
      if (s.x + s.shell < bx0 || s.x - s.shell > bx1 || s.y + s.shell < by0 || s.y - s.shell > by1) continue;
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 3);
      const ci = this.cores.indexOf(c);
      const d = this.behavior.dyn[ci];
      let col = 0xd040ff;
      let alpha = 0.25 + 0.35 * pulse;
      let width = 0.6;
      if (d.mode === 'pulse') {
        const open = d.mult > 1;
        col = open ? 0x7fffd4 : 0x8a3dc0;
        alpha = open ? 0.95 : 0.35;
        width = open ? 1.4 : 0.9;
      } else if (d.mode === 'heat') {
        col = d.lock > 0 ? 0x6a6a8a : d.heat > 0.66 ? 0xff3b2a : d.heat > 0.33 ? 0xff9a2a : 0xd040ff;
        alpha = d.lock > 0 ? 0.3 : 0.3 + 0.6 * d.heat;
        width = 0.6 + d.heat * 1.2;
      } else if (d.mode === 'regrow') {
        const healing = d.idle > 2 && c.remaining < c.total;
        col = healing ? 0x46e890 : 0xd040ff;
        alpha = healing ? 0.5 + 0.4 * pulse : alpha;
        width = healing ? 1.2 : 0.6;
      } else if (d.mode === 'phases') {
        col = d.lock > 0 ? 0xdff8ff : 0x7fe3ff;
        alpha = d.lock > 0 ? 0.95 : 0.4;
        width = d.lock > 0 ? 1.8 : 0.7;
      }
      g.circle(s.x + 0.5, s.y + 0.5, s.shell + 2 + pulse * 1.5).stroke({ width, color: col, alpha });
      if (d.mode === 'gap') {
        const r = s.shell + 2.5;
        const a0 = d.gapAngle - GAP_WIDTH / 2;
        g.moveTo(s.x + 0.5 + Math.cos(a0) * r, s.y + 0.5 + Math.sin(a0) * r)
          .arc(s.x + 0.5, s.y + 0.5, r, a0, a0 + GAP_WIDTH)
          .stroke({ width: 2.2, color: 0xfff1a0, alpha: 0.95 });
      }
      for (let k = 1; k < s.shield; k++) {
        g.circle(s.x + 0.5, s.y + 0.5, s.shell + 3 + k * 1.6).stroke({ width: 0.3, color: col, alpha: 0.18 });
      }
    }
    // Fracture charges (blinking)
    for (const c of this.fracture.charges) {
      const on = Math.floor(c.fuseLeft * 8) % 2 === 0;
      g.rect(c.x - 0.2, c.y - 0.2, 1.4, 1.4).fill(on ? 0xff3b2a : 0x5a1010);
    }
    for (const e of this.emitters) {
      if (e.firing && e.beam.hit && !this.paused) {
        g.moveTo(e.x, e.y).lineTo(e.beam.endX, e.beam.endY).stroke({ width: 0.9, color: 0x29d8f0, alpha: 0.35 });
        g.moveTo(e.x, e.y).lineTo(e.beam.endX, e.beam.endY).stroke({ width: 0.3, color: 0xdfffff, alpha: 0.95 });
        g.circle(e.beam.endX, e.beam.endY, 0.8).fill({ color: 0x9ff4ff, alpha: 0.7 });
      }
    }
    // Emitter sprites (pooled to the emitter count).
    const tex = sprites().emitter;
    while (this.emitterSprites.children.length < this.emitters.length) {
      const sp = new Sprite(tex.idle);
      sp.anchor.set(0.5);
      sp.scale.set(SPRITE_SCALE);
      this.emitterSprites.addChild(sp);
    }
    while (this.emitterSprites.children.length > this.emitters.length) this.emitterSprites.removeChildAt(0).destroy();
    this.emitters.forEach((e, i) => {
      const sp = this.emitterSprites.children[i] as Sprite;
      sp.texture = e.firing ? tex.active : tex.idle;
      sp.position.set(e.x, e.y);
    });
  }

  private drawWaves(): void {
    const g = this.waveGfx;
    g.clear();
    for (const w of this.pulse.waves) {
      const life = Math.min(1, w.r / w.maxR);
      const fade = w.r >= w.maxR ? Math.max(0, 1 - (w.age - w.maxR / 45) / 0.25) : 1;
      g.circle(w.x, w.y, Math.max(0.5, w.r)).stroke({ width: 1.2 * (1 - life * 0.5), color: 0x29d8f0, alpha: 0.85 * fade });
      g.circle(w.x, w.y, Math.max(0.3, w.r * 0.85)).stroke({ width: 0.5, color: 0xffffff, alpha: 0.5 * fade });
      if (life < 0.35) g.circle(w.x, w.y, 2 + w.r * 0.4).fill({ color: 0xbff6ff, alpha: 0.5 * (1 - life / 0.35) });
    }
  }

  private drawBeam(): void {
    const g = this.beamGfx;
    g.clear();
    if (!this.laserOn || this.paused) return;
    const ox = this.drone.x;
    const oy = this.drone.y;
    const ex = this.beam.endX;
    const ey = this.beam.endY;
    const flicker = 0.8 + Math.sin(this.time * 70) * 0.2;
    const w = this.laser.stats.width;
    g.moveTo(ox, oy).lineTo(ex, ey).stroke({ width: (1.6 + w * 0.8) * flicker, color: 0xff7a1a, alpha: 0.35 });
    g.moveTo(ox, oy).lineTo(ex, ey).stroke({ width: 0.7 + w * 0.3, color: 0xffd27a, alpha: 0.9 });
    g.moveTo(ox, oy).lineTo(ex, ey).stroke({ width: 0.25, color: 0xffffff, alpha: 1 });
    if (this.beam.hit) {
      g.circle(ex, ey, 1.6 * flicker).fill({ color: 0xff9a2a, alpha: 0.5 });
      g.circle(ex, ey, 0.7).fill({ color: 0xffffff, alpha: 0.95 });
    }
  }

  private drawDrone(): void {
    const set = sprites().rig;
    const frames = this.firing || this.laserOn ? set.firing : set.idle;
    const sp = this.droneSprite;
    sp.texture = frames[Math.floor(this.time * 12) & 1];
    sp.position.set(this.drone.x, this.drone.y + Math.sin(this.time * 4) * 0.15);
    // Face the aim point and lean into the flight direction.
    const face = this.aim.x < this.drone.x ? -1 : 1;
    sp.scale.set(SPRITE_SCALE * face, SPRITE_SCALE);
    sp.rotation = Math.max(-0.3, Math.min(0.3, this.drone.vx * 0.008));
  }

  destroy(): void {
    this.stop();
    this.sfx.laser(false, 0, false);
    this.sfx.dispose();
    this.input.destroy();
    this.app.stage.removeChild(this.scene);
    this.terrain.destroy();
    this.scene.destroy({ children: true });
  }
}
