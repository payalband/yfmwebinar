// SPDX-License-Identifier: AGPL-3.0-only
// The HTTP API's requests and responses (see https://docs.mirotalk.com/mirotalk-lk/api/), shared by the server (src/routes/) and the browser
// (public/js/infrastructure/api.ts) so the two can't drift apart. Types only: nothing here exists at run time.
import type { ClientRecordingMode, ErrorCode } from './constants.ts';
import type { WaitingGuest } from './protocol.ts';
import type { Moderation, ModerationKey, Spotlight, SpotlightType } from './room-meta.ts';

// Any error: a message in the request's language and, for some, a code the app reacts to.
export interface ApiErrorBody {
    error: string;
    code?: ErrorCode;
}

// POST /api/token.
export interface TokenRequest {
    name: string;
    room: string;
    password?: string;
    hostKey?: string;
    // Rejoining as the same participant (LiveKit replaces the old session).
    identity?: string;
    // When this starts the meeting: the waiting room, webinar mode and moderation settings it starts with, and
    // whether it's end-to-end encrypted (the key itself stays in the browser).
    waitingRoom?: boolean;
    webinar?: boolean;
    moderation?: Partial<Moderation>;
    e2ee?: boolean;
}

// What lets a browser join a meeting: POST /api/token, or a guest let in from the waiting room (POST /api/knock).
export interface JoinInfo {
    token: string;
    url: string;
    identity: string;
    name: string;
    room: string;
    // The scheduled meeting's display title, when the room matches a saved schedule.
    title?: string;
    isHost: boolean;
    locked: boolean;
    attendee: boolean;
    // The meeting is end-to-end encrypted: joining it needs the key from its link.
    e2ee: boolean;
    // What the server can do, so the app shows only the features it has (in an end-to-end encrypted meeting,
    // never recording, streaming or captions: the server can't see or hear it).
    recording: boolean;
    streaming: boolean;
    clientRecording: boolean;
    recordingUploads: boolean;
    captions: boolean;
    whiteboard: boolean;
    // Whether people are asked to rate the meeting once they leave it (FEEDBACK_ENABLED), and how.
    feedback: FeedbackSettings | null;
    // Hosts and co-hosts may download who joined and left, and when (ATTENDANCE_ENABLED).
    attendance: boolean;
    // A meeting's host key (starting a meeting with a new one).
    hostKey?: string;
}

// POST /api/token with the waiting room on: the guest polls POST /api/knock with `knock`.
export interface WaitingInfo {
    waiting: true;
    knock: string;
    name: string;
    room: string;
    e2ee: boolean;
}

export type TokenResponse = JoinInfo | WaitingInfo;

// GET /api/rooms/:room.
export interface RoomStatus {
    started: boolean;
    ended?: boolean;
}

// GET /api/widget?room=..., asked by the support widget (public/widget.ts) from the site it's on. `embed`: that
// site may show meetings in an iframe (EMBED_ALLOWED_ORIGINS). `online`: a host or co-host is in the room, only
// for rooms listed in WIDGET_ONLINE_ROOMS.
export interface WidgetInfo {
    embed: boolean;
    online?: boolean;
}

// The Embed API (public/js/features/embed/): what a site showing the meeting in an iframe (EMBED_ALLOWED_ORIGINS)
// and the meeting say to each other with postMessage. The site sends commands:
//   join                  joins from the lobby, as its Join button would
//   leave                 leaves; always answered with `left`, also when not in the meeting (e.g. the support
//                         widget's End call waits for it before removing the iframe)
//   set-microphone / set-camera   turns yours on or off in the meeting, as its buttons would
export type EmbedCommand =
    | { type: 'mirotalk:join' }
    | { type: 'mirotalk:leave' }
    | { type: 'mirotalk:set-microphone'; on: boolean }
    | { type: 'mirotalk:set-camera'; on: boolean };

// Someone in the meeting, as the events describe them.
export interface EmbedParticipant {
    identity: string;
    name: string;
}

// ...and the meeting tells it what happens:
//   ready                 it listens for commands
//   joined                you joined `room` as `identity` / `name`; `participants` were already in it
//   left                  you left (or were removed, or the meeting ended)
//   participant-joined / participant-left   someone else joined or left
//   media-changed         your microphone, camera or screen share went on or off
export type EmbedEvent =
    | { type: 'mirotalk:ready' }
    | ({ type: 'mirotalk:joined'; room: string; participants: EmbedParticipant[] } & EmbedParticipant)
    | { type: 'mirotalk:left' }
    | ({ type: 'mirotalk:participant-joined' } & EmbedParticipant)
    | ({ type: 'mirotalk:participant-left' } & EmbedParticipant)
    | { type: 'mirotalk:media-changed'; microphone: boolean; camera: boolean; screen: boolean };

// POST /api/knock: still waiting, or let in (403 KNOCK_DENIED when turned away).
export type KnockStatus = { status: 'waiting' } | (JoinInfo & { status: 'admitted' });

// POST /api/connection-check, the lobby's network check: a token for a throwaway room of its own.
export interface ConnectionCheckInfo {
    url: string;
    token: string;
}

// GET /api/auth: whether hosts sign in, who is signed in (their username), and how they can.
export interface AuthStatus {
    enabled: boolean;
    user: string | null;
    password: boolean;
    // The single sign-on provider's name (OIDC_PROVIDER_NAME), or null without single sign-on.
    sso: string | null;
}

// POST /api/auth/login and /api/auth/logout.
export interface AuthUser {
    user: string | null;
}

// POST /api/hand.
export interface HandResult {
    ok: true;
    raised: boolean;
}

