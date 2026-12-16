// SPDX-License-Identifier: AGPL-3.0-only
import { ROLES, isModerator } from '../../../shared/constants.ts';
import type { Role } from '../../../shared/constants.ts';
import { moderationOf } from '../../../shared/room-meta.ts';
import type { Moderation } from '../../../shared/room-meta.ts';
import type { Room } from '../infrastructure/livekit/index.ts';
import { getMediaPrefs } from '../infrastructure/storage.ts';

// What the server lets this meeting use (reported in the token response). Set on joining, cleared on leaving, and
// never changed in between, so it's read-only.
export interface Capabilities {
    // RECORDING_ENABLED: hosts may record on the server.
    readonly recording: boolean;
    // CLIENT_RECORDING_ENABLED / CLIENT_RECORDING_UPLOADS: hosts may record in their browser, and upload the file.
    readonly clientRecording: boolean;
    readonly recordingUploads: boolean;
    // STREAMING_ENABLED: hosts may stream the meeting live.
    readonly streaming: boolean;
    // CAPTIONS_ENABLED / WHITEBOARD_ENABLED.
    readonly captions: boolean;
    readonly whiteboard: boolean;
    // ATTENDANCE_ENABLED: hosts and co-hosts may download the attendance report.
    readonly attendance: boolean;
}

export const NO_CAPABILITIES: Capabilities = Object.freeze({
    recording: false,
    clientRecording: false,
    recordingUploads: false,
    streaming: false,
    captions: false,
    whiteboard: false,
    attendance: false,
});

// The session state the features share (see below for who sets what).
export interface AppState {
    room: Room | null;
    token: string;
    role: Role | '';
    locked: boolean;
    waitingRoom: boolean;
    webinar: boolean;
    attendee: boolean;
    moderation: Moderation;
    capabilities: Capabilities;
    micOn: boolean;
    camOn: boolean;
}

export type StateKey = keyof AppState;

// What's worked out from the state rather than set.
interface DerivedState {
    readonly isHost: boolean;
    readonly isModerator: boolean;
}

// Session state shared across feature modules. Feature-private state lives in its own module.
// Read it directly; change it with setState, so the modules that follow a key (onStateChange) update themselves.
// Each key has one module that sets it, so a change can be traced to its source:
//   room, token, capabilities - room.ts (on joining, and cleared on leaving)
//   role - host.ts;  locked - host/lock.ts;  moderation - moderation.ts;  waitingRoom - waiting-room.ts
//   webinar, attendee - webinar.ts
//   micOn, camOn - lobby.ts (lobby toggles), preview.ts / preview-mic.ts (camera / microphone failed) and controls.ts (in the room)
export const state: AppState & DerivedState = {
    room: null,
    token: '',
    // Your role attribute: 'host', 'cohost' or ''. It can change during the meeting.
    role: '',
    get isHost() {
        return this.role === ROLES.HOST;
    },
    // Hosts and co-hosts get the host controls.
    get isModerator() {
        return isModerator(this.role);
    },
    locked: false,
    waitingRoom: false,
    // Webinar mode is on (room metadata): people who join are view-only attendees.
    webinar: false,
    // You're a webinar attendee: you watch, chat and raise your hand until a host brings you on stage.
    attendee: false,
    // The room's moderation settings (see MODERATION_KEYS), from its metadata.
    moderation: moderationOf(null),
    capabilities: NO_CAPABILITIES,
    ...getMediaPrefs(),
};

const listeners = new Map<string, Set<() => void>>();

// Changes `changes`' keys and runs the listeners of those keys, each once, in the order they subscribed. They run
// for every key that is set, whether its value changed or not (e.g. to render a feature for the role you join with).
export function setState(changes: Partial<AppState>): void {
    Object.assign(state, changes);
    const notified = new Set<() => void>();
    for (const key of Object.keys(changes)) {
        for (const fn of listeners.get(key) ?? []) {
            if (notified.has(fn)) continue;
            notified.add(fn);
            fn();
        }
    }
}

// Runs `fn()` whenever one of `keys` is set. Returns a function that unsubscribes.
export function onStateChange(keys: readonly StateKey[], fn: () => void): () => void {
    for (const key of keys) {
        let set = listeners.get(key);
        if (!set) listeners.set(key, (set = new Set()));
        set.add(fn);
    }
    return () => keys.forEach((key) => listeners.get(key)?.delete(fn));
}
