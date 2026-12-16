// SPDX-License-Identifier: AGPL-3.0-only
// What the recording feature knows: what's being recorded in the meeting (reset on leaving by replacing it as a
// whole, so nothing of one meeting is left for the next) and the recordings made in this browser, which outlive it.
import type { ClientRecording, LiveStream, ServerRecording } from '../../../../shared/room-meta.ts';
import type { LiveRecording, RecordingItem } from './browser-recording.ts';
import type { UploadStatus } from './uploader.ts';
import { canRecordInBrowser } from './media.ts';
import { state } from '../../core/state.ts';
import type { Room } from '../../infrastructure/livekit/index.ts';

// A recording in this browser, with the upload status last told about.
export type Item = RecordingItem & { lastUploadStatus?: UploadStatus };
// The one this page records, once the server has noted it in the room metadata.
export type MyRecording = LiveRecording & Item & { noted?: boolean };

interface MeetingRecording {
    // LiveKit's room.isRecording (or the server's message): an egress is in the room, which records or streams it.
    egressActive: boolean;
    // The server records (room metadata).
    serverRec: ServerRecording | null;
    // The meeting is streamed live (room metadata).
    liveStream: LiveStream | null;
    // Someone records in their browser (room metadata).
    clientRec: ClientRecording | null;
    // Whether the REC badge is on.
    shown: boolean;
    // While a request is in flight.
    pending: 'start' | 'stop' | null;
    pendingTimer: ReturnType<typeof setTimeout> | undefined;
}

const newMeeting = (): MeetingRecording => ({
    egressActive: false,
    serverRec: null,
    liveStream: null,
    clientRec: null,
    shown: false,
    pending: null,
    pendingTimer: undefined,
});

export let meeting = newMeeting();

export function resetMeeting(): void {
    clearTimeout(meeting.pendingTimer);
    meeting = newMeeting();
}

// This page's recordings.
export const local: {
    // The recording in progress in this browser.
    mine: MyRecording | null;
    // While an in-browser recording is starting.
    starting: { room: Room; stop: boolean } | null;
    // Recordings in this browser: this page's (newest first) and ones an earlier visit left.
    items: Item[];
} = { mine: null, starting: null, items: [] };

export const clientSupported = (): boolean => state.capabilities.clientRecording && canRecordInBrowser();

// Someone else's in-browser recording only counts while they're in the meeting (their browser may have
// crashed without clearing it); one by you only while this page records.
export function clientActive(): boolean {
    if (local.mine) return true;
    const room = state.room;
    if (!meeting.clientRec || !room || meeting.clientRec.by === room.localParticipant?.identity) return false;
    return room.remoteParticipants.has(meeting.clientRec.by);
}

// While the meeting is streamed live, LiveKit reports it as recorded either way: only the server's note counts.
export const serverActive = (): boolean => Boolean(meeting.serverRec) || (meeting.egressActive && !meeting.liveStream);

export const isRecording = (): boolean => serverActive() || clientActive();
