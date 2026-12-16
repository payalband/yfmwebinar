// SPDX-License-Identifier: AGPL-3.0-only
// The numbers behind recording in the host's browser, in one place: they trade picture and sound quality
// against memory, disk space and bandwidth, and decide how patiently the server is waited for.
export const RECORDING_POLICY = Object.freeze({
    // MediaRecorder's target bitrates, in bits per second.
    videoBitsPerSecond: 2_500_000,
    audioBitsPerSecond: 128_000,
    // A piece of the recording is handed to the store and the uploader this often. It is also about the most
    // that is lost when the tab closes unexpectedly.
    timesliceMs: 2_000,
    // How much may wait to be uploaded (in memory) while recording before the rest is uploaded from disk instead.
    maxUploadBacklogBytes: 200 * 1024 * 1024,
    // Waits between tries to tell the server the recording ended, while it or the network is briefly unavailable.
    endRetryDelaysMs: Object.freeze([1_000, 3_000, 10_000]),
    // The server answers once the recorder is capturing or the file is saved (up to ~30s); this is a safety net.
    pendingTimeoutMs: 60_000,
    // The browser reads a downloaded file in the background, so its object URL is kept this long.
    downloadUrlLifetimeMs: 60_000,
});
