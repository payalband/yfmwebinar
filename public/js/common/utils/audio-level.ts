// SPDX-License-Identifier: AGPL-3.0-only
// How loud a microphone is: the level of a block of samples, and how much of a level meter it fills.

// What a meter shows, in dBFS: below the floor is background noise (empty), the ceiling is loud speech (full).
const METER_FLOOR_DB = -60;
const METER_CEILING_DB = -10;

// Root mean square of samples between -1 and 1: 0 for silence, about 0.03 (-30 dBFS) for quiet speech.
export function rmsLevel(samples: Float32Array): number {
    if (!samples.length) return 0;
    let sum = 0;
    for (const v of samples) sum += v * v;
    return Math.sqrt(sum / samples.length);
}

// How much of a meter (0 to 1) an RMS level fills. On a decibel scale, as ears hear it, so quiet speech still shows.
export function meterLevel(rms: number): number {
    if (rms <= 0) return 0;
    const db = 20 * Math.log10(rms);
    return Math.min(1, Math.max(0, (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB)));
}
