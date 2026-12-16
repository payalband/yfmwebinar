// SPDX-License-Identifier: AGPL-3.0-only
// What the parts of recording uploads (recording-uploads.ts and this folder, s3-storage.ts) pass each other.
// Types only.
import type { SavedRecordingFile } from '../../../shared/api.ts';
import type { ClientRecordingMode } from '../../../shared/constants.ts';

// How an upload arrives: while recording, or once the recording stopped.
export type UploadMode = Exclude<ClientRecordingMode, 'local'>;

// An upload in progress, kept in the shared state (sessions.ts).
export interface UploadSession {
    id: string;
    tokenHash: string;
    room: string;
    identity: string;
    mode: UploadMode;
    contentType: string;
    filename: string;
    // The number of the piece expected next.
    next: number;
    bytes: number;
    startedAt: number;
    touchedAt: number;
}

// Where a finished recording ended up (what the browser is told, see shared/api.ts).
export type SavedResult = SavedRecordingFile;

// A finished upload, kept for a while to answer a repeated finish.
export interface FinishedUpload {
    tokenHash: string;
    result: SavedResult;
}

// A saved recording, as told to onSaved (e.g. for the recording.finished webhook).
export interface SavedRecording extends SavedResult {
    id: string;
    room: string;
    identity: string;
    complete: boolean;
    startedAt: Date;
    endedAt: Date;
}

// Where the pieces collect until the upload is finished: on disk (disk-staging.ts) or in S3 (s3-storage.ts).
export interface UploadStaging {
    // Pieces are written to this server's disk (its free space is checked).
    local?: boolean;
    create(session: UploadSession): Promise<void>;
    append(session: UploadSession, index: number, data: Uint8Array): Promise<void>;
    // Puts the pieces together in `filePath`.
    assemble(session: UploadSession, filePath: string): Promise<void>;
    discard(session: UploadSession): Promise<void>;
    cleanup(session: UploadSession): Promise<void>;
    // Keeps what had arrived of uploads cut off by a restart (`knownFiles()`: the uploads still in progress).
    recover?(knownFiles: () => Promise<Set<string>>, fix: (filePath: string) => Promise<unknown>): Promise<void>;
}

// Moves a finished recording to S3; resolves with its location.
export type StoreInS3 = (filePath: string, key: string, contentType: string) => Promise<string>;
