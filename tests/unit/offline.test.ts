import { describe, expect, it } from 'vitest';
import { World } from '../../src/world/World';
import { MATERIALS, Mat } from '../../src/world/materials';
import { coreSites, countCoreCells, generateWorld } from '../../src/world/generator';
import { OFFLINE_CAP_MS, OFFLINE_CORE_MARGIN, OFFLINE_EFFICIENCY, OFFLINE_MIN_MS, clearOffline, offlineBudget } from '../../src/world/offline';

describe('offlineBudget', () => {
  it('grants nothing for short absences or zero income', () => {
    expect(offlineBudget(OFFLINE_MIN_MS - 1, 10).budget).toBe(0);
    expect(offlineBudget(3600_000, 0).budget).toBe(0);
    expect(offlineBudget(-5000, 10).budget).toBe(0);
    expect(offlineBudget(NaN, 10).budget).toBe(0);
  });
  it('scales with time at reduced efficiency and caps the duration', () => {
    const one = offlineBudget(3600_000, 10);
    expect(one.seconds).toBe(3600);
    expect(one.budget).toBeCloseTo(3600 * 10 * OFFLINE_EFFICIENCY);
    const long = offlineBudget(OFFLINE_CAP_MS * 10, 10);
    expect(long.seconds).toBe(OFFLINE_CAP_MS / 1000);
  });
});

describe('clearOffline', () => {
  it('clears top-down and stops at the budget', () => {
    const w = new World(128, 128, 1);
    for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) w.setMat(x, y, Mat.Stone);
    const r = clearOffline(w, [], 128 * 3);
    expect(r.cells).toBe(128 * 3);
    expect(r.mp).toBe(128 * 3);
    for (let x = 0; x < 128; x++) {
      expect(w.getMat(x, 2)).toBe(Mat.Air);
      expect(w.getMat(x, 3)).toBe(Mat.Stone);
    }
  });
  it('respects the MP multiplier', () => {
    const w = new World(128, 128, 1);
    for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) w.setMat(x, y, Mat.Stone);
    const r = clearOffline(w, [], 100, 2);
    expect(r.cells).toBe(50);
  });
  it('never touches cores, their armour or the zone around them', () => {
    const spec = { width: 512, height: 1024, seed: 7, cores: 3, echo: 0 };
    const w = new World(spec.width, spec.height, spec.seed);
    generateWorld(w, { cores: 3, echo: 0 });
    const sites = coreSites(spec);
    const before = sites.map((s) => countCoreCells(w, s));
    const ti = (() => {
      let n = 0;
      for (let y = 0; y < w.height; y++) for (let x = 0; x < w.width; x++) if (w.getMat(x, y) === Mat.TitaniumMatrix) n++;
      return n;
    })();
    const r = clearOffline(w, sites, 1e12); // unlimited budget
    expect(r.cells).toBeGreaterThan(1000);
    sites.forEach((s, i) => expect(countCoreCells(w, s)).toBe(before[i]));
    let ti2 = 0;
    for (let y = 0; y < w.height; y++) {
      for (let x = 0; x < w.width; x++) {
        const m = w.getMat(x, y);
        if (m === Mat.TitaniumMatrix) ti2++;
      }
    }
    expect(ti2).toBe(ti);
    // Zone cells that were solid before must still be solid.
    const w0 = new World(spec.width, spec.height, spec.seed);
    generateWorld(w0, { cores: 3, echo: 0 });
    for (const s of sites) {
      for (let y = Math.floor(s.y - s.shell - 4); y <= s.y + s.shell + 4; y++) {
        for (let x = Math.floor(s.x - s.shell - 4); x <= s.x + s.shell + 4; x++) {
          if (Math.hypot(x - s.x, y - s.y) <= s.shell + OFFLINE_CORE_MARGIN) expect(w.getMat(x, y)).toBe(w0.getMat(x, y));
        }
      }
    }
    expect(r.mp).toBe(r.byMat.reduce((a, n, m) => a + n * MATERIALS[m].value, 0));
  });
});
