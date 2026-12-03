import { MATERIALS, Mat } from './materials';
import type { CoreSite } from './generator';
import type { World } from './World';

/** Longest span that counts as "away" (ms). */
export const OFFLINE_CAP_MS = 2 * 3600_000;
/** Shorter absences (e.g. a page reload) grant nothing. */
export const OFFLINE_MIN_MS = 5 * 60_000;
/** Offline mining is slower than active play. */
export const OFFLINE_EFFICIENCY = 0.4;
/** Cells within this distance of a core's shell stay untouched. */
export const OFFLINE_CORE_MARGIN = 12;

export interface OfflineResult {
  /** Seconds of absence that were credited (after the cap). */
  seconds: number;
  /** Raw material value cleared (before the MP multiplier). */
  mp: number;
  cells: number;
  byMat: number[];
}

/** MP budget for an absence, or 0 when it is too short. */
export function offlineBudget(elapsedMs: number, incomePerSec: number): { seconds: number; budget: number } {
  if (!Number.isFinite(elapsedMs) || !Number.isFinite(incomePerSec) || elapsedMs < OFFLINE_MIN_MS || incomePerSec <= 0) {
    return { seconds: 0, budget: 0 };
  }
  const seconds = Math.min(elapsedMs, OFFLINE_CAP_MS) / 1000;
  return { seconds, budget: seconds * incomePerSec * OFFLINE_EFFICIENCY };
}

/**
 * Clears terrain top-down, row by row (like the Autopilot's layers), until `budget` MP is earned.
 * Never touches Core Material, Titanium armour or anything near a core (even a destroyed one).
 * The caller grants the MP; `world.onDestroy` is suspended so no effects fire.
 */
export function clearOffline(world: World, sites: readonly CoreSite[], budget: number, mult = 1): OfflineResult {
  const byMat = new Array<number>(MATERIALS.length).fill(0);
  const res: OfflineResult = { seconds: 0, mp: 0, cells: 0, byMat };
  if (budget <= 0) return res;
  const zones = sites.map((s) => {
    const r = s.shell + OFFLINE_CORE_MARGIN;
    return { x: s.x, y: s.y, r2: r * r, r };
  });
  const listener = world.onDestroy;
  world.onDestroy = null;
  try {
    for (let y = 0; y < world.height && res.mp * mult < budget; y++) {
      const near = zones.filter((z) => Math.abs(y - z.y) <= z.r);
      for (let x = 0; x < world.width && res.mp * mult < budget; x++) {
        const m = world.getMat(x, y);
        if (m === Mat.Air || m === Mat.CoreMaterial || m === Mat.TitaniumMatrix) continue;
        let skip = false;
        for (const z of near) {
          const dx = x - z.x;
          const dy = y - z.y;
          if (dx * dx + dy * dy <= z.r2) {
            skip = true;
            break;
          }
        }
        if (skip) continue;
        world.damage(x, y, 65535);
        res.mp += MATERIALS[m].value;
        res.cells++;
        byMat[m]++;
      }
    }
  } finally {
    world.onDestroy = listener;
  }
  return res;
}
