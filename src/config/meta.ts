// Single source of truth for the (working) game title. Rename here only.
export const GAME_TITLE = 'PROJEKT TERRA';
export const GAME_SUBTITLE = 'Fracture the World';
export const GAME_VERSION = '0.9.0';

/** Default world size for a new game (cells). */
export const DEFAULT_WORLD_WIDTH = 1536;
export const DEFAULT_WORLD_HEIGHT = 2560;
/** Hidden resonance cores; destroying all of them ends the game. */
export const CORE_COUNT = 3;
/** Each Echo digs 512 cells deeper (cap 5120); the width stays the same. */
export const MAX_WORLD_HEIGHT = 5120;
export function worldHeightFor(prestige: number): number {
  return Math.min(MAX_WORLD_HEIGHT, DEFAULT_WORLD_HEIGHT + 512 * Math.max(0, Math.floor(prestige)));
}
/** Upper bound of cores in later Echo worlds. */
export const MAX_CORES = 6;
/** Cores of a new world: each Echo adds one more core (capped). */
export function coreCountFor(prestige: number): number {
  return Math.min(MAX_CORES, CORE_COUNT + Math.max(0, prestige));
}
