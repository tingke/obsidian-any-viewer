/**
 * Reading-position memory (v0.6 M0, TAB channel only — never embeds).
 *
 * Adjudication rules (promo/v0.6-tasks.md,验收红线):
 *   embed (frag)     → memory does not participate at all
 *   tab + locate     → locate wins, no restore; scrolling afterwards records
 *   tab, no fragment → memory restores
 * Storage is keyed by file path and only ever written from the tab view.
 */

export interface ReadingPosition {
  /** scrollTop of the kind's scroll surface at last visit. */
  scroll: number;
  /** Active worksheet name (sheet kind only). */
  sheet?: string;
  /** v0.9: viewer zoom factor chosen in the tab (1 = 100%). The PAGE is not
   *  stored: it is derived from scroll, and restoring it would silently jump
   *  the reader (the v0.8 resume-bar contract forbids that). */
  zoom?: number;
  /** Last-write timestamp — the LRU eviction key. */
  updated: number;
}

export type ReadingPositionMap = Map<string, ReadingPosition>;

/** Keep the persisted map bounded (mirrors Office Reader's 100-file LRU). */
export const READING_POSITION_CAP = 100;

/** Rebuild the map from persisted JSON; junk entries are dropped silently. */
export function sanitizePositions(raw: unknown): ReadingPositionMap {
  const map: ReadingPositionMap = new Map();
  if (!raw || typeof raw !== "object") return map;
  for (const [path, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!path || !value || typeof value !== "object") continue;
    const v = value as Partial<ReadingPosition>;
    if (typeof v.scroll !== "number" || !Number.isFinite(v.scroll) || v.scroll < 0) continue;
    map.set(path, {
      scroll: v.scroll,
      sheet: typeof v.sheet === "string" && v.sheet ? v.sheet : undefined,
      zoom: typeof v.zoom === "number" && Number.isFinite(v.zoom) && v.zoom > 0 ? v.zoom : undefined,
      updated: typeof v.updated === "number" && Number.isFinite(v.updated) ? v.updated : 0,
    });
  }
  return map;
}

/** Upsert a position and evict the least-recently-updated entry over the cap. */
export function notePosition(
  map: ReadingPositionMap,
  path: string,
  pos: { scroll: number; sheet?: string; zoom?: number },
): void {
  const previous = map.get(path);
  map.set(path, {
    scroll: pos.scroll,
    sheet: pos.sheet ?? previous?.sheet,
    // Zoom is written by the navbar; scrolling alone (pos.zoom undefined) must
    // not erase a remembered zoom.
    zoom: pos.zoom ?? previous?.zoom,
    updated: Date.now(),
  });
  if (map.size <= READING_POSITION_CAP) return;
  let oldestPath: string | null = null;
  let oldest = Infinity;
  for (const [key, value] of map) {
    if (value.updated < oldest) {
      oldest = value.updated;
      oldestPath = key;
    }
  }
  // The entry just written carries `Date.now()` and can never be the oldest,
  // so this always evicts somebody else.
  if (oldestPath) map.delete(oldestPath);
}
