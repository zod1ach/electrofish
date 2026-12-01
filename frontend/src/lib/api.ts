/**
 * Calculator endpoints.
 *
 * Thin wrappers over `lib/http.ts`, so every failure is an `ApiError` whose
 * `message` is the backend's human-readable detail.
 *
 * URLs are relative (`lib/http.ts` has an empty base). An absolute base such
 * as `http://localhost:8000` is a different origin from the Electron build's
 * `127.0.0.1:8000` and is blocked by CORS.
 */

import { post } from './http';

/**
 * `POST /api/dc-bipole/wmm-lookup` — the Earth field at one point, in nT.
 *
 * The route reports pygeomag failures in the body rather than by status code
 * (`{status: "error", message}`), so the result is a discriminated union: a
 * caller must check `status` before it can reach `Bx`/`By`/`Bz`.
 */
export type WmmLookupResult =
  | { status: 'success'; Bx: number; By: number; Bz: number }
  | { status: 'error'; message: string };

export const api = {
  hvacNonmag: (params: Record<string, number | string>) =>
    post('/api/hvac-nonmag/calculate', params),

  hvacMag: (params: Record<string, number | string>) =>
    post('/api/hvac-mag/calculate', params),

  dcBipole: (params: Record<string, number | string>) =>
    post('/api/dc-bipole/calculate', params),

  dcBipoleWmm: (lat: number, lon: number, date?: string): Promise<WmmLookupResult> =>
    post<WmmLookupResult>('/api/dc-bipole/wmm-lookup', { lat, lon, date: date ?? '' }),

  wmmGrid: (params: Record<string, unknown>) =>
    post('/api/wmm/grid', params),

  wmmLine: (params: Record<string, unknown>) =>
    post('/api/wmm/line', params),

  cable3d: (params: Record<string, unknown>) =>
    post('/api/cable-3d/calculate', params),
};