// Asking for feedback after a meeting: only after at least `minSeconds` in it, with a link to the operator's own
// survey (FEEDBACK_URL, where "{room}" and "{rating}" are filled in) if there is one.
export interface FeedbackSettings {
    minSeconds: number;
    url: string | null;
}

// POST /api/feedback, with the token of the meeting just left: its rating (1-5 stars), an optional comment and
// how long you were in it, in seconds. Anonymous: no name or identity goes with it.
export interface FeedbackRequest {
    rating: number;
    comment?: string;
    duration?: number;
}

// One visit to a meeting: from joining to leaving (`leftAt` null: still in it). Someone who leaves and comes back
// has a visit each time. Times are ISO 8601, `duration` in seconds; `role` is 'host', 'cohost' or '' (as they left).
export interface AttendanceEntry {
    identity: string;
    name: string;
    role: string;
    joinedAt: string;
    leftAt: string | null;
    duration: number | null;
}

// GET /api/attendance, with the token of the meeting you're in or just left (as its host or co-host): everyone's
// visits to it, in the order they joined.
export interface AttendanceReport {
    room: string;
    attendees: AttendanceEntry[];
}

// GET /api/host/waiting: who is in the waiting room, oldest first.
export interface WaitingList {
    waiting: WaitingGuest[];
}

// An upload of an in-browser recording (POST /api/recordings/<id>/..., with `token` as the bearer token).
export interface RecordingUpload {
    id: string;
    token: string;
    chunkBytes: number;
    maxBytes: number;
}

// Where an uploaded recording was saved (POST /api/recordings/<id>/finish answers with it).
export interface SavedRecordingFile {
    file: string;
    location: string;
    storage: 'local' | 's3';
    size: number;
}

// A body naming the participant the action is about.
interface Target {
    identity: string;
}

type Ok<T = object> = { ok: true } & T;

// POST /api/host/<action> (hosts and co-hosts; see src/routes/host/): each action's body and response.
export interface HostActions {
    end: { body: object; response: Ok };
    lock: { body: { password?: string }; response: Ok<{ locked: boolean }> };
    moderation: { body: Partial<Record<ModerationKey, boolean>>; response: Ok<{ moderation: Moderation }> };
    spotlight: {
        body: { identity: string; type: SpotlightType } | { identity: null };
        response: Ok<{ spotlight: Spotlight | null }>;
    };
    whiteboard: { body: { enabled: boolean }; response: Ok<{ open: boolean }> };
    'captions/start': { body: object; response: Ok<{ active: boolean }> };
    'captions/stop': { body: object; response: Ok<{ active: boolean }> };
    webinar: { body: { enabled: boolean }; response: Ok<{ enabled: boolean; onStage: number }> };
    stage: { body: Target & { onStage: boolean }; response: Ok<{ onStage: boolean; changed: boolean }> };
    mute: { body: Target; response: Ok<{ muted: number }> };
    unmute: { body: Target; response: Ok };
    'camera-off': { body: Target; response: Ok<{ stopped: number }> };
    'camera-on': { body: Target; response: Ok };
    'mute-all': { body: object; response: Ok<{ muted: number }> };
    'unmute-all': { body: object; response: Ok<{ asked: number }> };
    'camera-off-all': { body: object; response: Ok<{ stopped: number }> };
    'camera-on-all': { body: object; response: Ok<{ asked: number }> };
    permissions: {
        body: Target & { mic?: boolean; camera?: boolean; screen?: boolean };
        response: Ok<{ mic: boolean; camera: boolean; screen: boolean }>;
    };
    kick: { body: Target; response: Ok };
    'kick-all': { body: object; response: Ok<{ removed: number }> };
    'lower-hand': { body: Target; response: Ok<{ lowered: boolean }> };
    'recording/start': { body: object; response: Ok<{ egressId: string; active: boolean }> };
    'recording/stop': {
        body: object;
        response: Ok<{ stopped: number; files: string[]; finalizing: boolean }>;
    };
    'recording/client/start': {
        body: { mode: ClientRecordingMode; mimeType: string };
        response: Ok<{ mode: ClientRecordingMode; id: string; upload?: RecordingUpload }>;
    };
    'recording/client/stop': { body: { id: string }; response: Ok<{ by: string }> };
    'stream/start': { body: { url: string; key?: string }; response: Ok<{ egressId: string; active: boolean }> };
    'stream/stop': { body: object; response: Ok<{ stopped: number }> };
    cohost: { body: Target & { enabled: boolean }; response: Ok<{ cohost: boolean }> };
    transfer: { body: Target; response: Ok };
    'host-key': { body: object; response: Ok<{ hostKey: string }> };
    'waiting-room': { body: { enabled: boolean }; response: Ok<{ enabled: boolean; admitted: number }> };
    admit: { body: { id: string }; response: Ok };
    'admit-all': { body: object; response: Ok<{ admitted: number }> };
    deny: { body: { id: string }; response: Ok };
}

export type HostActionName = keyof HostActions;
export type HostActionBody<A extends HostActionName> = HostActions[A]['body'];
export type HostActionResult<A extends HostActionName> = HostActions[A]['response'];

// Scheduled meetings created by the signed-in admin (GET / POST / DELETE /api/scheduled-meetings).
export interface ScheduledMeeting {
    id: string;
    room: string;
    title: string;
    startAt: number;
    durationMinutes: number;
    timeZone: string;
    locked: boolean;
    createdAt: number;
    endedAt?: number;
}

export interface ScheduledMeetingList {
    meetings: ScheduledMeeting[];
}

export interface CreateScheduledMeetingRequest {
    room: string;
    title: string;
    startAt: number;
    durationMinutes: number;
    timeZone: string;
    locked?: boolean;
}
