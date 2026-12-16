// SPDX-License-Identifier: AGPL-3.0-only

// Where in-browser recording uploads collect their pieces until they're finished: "disk" (CLIENT_RECORDING_DIR,
// which distributed instances must share, e.g. NFS) or "s3" (objects in S3_BUCKET, so no shared disk is needed).
// "auto" is s3 when distributed with S3_BUCKET set, disk otherwise.
// The parts of the configuration this reads.
export interface UploadStagingConfig {
    clientRecording?: { staging?: string };
    scaling?: { distributed?: boolean };
    recording?: { s3?: object | null };
}

export function uploadStaging(cfg: UploadStagingConfig): string {
    const staging = cfg.clientRecording?.staging || 'auto';
    if (staging !== 'auto') return staging;
    return cfg.scaling?.distributed && cfg.recording?.s3 ? 's3' : 'disk';
}
