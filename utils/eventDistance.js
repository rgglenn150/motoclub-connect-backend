/**
 * A ride's optional distance in km (spec 011 D3, FR-007, research R7).
 * Shared by event creation and the distance edit so both accept the same values.
 */
export const MAX_DISTANCE_KM = 10000;
export const DISTANCE_MESSAGE =
  'Distance must be a number from 0 to 10000 km with at most one decimal place';

/**
 * @param {unknown} value
 * @returns {{ ok: true, value: number|null } | { ok: false, message: string }}
 *   `null` means "no distance".
 */
export function parseDistanceKm(value) {
  if (value === null || value === undefined || value === '') {
    return { ok: true, value: null };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, message: DISTANCE_MESSAGE };
  }
  const tenths = value * 10;
  if (value < 0 || value > MAX_DISTANCE_KM || Math.abs(tenths - Math.round(tenths)) > 1e-9) {
    return { ok: false, message: DISTANCE_MESSAGE };
  }
  return { ok: true, value: Math.round(tenths) / 10 };
}
