// SPDX-License-Identifier: AGPL-3.0-only
// Shared by the Node server and the browser client (served at /shared).

export const ROOM_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const ROOM_NAME_MAX = 64;
export const NAME_MAX = 32;
export const PASSWORD_MIN = 4;
export const PASSWORD_MAX = 64;

export const CHAT_TOPIC = 'lk.chat';
// Private chat messages and files: sent only to the recipient (LiveKit destinationIdentities).
export const DM_TOPIC = 'mirotalk-lk.dm';
export const FILE_TOPIC = 'mirotalk-lk.file';
export const DM_FILE_TOPIC = 'mirotalk-lk.file.dm';
export const FILE_MAX_BYTES = 25 * 1024 * 1024;
export const HOST_TOPIC = 'mirotalk-lk.host';
export const REACTION_TOPIC = 'mirotalk-lk.reaction';
// Pointers and freehand strokes drawn on a screen share (see public/js/features/annotations/annotations.ts).
export const ANNOTATION_TOPIC = 'mirotalk-lk.annotation';
// The shared whiteboard (see public/js/features/whiteboard/whiteboard.ts): small updates, pointers and scene requests are data
// messages on WHITEBOARD_TOPIC; whole scenes, large updates and images are text streams on WHITEBOARD_STREAM_TOPIC.
export const WHITEBOARD_TOPIC = 'mirotalk-lk.whiteboard';
export const WHITEBOARD_STREAM_TOPIC = 'mirotalk-lk.whiteboard.stream';
export const PERMISSION_REQUEST_TOPIC = 'mirotalk-lk.perm-request';

export const MEDIA_REQUEST_KINDS = Object.freeze(['mic', 'camera', 'screen'] as const);
export type MediaRequestKind = (typeof MEDIA_REQUEST_KINDS)[number];

// The only emoji reactions clients send or display.
export const REACTIONS = Object.freeze(['👍', '❤️', '😂', '😮', '😢', '👏', '🎉', '🤔'] as const);
export type Reaction = (typeof REACTIONS)[number];

// Whether `value` is one of `list`'s values (e.g. untrusted input checked against a list of allowed ones).
export const isOneOf = <T>(list: readonly T[], value: unknown): value is T => list.some((item) => item === value);

// Participant attribute set (by the server only) while a hand is raised: the time it was raised, in ms.
export const HAND_ATTRIBUTE = 'hand';

// Participant attribute set (by the server only) to the participant's role. Host tokens carry it from the
// start; the host can make others co-host or hand the host role over during the meeting.
export const ROLE_ATTRIBUTE = 'role';
export const ROLES = Object.freeze({ HOST: 'host', COHOST: 'cohost' } as const);
export type Role = (typeof ROLES)[keyof typeof ROLES];

// Participant attribute set (by the server only) on webinar attendees: they watch, chat and raise their hand, but
// can't publish and have no tile. Bringing them on stage removes it; moving someone to the audience sets it again.
export const ATTENDEE_ATTRIBUTE = 'attendee';

// Participant attribute set (by the server only) when a host or co-host grants mic/camera/screen permission
// ('m' | 'c' | 's') while room-wide moderation restricts participants.
export const PERMS_ATTRIBUTE = 'perms';

// Participant attribute set (by the server only) to a signed-in host's picture: an https:// link from their single
// sign-on provider (or their email's Gravatar). Guests type any name, so they never get one: a face is never faked.
export const AVATAR_ATTRIBUTE = 'avatar';

// Live captions: the captions agent (agent/main.py) sets this attribute on itself (to its speech-to-text provider)
// once it's in the room, and sends what people say on CAPTION_TOPIC. Both names must match the agent's.
export const CAPTIONS_ATTRIBUTE = 'captions';
export const CAPTION_TOPIC = 'mirotalk-lk.caption';

// Hosts and co-hosts moderate the meeting; only the host can end it for everyone or change roles.
export function isModerator(role: unknown): role is Role {
    return role === ROLES.HOST || role === ROLES.COHOST;
}

export const ERROR_CODES = Object.freeze({
    PASSWORD_REQUIRED: 'PASSWORD_REQUIRED',
    PASSWORD_INVALID: 'PASSWORD_INVALID',
    MEETING_NOT_STARTED: 'MEETING_NOT_STARTED',
    MEETING_NOT_STARTED_YET: 'MEETING_NOT_STARTED_YET',
    MEETING_ENDED: 'MEETING_ENDED',
    NAME_TAKEN: 'NAME_TAKEN',
    ROOM_FULL: 'ROOM_FULL',
    KNOCK_DENIED: 'KNOCK_DENIED',
    KNOCK_EXPIRED: 'KNOCK_EXPIRED',
} as const);
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

// Messages sent by the server (never by participants) on HOST_TOPIC.
export const HOST_MESSAGES = Object.freeze({
    MUTED: 'muted',
    CAMERA_OFF: 'camera-off',
    UNMUTE_REQUEST: 'unmute-request',
    CAMERA_ON_REQUEST: 'camera-on-request',
    RECORDING: 'recording',
    HAND_LOWERED: 'hand-lowered',
    // To hosts only: the list of people in the waiting room changed.
    WAITING: 'waiting',
    // To the person recording in their browser: another host stopped the recording.
    STOP_RECORDING: 'stop-recording',
    // To hosts only: the live stream stopped on its own (e.g. the platform refused the stream key), with `error`.
    STREAM_FAILED: 'stream-failed',
} as const);
export type HostMessageType = (typeof HOST_MESSAGES)[keyof typeof HOST_MESSAGES];

// In-browser (client-side) recording: where the host's browser keeps the file.
// local: on the host's device only; stream: uploaded to the server while recording; after: uploaded once stopped.
export const CLIENT_RECORDING_MODES = Object.freeze(['local', 'stream', 'after'] as const);
export type ClientRecordingMode = (typeof CLIENT_RECORDING_MODES)[number];
// Largest piece of a recording the browser uploads in one request.
export const RECORDING_CHUNK_MAX_BYTES = 16 * 1024 * 1024;
// Formats the server accepts for uploaded recordings (MediaRecorder's container) -> file extension.
export const RECORDING_FORMATS: Readonly<Record<string, string>> = Object.freeze({
    'video/webm': 'webm',
    'video/mp4': 'mp4',
});

// Meeting feedback (POST /api/feedback): a rating from 1 to FEEDBACK_RATING_MAX stars, and an optional comment.
export const FEEDBACK_RATING_MAX = 5;
export const FEEDBACK_COMMENT_MAX = 500;

// The file extension for a MediaRecorder MIME type ("video/webm;codecs=vp9,opus" -> "webm"), or '' if not accepted.
export function recordingExtension(mimeType: string | null | undefined): string {
    const container = String(mimeType || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
    return RECORDING_FORMATS[container] || '';
}

export function isValidRoomName(value: unknown): value is string {
    return typeof value === 'string' && ROOM_NAME_RE.test(value);
}

export function isValidPassword(value: unknown): value is string {
    return typeof value === 'string' && value.length >= PASSWORD_MIN && value.length <= PASSWORD_MAX;
}
